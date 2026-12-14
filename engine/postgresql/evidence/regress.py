#!/usr/bin/env python3
"""Exercise format-83 evidence and native transactions on a live PostgreSQL cluster."""

import argparse
import hashlib
import itertools
import json
import os
from pathlib import Path
import struct
import subprocess
import time
import uuid
import zlib


ALICE = 'phydb_alice'
BOB = 'phydb_bob'
ZERO = bytes(32)
EVIDENCE = 'phydb_evidence'


def bits(value):
    return f"decode('{value.hex()}','hex')"


def arr(values):
    return f"ARRAY[{','.join(map(str, values))}]::bigint[]"


def ident(index):
    return f"'{uuid.UUID(int=index)}'::uuid"


def unpack(raw):
    return struct.unpack(f'<{len(raw) // 8}q', raw)


def digest(tag, raw):
    return hashlib.sha256(tag.encode('ascii') + raw).digest()


class Database:
    def __init__(self, psql):
        self.command = [psql, '-XqAt', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose']

    def run(self, sql, user=None, failure=None):
        command = self.command + (['-U', user] if user else [])
        result = subprocess.run(command, input=sql, text=True, capture_output=True, timeout=30)
        if failure:
            assert result.returncode and f'{failure}:' in result.stderr, (sql, result)
        else:
            assert result.returncode == 0, (sql, result.stderr)
        return result.stdout.strip()

    def initialize_roles(self):
        self.run(f'''
            CREATE ROLE {ALICE} LOGIN;
            CREATE ROLE {BOB} LOGIN;
            GRANT USAGE ON SCHEMA {EVIDENCE} TO {ALICE}, {BOB};
            GRANT EXECUTE ON FUNCTION
              {EVIDENCE}.publish(uuid,bytea,bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],boolean),
              {EVIDENCE}.head(uuid), {EVIDENCE}.result_at(uuid,bytea,integer),
              {EVIDENCE}.query_at(uuid,bytea,bigint[],bigint[]), {EVIDENCE}.audit(uuid,bytea,bigint),
              {EVIDENCE}.export_model_cost(uuid,bytea), {EVIDENCE}.cost_proof(uuid,bytea,bytea,integer)
            TO {ALICE}, {BOB};
        ''')

    def objects(self, model):
        has_export = self.run(f"SELECT to_regprocedure('{EVIDENCE}._snapshot_objects(uuid)') IS NOT NULL;") == 't'
        source = (f'{EVIDENCE}._snapshot_objects({model})' if has_export else
                  f'{EVIDENCE}._objects WHERE id = {model}')
        output = self.run(f'''SELECT encode(hash,'hex'), tag, codec, raw_length, encode(payload,'hex')
                             FROM {source};''')
        objects = {}
        for row in output.splitlines():
            hash_hex, tag, codec, length, payload = row.split('|')
            key = bytes.fromhex(hash_hex)
            raw = bytes.fromhex(payload)
            if int(codec) == 1:
                decompressor = zlib.decompressobj()
                raw = decompressor.decompress(raw) + decompressor.flush()
                assert decompressor.eof and not decompressor.unused_data
            assert int(length) == len(raw) and digest(tag, raw) == key, row
            objects[key] = tag, raw, int(codec)
        return objects


def publish(model, expected, vectors, compressed=True):
    arrays = ','.join(map(arr, vectors))
    return f"{EVIDENCE}.publish({model},{bits(expected)},{arrays},{str(compressed).lower()})"


def fixture_vectors(fixture, costs):
    lower, upper = map(list, zip(*fixture['restrictions']))
    return (fixture['offsets'], fixture['labels'], costs, list(itertools.chain(*fixture['edges'])),
            fixture['base_lower'], fixture['base_upper'], list(itertools.chain(*lower)),
            list(itertools.chain(*upper)))


def closure(objects, roots, n):
    visited = set()
    stack = list(roots)
    while stack:
        key = stack.pop()
        if key == ZERO or key in visited:
            continue
        visited.add(key)
        tag, raw, _ = objects[key]
        if tag == 'V':
            stack.extend(raw[start:start + 32] for start in (48, 80, 112))
        elif tag == 'A':
            stack.extend(raw[start:start + 32] for start in (0, 32, 64))
        elif tag == 'N':
            stack.extend((raw[:32], raw[32:]))
        elif tag == 'Q':
            stack.append(raw[:32])
            count = unpack(raw[32:40])[0]
            stack.extend(raw[offset:offset + 32] for offset in
                         range(40 + 16 * n, 40 + count * (16 * n + 32), 16 * n + 32))
    return visited


def fixture_test(db, fixture):
    roots = [bytes.fromhex(row['root']) for row in fixture['versions']]
    inventories = []
    for model, compressed in ((ident(1), False), (ident(2), True)):
        prior = ZERO
        for row, expected in zip(fixture['versions'], roots):
            call = publish(model, prior, fixture_vectors(fixture, row['costs']), compressed)
            actual = db.run(f"SELECT encode({call}, 'hex');", ALICE)
            assert actual == expected.hex(), (row['version'], actual, expected.hex())
            for i, header in enumerate(row['headers']):
                result = db.run(f'SELECT {EVIDENCE}.result_at({model},{bits(expected)},{i});', ALICE)
                assert result == '{' + ','.join(map(str, header)) + '}', (row['version'], i, result)
            prior = expected

        assert db.run(f'SELECT {EVIDENCE}.audit({model},{bits(prior)},0);', ALICE) == '3'
        stored = db.objects(model)
        expected_objects = {bytes.fromhex(item['hash']): (item['tag'], bytes.fromhex(item['raw_hex']))
                            for item in fixture['final_objects']}
        # The fixture pruned version 0; compare the closure of the same roots without pruning PostgreSQL.
        version_closure = closure(stored, roots[1:], len(fixture['base_lower']))
        assert {key: stored[key][:2] for key in version_closure} == expected_objects
        version1 = stored[roots[1]][1]
        bundle = stored[version1[112:144]][1]
        assert [bundle[:32].hex()] == fixture['after_v1_prune']['anchor_hashes']
        assert any(value[2] == 1 for value in stored.values()) == compressed
        inventories.append({key: value[:2] for key, value in stored.items()})

    assert inventories[0] == inventories[1]
    print(f'Frozen fixture: 6/6 version roots, 18/18 query headers, '
          f'{len(expected_objects)}/{len(expected_objects)} canonical objects in the retained closure, '
          'detached anchor hash and raw/zlib root parity')
    return roots


def merkle_proof(raw, root, model_hash, expected_index, costs):
    manifest = raw[:144]
    assert digest('V', manifest) == root and manifest[48:80] == model_hash
    _, k = unpack(manifest[:16])
    index, leaf_size = unpack(raw[144:160])
    assert k == len(costs) and index == expected_index
    start = (index // 128) * 128
    leaf = raw[160:160 + leaf_size]
    assert unpack(leaf) == tuple(costs[start:start + 128])
    position = 160 + leaf_size
    depth, = unpack(raw[position:position + 8])
    path = raw[position + 8:]
    assert len(path) == depth * 33

    # Validate both the inverse hash chain and the path determined by leaf geometry.
    a, b = 0, (k + 127) // 128
    directions = []
    while b - a > 1:
        mid = (a + b) // 2
        right = index // 128 >= mid
        directions.append(right)
        if right:
            a = mid
        else:
            b = mid
    assert tuple(path[::33]) == tuple(directions)
    cursor = digest('L', leaf)
    for offset in reversed(range(0, len(path), 33)):
        sibling = path[offset + 1:offset + 33]
        node = (sibling + cursor) if path[offset] else (cursor + sibling)
        cursor = digest('N', node)
    assert cursor == manifest[80:112]


def merkle_test(db):
    model = ident(3)
    costs_a = list(range(260))
    costs_b = costs_a.copy()
    costs_b[129] = 10000
    vectors = lambda costs: ([0, 260], range(260), costs, [], [0], [259], [], [])
    first = db.run(f"SELECT encode({publish(model, ZERO, vectors(costs_a))},'hex');", ALICE)
    old_root = bytes.fromhex(first)
    second = db.run(f"SELECT encode({publish(model, old_root, vectors(costs_b))},'hex');", ALICE)
    new_root = bytes.fromhex(second)
    stored = db.objects(model)
    old_manifest, new_manifest = stored[old_root][1], stored[new_root][1]
    old_tree, new_tree = stored[old_manifest[80:112]][1], stored[new_manifest[80:112]][1]
    assert old_tree[:32] == new_tree[:32] and old_tree[32:] != new_tree[32:]
    old_right, new_right = stored[old_tree[32:]][1], stored[new_tree[32:]][1]
    assert old_right[:32] != new_right[:32] and old_right[32:] == new_right[32:]
    assert sum(tag == 'L' for tag, _, _ in stored.values()) == 4
    assert sum(tag == 'N' for tag, _, _ in stored.values()) == 4

    trusted_model = new_manifest[48:80]
    for index in (0, 128, 129, 259):
        proof = db.run(f"SELECT encode({EVIDENCE}.cost_proof({model},{bits(new_root)},"
                       f"{bits(trusted_model)},{index}),'hex');", ALICE)
        merkle_proof(bytes.fromhex(proof), new_root, trusted_model, index, costs_b)
    db.run(f'SELECT {EVIDENCE}.cost_proof({model},{bits(new_root)},{bits(ZERO)},0);', ALICE, '22023')

    export = bytes.fromhex(db.run(f"SELECT encode({EVIDENCE}.export_model_cost({model},{bits(new_root)}),'hex');", ALICE))
    model_size, cost_size = unpack(export[:16])
    assert model_size + cost_size == len(export) - 16
    assert digest('M', export[16:16 + model_size]) == trusted_model
    assert unpack(export[16 + model_size:]) == tuple(costs_b)

    for root, expected in ((old_root, '{129,129}'), (new_root, '{10000,129}')):
        query = f'{EVIDENCE}.query_at({model},{bits(root)},ARRAY[129],ARRAY[129])'
        costs = costs_a if root == old_root else costs_b
        assert db.run(f'SELECT public.phydb_result(ARRAY[0,260],{arr(range(260))},{arr(costs)},'
                      f'ARRAY[]::bigint[],ARRAY[129],ARRAY[129],{query});', ALICE) == expected
    print('Three-leaf Merkle tree: byte-checked export, 4/4 independent proofs, unchanged siblings reused, historical solves verified')


def counts(db, model):
    return db.run(f'''SELECT (SELECT count(*) FROM {EVIDENCE}._objects WHERE id = {model}),
                            (SELECT count(*) FROM {EVIDENCE}._versions WHERE id = {model}),
                            (SELECT encode(root,'hex') FROM {EVIDENCE}._heads WHERE id = {model});''')


def rollback_test(db, fixture, roots):
    model = ident(2)
    before = counts(db, model)
    vectors = fixture_vectors(fixture, [8, 7, 2, 8, 7, 2])
    valid = publish(model, roots[2], vectors)
    assert db.run(f"BEGIN; SELECT encode({valid},'hex'); ROLLBACK;", ALICE)
    assert counts(db, model) == before

    invalid = publish(model, roots[2], (*vectors[:7], [1, 1, 3, 2]))
    db.run(f'SELECT {invalid};', ALICE, '22023')
    assert counts(db, model) == before
    assert db.run(f'SELECT {EVIDENCE}.audit({model},{bits(roots[2])},0);', ALICE) == '3'

    empty = ident(4)
    valid_empty = publish(empty, ZERO, vectors)
    assert db.run(f"BEGIN; SET CONSTRAINTS ALL IMMEDIATE; SELECT encode({valid_empty},'hex'); ROLLBACK;", ALICE)
    assert counts(db, empty) == '0|0|'
    db.run(f'SELECT {EVIDENCE}.head({empty});', ALICE, '42501')
    print('Atomic rollback: successful outer rollback, invalid final restriction and genesis rollback with immediate constraints')


def permissions_test(db, fixture, roots):
    model = ident(1)
    db.run(f'SELECT * FROM {EVIDENCE}._objects;', ALICE, '42501')
    db.run(f'DELETE FROM {EVIDENCE}._heads WHERE id = {model};', ALICE, '42501')
    db.run(f"SELECT {EVIDENCE}._get({model},{bits(roots[1])},'V');", ALICE, '42501')
    db.run(f'SELECT * FROM {EVIDENCE}._objects;', 'phydb_default_grant_probe', '42501')
    db.run(f'SELECT * FROM {EVIDENCE}.head({model});', 'phydb_default_grant_probe', '42501')
    db.run(f'SELECT * FROM {EVIDENCE}.head({model});', BOB, '42501')
    publish_as_bob = publish(model, roots[2], fixture_vectors(fixture, fixture['versions'][2]['costs']), False)
    db.run(f'SELECT {publish_as_bob};', BOB, '42501')
    db.run(f'SELECT {EVIDENCE}.audit({model},{bits(roots[1])},0);', ALICE, '22023')
    db.run(f'SELECT {EVIDENCE}.audit({model},{bits(roots[2])},1);', ALICE, 'XX001')
    print('Privileges and trust pins: direct DML and internal functions denied; other login, stale root and wrong floor rejected')


def integrity_test(db, roots):
    model = ident(2)
    stored = db.objects(model)
    bundle = stored[stored[roots[1]][1][112:144]][1]
    anchor = bundle[:32]
    db.run(f'''BEGIN;
              UPDATE {EVIDENCE}._objects SET payload = set_byte(payload, 0, get_byte(payload, 0) # 1)
              WHERE id = {model} AND hash = {bits(anchor)};
              SET SESSION AUTHORIZATION {ALICE};
              SELECT {EVIDENCE}.result_at({model},{bits(roots[1])},0);''', failure='XX001')
    packet_hash = bundle[72:104]
    stored_codec = db.run(f'SELECT codec FROM {EVIDENCE}._objects WHERE id={model} AND hash={bits(packet_hash)};')
    assert stored_codec in ('1','2')
    db.run(f'''BEGIN;
              UPDATE {EVIDENCE}._objects SET payload = payload || '\\x00'::bytea
              WHERE id = {model} AND hash = {bits(packet_hash)};
              SET SESSION AUTHORIZATION {ALICE};
              SELECT {EVIDENCE}.result_at({model},{bits(roots[1])},0);''', failure='XX001')

    detached = db.run(f'''BEGIN;
              DELETE FROM {EVIDENCE}._versions WHERE id = {model} AND version = 0;
              DELETE FROM {EVIDENCE}._objects WHERE id = {model} AND hash = {bits(roots[0])};
              SET SESSION AUTHORIZATION {ALICE};
              SELECT {EVIDENCE}.result_at({model},{bits(roots[1])},0);
              ROLLBACK;''')
    assert detached == '{2,1,1}'
    db.run(f'''BEGIN;
              DELETE FROM {EVIDENCE}._versions WHERE id = {model} AND version = 1;
              SET SESSION AUTHORIZATION {ALICE};
              SELECT {EVIDENCE}.audit({model},{bits(roots[2])},0);''', failure='XX001')

    empty = ident(5)
    infeasible = publish(empty, ZERO, ([0, 1, 2], [0, 1], [0, 0], [0, 1, 0, 0], [0, 0], [0, 0], [], []))
    root = bytes.fromhex(db.run(f"SELECT encode({infeasible},'hex');", ALICE))
    assert db.run(f'SELECT {EVIDENCE}.result_at({empty},{bits(root)},0);', ALICE) == '{-1}'
    assert db.run(f'SELECT {EVIDENCE}.audit({empty},{bits(root)},0);', ALICE) == '1'
    assert not any(tag == 'A' for tag, _, _ in db.objects(empty).values())
    print('Integrity: corrupted anchor, trailing zlib data and catalog gaps rejected; detached read and infeasible history verified')


class Session:
    def __init__(self, db, user):
        self.process = subprocess.Popen(db.command + ['-U', user], text=True,
                                        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.process.stdin.close()
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.process.stdout.close()
        self.process.stderr.close()

    def command(self, sql):
        self.process.stdin.write(f'{sql}\n\\echo PHYDB_SESSION_END\n')
        self.process.stdin.flush()
        lines = []
        for line in self.process.stdout:
            if line.strip() == 'PHYDB_SESSION_END':
                return '\n'.join(lines)
            lines.append(line.rstrip('\n'))
        raise AssertionError(self.process.stderr.read())


def transactional_test(db, fixture, roots):
    model = ident(2)
    vectors = fixture_vectors(fixture, [13, 15, 19, 13, 15, 19])
    call = publish(model, roots[2], vectors)
    with Session(db, ALICE) as transaction:
        new_root = transaction.command(f"BEGIN; SELECT encode({call},'hex');")
        assert len(new_root) == 64

        env = {**os.environ, 'PGAPPNAME': 'phydb_waiting_writer', 'PGOPTIONS': '-c statement_timeout=10000'}
        with subprocess.Popen(db.command + ['-U', ALICE, '-c', f'SELECT {call};'], env=env, text=True,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as contender:
            for _ in range(100):
                pending = db.run("SELECT count(*) FROM pg_stat_activity WHERE "
                                 "application_name='phydb_waiting_writer' AND wait_event_type='Lock';")
                if pending == '1':
                    break
                assert contender.poll() is None, contender.communicate()
                time.sleep(0.02)
            else:
                contender.kill()
                raise AssertionError('competing writer did not wait on a PostgreSQL lock')
            transaction.command('COMMIT;')
            _, error = contender.communicate(timeout=10)
            assert contender.returncode and '40001:' in error, error

    assert db.run(f"SELECT version,encode(root,'hex') FROM {EVIDENCE}.head({model});", ALICE) == f'3|{new_root}'
    call = publish(model, bytes.fromhex(new_root), vectors)
    head_sql = f"SELECT version,encode(root,'hex') FROM {EVIDENCE}.head({model});"
    with Session(db, ALICE) as reader:
        assert reader.command('BEGIN ISOLATION LEVEL REPEATABLE READ; ' + head_sql) == f'3|{new_root}'
        next_root = db.run(f"SELECT encode({call},'hex');", ALICE)
        assert reader.command(head_sql) == f'3|{new_root}'
        assert reader.command(f'SELECT {EVIDENCE}.audit({model},{bits(bytes.fromhex(new_root))},0);') == '4'
        assert reader.command('COMMIT; ' + head_sql) == f'4|{next_root}'
    assert db.run(f'SELECT {EVIDENCE}.audit({model},{bits(bytes.fromhex(next_root))},0);', ALICE) == '5'
    print('Concurrency: second writer observed waiting on a lock, then rejected with 40001; repeatable-read head and full audit remained stable')


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('--psql', required=True)
    args.add_argument('--fixture', type=Path, required=True)
    args.add_argument('--after-restart', action='store_true')
    options = args.parse_args()
    db = Database(options.psql)
    fixture = json.loads(options.fixture.read_text(encoding='utf-8'))
    if options.after_restart:
        root = bytes.fromhex(fixture['versions'][2]['root'])
        assert db.run(f"SELECT version,encode(root,'hex') FROM {EVIDENCE}.head({ident(1)});", ALICE) == f'2|{root.hex()}'
        assert db.run(f'SELECT {EVIDENCE}.audit({ident(1)},{bits(root)},0);', ALICE) == '3'
        assert db.run(f'SELECT {EVIDENCE}.result_at({ident(1)},{bits(root)},0);', ALICE) == '{0,0,0}'
        print(f'After a PostgreSQL stop/start: pinned root {root.hex()}, all three versions audited, latest result {{0,0,0}}')
        return

    db.initialize_roles()
    roots = fixture_test(db, fixture)
    merkle_test(db)
    rollback_test(db, fixture, roots)
    permissions_test(db, fixture, roots)
    integrity_test(db, roots)
    transactional_test(db, fixture, roots)


if __name__ == '__main__':
    main()
