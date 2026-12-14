#!/usr/bin/env python3
"""Exercise format-83 checkpoints and recovery in an isolated PostgreSQL cluster."""

import argparse
import json
import os
from pathlib import Path
import resource
import signal
import struct
import subprocess
import sys
import time

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from checkpoint_audit import __file__ as audit_cli, checkpoint_message
from regress import ALICE, BOB, EVIDENCE, ZERO, Database, Session, bits, closure
from regress import counts, fixture_vectors, ident, publish


def public_key(key):
    return key.public_key().public_bytes(Encoding.Raw, PublicFormat.Raw)


def checkpoint_signature(key, version, root, window):
    return key.sign(checkpoint_message(version, root, window))


def audit(model, root, earliest, signer=None):
    key = f',{bits(signer)}' if signer is not None else ''
    return f'{EVIDENCE}.audit({model},{bits(root)},{earliest}{key})'


def prune(model, root, earliest, window, signer, signature):
    return f'{EVIDENCE}.prune({model},{bits(root)},{earliest},{window},{bits(signer)},{bits(signature)})'


class TrustedIssuer:
    user = 'phydb_checkpoint_auditor'

    def __init__(self, db, core):
        self.db = db
        self.core = core
        self.key = Ed25519PrivateKey.generate()
        self.signer = public_key(self.key)
        db.run(f'''CREATE ROLE {self.user} LOGIN;
                   GRANT USAGE ON SCHEMA {EVIDENCE} TO {self.user};
                   GRANT SELECT ON {EVIDENCE}._models, {EVIDENCE}._heads, {EVIDENCE}._floor,
                                   {EVIDENCE}._versions, {EVIDENCE}._objects TO {self.user};''')

    def sign(self, model, version, root, earliest, window, sealed=False):
        model_id = model.split("'")[1]
        if self.db.run(f"SELECT to_regprocedure('{EVIDENCE}._snapshot_objects(uuid)') IS NOT NULL;") == 't':
            self.db.run(f'GRANT EXECUTE ON FUNCTION {EVIDENCE}._snapshot_objects(uuid) TO {self.user};')
        prior_signer = self.signer if sealed else None
        command = [sys.executable, audit_cli, '--psql', self.db.command[0], '--core', str(self.core),
                   '--model', model_id, '--head', root.hex(), '--earliest', str(earliest), '--window', str(window)]
        if prior_signer:
            command.extend(('--signer', prior_signer.hex()))
        result = subprocess.run(command, env={**os.environ, 'PGUSER': self.user},
                                text=True, capture_output=True, timeout=30)
        assert result.returncode == 0, (command, result.stderr)
        audited = json.loads(result.stdout)
        assert audited['version'] == version and audited['actual_earliest'] == max(earliest, version - window + 1)
        message = bytes.fromhex(audited['message_hex'])
        assert message == checkpoint_message(version, root, window)
        assert self.db.run(f'SELECT {audit(model, root, earliest, prior_signer)};', ALICE) == str(version - earliest + 1)
        print(f'External signer audited {version - earliest + 1} version(s), then signed version {version}, window {window}')
        return self.key.sign(message)


def seed(db, model, fixture, version_count=2):
    prior = ZERO
    roots = []
    for row in fixture['versions'][:version_count]:
        call = publish(model, prior, fixture_vectors(fixture, row['costs']))
        actual = db.run(f"SELECT encode({call},'hex');", ALICE)
        assert actual == row['root'], (row['version'], actual)
        prior = bytes.fromhex(actual)
        roots.append(prior)
    return roots


def upgrade(db, model, root):
    before = counts(db, model)
    expected = f'1|{root.hex()}'
    db.run(f"ALTER EXTENSION {EVIDENCE} UPDATE TO '1.1';")
    assert db.run(f"SELECT extversion FROM pg_extension WHERE extname='{EVIDENCE}';") == '1.1'
    assert counts(db, model) == before
    assert db.run(f"SELECT version,encode(root,'hex') FROM {EVIDENCE}.head({model});", ALICE) == expected
    assert db.run(f'SELECT {audit(model, root, 0)};', ALICE) == '2'
    db.run(f'SELECT * FROM {EVIDENCE}._floor;', 'phydb_default_grant_probe', '42501')
    db.run(f'SELECT * FROM {EVIDENCE}.checkpoint({model});', 'phydb_default_grant_probe', '42501')
    db.run(f'''GRANT EXECUTE ON FUNCTION
              {EVIDENCE}.audit(uuid,bytea,bigint,bytea), {EVIDENCE}.checkpoint(uuid),
              {EVIDENCE}.prune(uuid,bytea,bigint,integer,bytea,bytea) TO {ALICE}, {BOB};''')
    print('Upgrade 1.0 to 1.1 retained the existing corpus, root and caller grants')


def golden_prune(db, model, roots, fixture, issuer):
    signer = issuer.signer
    second_model = ident(2)
    assert seed(db, second_model, fixture) == roots
    other_before = db.objects(second_model)
    root = roots[1]
    signature = issuer.sign(model, 1, root, 0, 1)
    call = prune(model, root, 0, 1, signer, signature)
    before = db.objects(model)

    db.run(f'SELECT * FROM {call};', BOB, '42501')
    db.run(f'DELETE FROM {EVIDENCE}._floor;', ALICE, '42501')
    db.run(f'SELECT * FROM {prune(model, root, 0, 2, signer, signature)};', ALICE, '22023')
    db.run(f'SELECT * FROM {prune(model, roots[0], 0, 1, signer, signature)};', ALICE, '40001')
    db.run(f'SELECT * FROM {prune(model, root, 1, 1, signer, signature)};', ALICE, 'XX001')
    bad_signature = bytes([signature[0] ^ 1]) + signature[1:]
    db.run(f'SELECT * FROM {prune(model, root, 0, 1, signer, bad_signature)};', ALICE, '22023')
    assert db.objects(model) == before

    historical = f'SELECT {EVIDENCE}.result_at({model},{bits(roots[0])},0);'
    with Session(db, ALICE) as reader:
        assert reader.command('BEGIN ISOLATION LEVEL REPEATABLE READ; ' + historical) == '{0,1,1}'
        actual_earliest, removed_versions, removed_objects = map(int, db.run(f'SELECT * FROM {call};', ALICE).split('|'))
        assert actual_earliest == 1 and removed_versions == 1 and removed_objects > 0
        assert reader.command(historical) == '{0,1,1}'
        assert reader.command(f'SELECT {audit(model, root, 0)};') == '2'
        reader.command('COMMIT;')
    db.run(historical, ALICE, 'XX001')
    assert db.objects(second_model) == other_before

    after = db.objects(model)
    assert roots[0] not in after
    expected_anchors = [bytes.fromhex(value) for value in fixture['after_v1_prune']['anchor_hashes']]
    assert sorted(h for h, (tag, _, _) in after.items() if tag == 'A') == sorted(expected_anchors)
    assert set(after) == closure(before, [root], 2)
    assert len(before) - len(after) == removed_objects
    assert db.run(f'SELECT {EVIDENCE}.result_at({model},{bits(root)},0);', ALICE) == '{2,1,1}'
    assert db.run(f'SELECT {audit(model, root, 1, signer)};', ALICE) == '1'
    db.run(f'SELECT {audit(model, root, 0, signer)};', ALICE, 'XX001')
    db.run(f'SELECT {audit(model, root, 1)};', ALICE, '22023')
    wrong_key = Ed25519PrivateKey.generate()
    db.run(f'SELECT {audit(model, root, 1, public_key(wrong_key))};', ALICE, '22023')
    wrong_signature = checkpoint_signature(wrong_key, 1, root, 1)
    db.run(f'SELECT * FROM {prune(model, root, 1, 1, public_key(wrong_key), wrong_signature)};', ALICE, '22023')

    final = fixture['versions'][2]
    call = publish(model, root, fixture_vectors(fixture, final['costs']))
    assert db.run(f"SELECT encode({call},'hex');", ALICE) == final['root']
    latest = bytes.fromhex(final['root'])
    assert db.run(f'SELECT {audit(model, latest, 1, signer)};', ALICE) == '2'
    objects = db.objects(model)
    expected_objects = {bytes.fromhex(item['hash']): (item['tag'], bytes.fromhex(item['raw_hex']))
                        for item in fixture['final_objects']}
    assert {value: data[:2] for value, data in objects.items()} == expected_objects
    signature = issuer.sign(model, 2, latest, 1, 10, sealed=True)
    call = prune(model, latest, 1, 10, signer, signature)
    assert db.run(f'SELECT * FROM {call};', ALICE) == '1|0|0'
    actual_floor = db.run(f"SELECT version,requested_window,earliest,encode(root,'hex') "
                          f'FROM {EVIDENCE}.checkpoint({model});', ALICE)
    assert actual_floor == f'2|10|1|{latest.hex()}', actual_floor
    print(f'Signed GC and snapshot isolation: removed {removed_versions} version and {removed_objects} objects, '
          f'{len(expected_objects)}/{len(expected_objects)} fixture objects remained after next publication. '
          f'Detached anchor survived; window 10 retained actual earliest 1; other model unchanged')
    return latest


def corruption_tests(db, model, root, unsigned_model, unsigned_roots, signer):
    # Each test-local mutation is rolled back when psql disconnects.
    audited = f'SET SESSION AUTHORIZATION {ALICE}; SELECT {audit(model, root, 1, signer)};'
    db.run(f'''BEGIN;
               UPDATE {EVIDENCE}._floor SET signature = set_byte(signature, 0, get_byte(signature, 0) # 1)
               WHERE id = {model}; {audited}''', failure='XX001')

    stored = db.objects(model)
    manifest = stored[unsigned_roots[1]][1]
    bundle = stored[manifest[112:144]][1]
    anchor = bundle[:32]
    db.run(f'''BEGIN;
               UPDATE {EVIDENCE}._objects SET payload = set_byte(payload, 0, get_byte(payload, 0) # 1)
               WHERE id = {model} AND hash = {bits(anchor)}; {audited}''', failure='XX001')
    db.run(f'''BEGIN;
               DELETE FROM {EVIDENCE}._objects WHERE id = {model} AND hash = {bits(anchor)};
               {audited}''', failure='XX001')
    db.run(f'''BEGIN;
               INSERT INTO {EVIDENCE}._versions SELECT * FROM {EVIDENCE}._versions
               WHERE id = {model} AND version = 2;''', failure='23505')

    # Stage a canonical object graph whose global proof incorrectly asserts infeasibility.
    unsealed = db.objects(unsigned_model)
    original_metadata = unsealed[unsigned_roots[0]][1]
    original_bundle = unsealed[original_metadata[112:144]][1]
    prefix, suffix = original_bundle[:72], original_bundle[104:]
    infeasible = struct.pack('<qq', 0, -1)
    compact = db.run(f"SELECT to_regprocedure('{EVIDENCE}._snapshot_objects(uuid)') IS NOT NULL;") == 't'
    enable_fixture_mutation = (f'ALTER TABLE {EVIDENCE}._versions DISABLE TRIGGER versions_identity;'
                               if compact else '')
    db.run(f'''BEGIN;
               SELECT encode({EVIDENCE}._put({unsigned_model},'P',{bits(infeasible)},true),'hex') AS bad_proof \\gset
               SELECT encode({EVIDENCE}._put({unsigned_model},'Q',{bits(prefix)} ||
                      decode(:'bad_proof','hex') || {bits(suffix)},true),'hex') AS bad_bundle \\gset
               SELECT encode({EVIDENCE}._put({unsigned_model},'V',{bits(original_metadata[:112])} ||
                      decode(:'bad_bundle','hex'),true),'hex') AS bad_root \\gset
               {enable_fixture_mutation} UPDATE {EVIDENCE}._versions SET root = decode(:'bad_root','hex'), bundle_hash = decode(:'bad_bundle','hex')
                WHERE id = {unsigned_model} AND version = 0;
               SET SESSION AUTHORIZATION {ALICE};
               SELECT {EVIDENCE}.result_at({unsigned_model},decode(:'bad_root','hex'),0);''', failure='22023')
    assert db.run(f'SELECT {audit(model, root, 1, signer)};', ALICE) == '2'
    print('Integrity: invalid signature, wrong key/window/pins, missing or damaged anchor, duplicate catalog entry and invalid mathematical proof rejected')


class IsolatedPostgres:
    def __init__(self, db, data, server_log):
        self.db = db
        self.data = data.resolve()
        self.log = server_log
        self.executable = Path(db.command[0]).with_name('postgres').resolve()
        assert self.data.name == 'data' and self.data.parent.name.startswith('pg-gate3.')
        assert int(self.data.stat().st_uid) == os.getuid() != 0
        assert Path(os.environ['PGHOST']).resolve() == self.data.parent
        assert db.run('SHOW data_directory;') == str(self.data)
        assert db.run('SHOW listen_addresses;') == ''
        assert db.run('SHOW synchronous_commit;') == 'on'
        assert db.run('SHOW fsync;') == 'on'

    def backend(self, session):
        pid = int(session.command('SELECT pg_backend_pid();'))
        postmaster = int((self.data / 'postmaster.pid').read_text().splitlines()[0])
        process = Path(f'/proc/{pid}')
        status = dict(line.split(':', 1) for line in (process / 'status').read_text().splitlines() if ':' in line)
        assert pid > 1 and int(status['PPid']) == postmaster
        assert int(status['Uid'].split()[0]) == os.getuid()
        assert (process / 'exe').resolve() == self.executable
        return pid, int(status['VmSize'].split()[0]) * 1024

    def crash_backend_and_recover(self, session, label):
        pid, _ = self.backend(session)
        previous = self.log.stat().st_size
        os.kill(pid, signal.SIGKILL)

        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            with self.log.open() as log:
                log.seek(previous)
                lines = log.read()
            if f'(PID {pid}) was terminated by signal 9' in lines and 'redo starts at' in lines:
                attempt = subprocess.run(self.db.command + ['-c', 'SELECT pg_is_in_recovery()'],
                                         capture_output=True, text=True, timeout=3)
                if attempt.returncode == 0 and attempt.stdout.strip() == 'f':
                    print(f'Crash {label}: SIGKILL of private backend {pid}; WAL redo and ready primary observed')
                    return
            time.sleep(0.05)
        raise AssertionError(f'failed to observe WAL redo and primary readiness for {label}')


def crash_tests(db, cluster, fixture, issuer):
    model = ident(3)
    _, old = seed(db, model, fixture)
    latest = bytes.fromhex(fixture['versions'][2]['root'])
    statement = publish(model, old, fixture_vectors(fixture, fixture['versions'][2]['costs']))
    before = counts(db, model)
    with Session(db, ALICE) as writer:
        assert writer.command(f"BEGIN; SELECT encode({statement},'hex');") == latest.hex()
        db.run('CHECKPOINT;')
        cluster.crash_backend_and_recover(writer, 'before publish COMMIT')
    assert counts(db, model) == before
    assert db.run(f'SELECT {audit(model, old, 0)};', ALICE) == '2'

    with Session(db, ALICE) as writer:
        assert writer.command(f"BEGIN; SELECT encode({statement},'hex'); COMMIT;") == latest.hex()
        cluster.crash_backend_and_recover(writer, 'after publish COMMIT')
    assert db.run(f'SELECT {audit(model, latest, 0)};', ALICE) == '3'
    assert db.run(f'SELECT {EVIDENCE}.result_at({model},{bits(latest)},0);', ALICE) == '{0,0,0}'

    signer = issuer.signer
    signature = issuer.sign(model, 2, latest, 0, 1)
    statement = prune(model, latest, 0, 1, signer, signature)
    before = counts(db, model)
    with Session(db, ALICE) as writer:
        attempted = writer.command(f'BEGIN; SELECT * FROM {statement};')
        assert attempted.startswith('2|2|')
        db.run('CHECKPOINT;')
        cluster.crash_backend_and_recover(writer, 'before prune COMMIT')
    assert counts(db, model) == before
    assert db.run(f'SELECT {audit(model, latest, 0)};', ALICE) == '3'
    assert not db.run(f'SELECT * FROM {EVIDENCE}.checkpoint({model});', ALICE)

    with Session(db, ALICE) as writer:
        assert writer.command(f'BEGIN; SELECT * FROM {statement}; COMMIT;') == attempted
        cluster.crash_backend_and_recover(writer, 'after prune COMMIT')
    assert db.run(f'SELECT {audit(model, latest, 2, signer)};', ALICE) == '1'
    store = db.objects(model)
    assert set(store) == closure(store, [latest], 2)
    db.run(f'SELECT {audit(model, latest, 0, signer)};', ALICE, 'XX001')
    print(f'Four crash outcomes verified. Committed head {latest.hex()}, final earliest 2 and global result {{0,0,0}}')


def resource_tests(db, cluster, model, root, fixture):
    before = counts(db, model)
    vectors = fixture_vectors(fixture, fixture['versions'][2]['costs'])
    invalid = publish(model, root, (*vectors[:6], [0] * 130, [2] * 130))
    db.run(f'SELECT {invalid};', ALICE, '22023')
    call = publish(model, root, vectors)
    with Session(db, ALICE) as writer:
        writer.command(f"BEGIN; SELECT encode({call},'hex');")
        with Session(db, ALICE) as contender:
            output = contender.command(f"\\set ON_ERROR_STOP off\nSET statement_timeout='30ms';\nSELECT {call};\n\\echo sqlstate=:SQLSTATE")
            assert output == 'sqlstate=57014', output
        writer.command('ROLLBACK;')
    assert counts(db, model) == before

    # Only the verified private backend receives the transient process-local allocation limit.
    with Session(db, ALICE) as limited:
        pid, vms = cluster.backend(limited)
        original = resource.prlimit(pid, resource.RLIMIT_AS)
        soft = vms + 16 * 1024 * 1024
        assert original[1] == resource.RLIM_INFINITY or soft < original[1]
        resource.prlimit(pid, resource.RLIMIT_AS, (soft, original[1]))
        try:
            status = limited.command('\\set ON_ERROR_STOP off\n'
                                     'SELECT public.phydb_solve(ARRAY[0,1],ARRAY[0],ARRAY[0],'
                                     'ARRAY[]::bigint[],ARRAY[0],ARRAY[0]);\n\\echo sqlstate=:SQLSTATE')
            assert status == 'sqlstate=53200', status
        finally:
            resource.prlimit(pid, resource.RLIMIT_AS, original)
        assert limited.command('SELECT 1;') == '1'
    print('Resource errors: 65 restrictions rejected, waiting statement canceled with 57014, real allocation failure 53200 with backend recovery')


def release_upgrade(db, fixture, issuer, target):
    model = ident(90)
    roots = seed(db, model, fixture)
    root = roots[-1]
    signature = issuer.sign(model, 1, root, 0, 1)
    db.run(f'SELECT * FROM {prune(model, root, 0, 1, issuer.signer, signature)};', ALICE)
    before = db.objects(model), counts(db, model)
    db.run(f"ALTER EXTENSION {EVIDENCE} UPDATE TO '{target}';")
    assert db.run(f"SELECT extversion FROM pg_extension WHERE extname='{EVIDENCE}';") == target
    assert (db.objects(model), counts(db, model)) == before
    assert db.run(f'SELECT {audit(model, root, 1, issuer.signer)};', ALICE) == '1'
    db.run(f'SELECT {audit(model, root, 0, issuer.signer)};', ALICE, 'XX001')
    vectors = fixture_vectors(fixture, fixture['versions'][1]['costs'])
    lo, hi = (f"ARRAY[{','.join(map(str,v))}]::bigint[]" for v in vectors[4:6])
    query = f'{EVIDENCE}.query_topology_at({model},{bits(root)},{lo},{hi})'
    db.run(f'SELECT {query};', 'phydb_default_grant_probe', '42501')
    db.run(f'GRANT EXECUTE ON FUNCTION {EVIDENCE}.query_topology_at(uuid,bytea,bigint[],bigint[]) TO {ALICE}, {BOB};')
    db.run(f'SELECT {query};', BOB, '42501')
    topology = db.run(f'SELECT ({query})[1];', ALICE)
    original = db.run(f'SELECT ({EVIDENCE}.result_at({model},{bits(root)},0))[1];', ALICE)
    assert topology == original
    final = fixture['versions'][2]
    call = publish(model, root, fixture_vectors(fixture, final['costs']))
    assert db.run(f"SELECT encode({call},'hex');", ALICE) == final['root']
    assert db.run(f'SELECT {audit(model, bytes.fromhex(final["root"]), 1, issuer.signer)};', ALICE) == '2'
    print('Release upgrade retained the old signed floor, objects, roots, caller ACL and post-upgrade canonical publication')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--psql', required=True)
    parser.add_argument('--core', type=Path, required=True)
    parser.add_argument('--fixture', type=Path, required=True)
    parser.add_argument('--data', type=Path, required=True)
    parser.add_argument('--server-log', type=Path, required=True)
    parser.add_argument('--release', dest='release_version', action='store_const', const='1.6')
    parser.add_argument('--release-version', choices=('1.6','1.7','1.8','1.9','1.10','1.11','1.12','1.13','1.14','1.15'))
    options = parser.parse_args()
    fixture = json.loads(options.fixture.read_text(encoding='utf-8'))
    db = Database(options.psql)
    db.initialize_roles()
    cluster = IsolatedPostgres(db, options.data, options.server_log)
    model = ident(1)
    roots = seed(db, model, fixture)
    upgrade(db, model, roots[1])
    issuer = TrustedIssuer(db, options.core)
    if options.release_version:
        release_upgrade(db, fixture, issuer, options.release_version)
    latest = golden_prune(db, model, roots, fixture, issuer)
    corruption_tests(db, model, latest, ident(2), roots, issuer.signer)
    crash_tests(db, cluster, fixture, issuer)
    resource_tests(db, cluster, ident(2), roots[1], fixture)


if __name__ == '__main__':
    main()
