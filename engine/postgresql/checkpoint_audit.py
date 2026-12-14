#!/usr/bin/env python3
"""Verify a PostgreSQL format-83 snapshot outside the server before checkpoint signing."""

import argparse
import ctypes as c
import hashlib
import json
from pathlib import Path
import struct
import subprocess
import uuid
import zlib

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

from compare_native import Query, Span, native_functions


ZERO = bytes(32)
MAX_OBJECT = 32 * 1024 * 1024
MAX_COST = 100_000_000_000


def require(test, message):
    if not test:
        raise ValueError(message)


def ints(raw):
    require(len(raw) % 8 == 0, 'misaligned format-83 integer vector')
    return struct.unpack(f'<{len(raw) // 8}q', raw)


def checkpoint_message(version, root, window):
    require(0 <= version < 2**63 - 1 and len(root) == 32 and 1 <= window <= 1_000_000,
            'invalid checkpoint version, root or window')
    return b'PHYDB83-CKPT' + struct.pack('<q32sq', version, root, window)


def fetch_snapshot(psql, model_id):
    model_id = uuid.UUID(str(model_id))
    sql = f"""
        BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
        SET LOCAL search_path = pg_catalog, pg_temp;
        SELECT json_build_array('head',m.id,encode(m.model_hash,'hex'),h.version,encode(h.root,'hex'))
        FROM phydb_evidence._models m JOIN phydb_evidence._heads h USING (id) WHERE m.id = '{model_id}'
        UNION ALL
        SELECT json_build_array('floor',f.version,encode(f.root,'hex'),f.requested_window,f.earliest,
                                encode(f.signer,'hex'),encode(f.signature,'hex'))
        FROM phydb_evidence._floor f WHERE f.id = '{model_id}'
        UNION ALL
        SELECT json_build_array('version',v.version,encode(v.root,'hex'),encode(coalesce(v.model_hash,m.model_hash),'hex'),
                                encode(v.cost_hash,'hex'),encode(v.bundle_hash,'hex'))
        FROM phydb_evidence._versions v JOIN phydb_evidence._models m USING (id) WHERE v.id = '{model_id}';
        SELECT to_regprocedure('phydb_evidence._snapshot_objects(uuid)') IS NOT NULL AS can_export \\gset
        \\if :can_export
        SELECT json_build_array('object',encode(o.hash,'hex'),o.tag,o.codec,o.raw_length,encode(o.payload,'hex'))
        FROM phydb_evidence._snapshot_objects('{model_id}') AS o;
        \\else
        SELECT json_build_array('object',encode(o.hash,'hex'),o.tag,o.codec,o.raw_length,encode(o.payload,'hex'))
        FROM phydb_evidence._objects o WHERE o.id = '{model_id}';
        \\endif
        COMMIT;
    """
    command = [psql, '-XqAt', '-v', 'ON_ERROR_STOP=1']
    output = subprocess.run(command, input=sql, text=True, capture_output=True, check=True)
    return [json.loads(line) for line in output.stdout.splitlines()]


def native_check(lib, n, k, m, vectors, packet):
    require(2 <= len(packet) <= MAX_OBJECT // 8 and packet[0] in (0, 1), 'expected a self-contained proof')
    arrays = [(c.c_int64 * len(vector))(*vector) for vector in vectors]
    query = Query(n, k, m, *(Span(array, len(array)) for array in arrays))
    proof = (c.c_int64 * len(packet))(*packet)
    result = (c.c_int64 * (n + 1))()
    require(lib.p84_check(c.byref(query), Span(proof, len(packet))) == 1, 'native proof rejected by external verifier')
    require(lib.p83_result_header(n, proof, len(packet), result) == 0, 'invalid checked result header')
    return tuple(result[:1] if result[0] == -1 else result)


class Snapshot:
    def __init__(self, rows):
        self.head = None
        self.floor = None
        self.catalog = {}
        self.objects = {}
        self.decoded = {}
        for kind, *fields in rows:
            if kind == 'head':
                require(self.head is None, 'duplicate HEAD')
                self.head = fields
            elif kind == 'floor':
                require(self.floor is None, 'duplicate checkpoint')
                self.floor = fields
            elif kind == 'version':
                version, *hashes = fields
                require(version not in self.catalog, 'duplicate catalog version')
                self.catalog[version] = tuple(map(bytes.fromhex, hashes))
            elif kind == 'object':
                object_hash, *stored = fields
                key = bytes.fromhex(object_hash)
                require(key not in self.objects, 'duplicate content address')
                self.objects[key] = stored
            else:
                raise ValueError(f'unknown snapshot record {kind}')

    def get(self, key, tag):
        require(len(key) == 32 and key != ZERO and key in self.objects, 'missing content address')
        stored_tag, codec, raw_length, payload_hex = self.objects[key]
        require(tag == stored_tag and 1 <= raw_length <= MAX_OBJECT and len(payload_hex) <= 2 * raw_length,
                'invalid object metadata')
        if key in self.decoded:
            return self.decoded[key]
        payload = bytes.fromhex(payload_hex)
        if codec == 0:
            raw = payload
        else:
            require(codec == 1 and tag in ('L', 'P', 'Q') and len(payload) < raw_length, 'invalid object codec')
            decompressor = zlib.decompressobj()
            raw = decompressor.decompress(payload, raw_length + 1)
            require(decompressor.eof and not decompressor.unused_data and not decompressor.unconsumed_tail,
                    'invalid zlib payload framing')
        require(len(raw) == raw_length and hashlib.sha256(tag.encode('ascii') + raw).digest() == key,
                'invalid object length or hash')
        self.decoded[key] = raw
        return raw

    def costs(self, root, k):
        def walk(key, first, end):
            if end - first == 1:
                leaf = ints(self.get(key, 'L'))
                require(len(leaf) == min(128, k - first * 128), 'invalid cost-tree leaf size')
                return leaf
            node = self.get(key, 'N')
            require(len(node) == 64, 'invalid cost-tree node size')
            middle = (first + end) // 2
            return walk(node[:32], first, middle) + walk(node[32:], middle, end)

        costs = walk(root, 0, (k + 127) // 128)
        require(len(costs) == k and all(0 <= cost <= MAX_COST for cost in costs), 'invalid authenticated cost vector')
        return costs

    def validate(self, lib, model_id, root, earliest, trusted_signer):
        require(self.head is not None and len(root) == 32 and earliest >= 0, 'missing HEAD or invalid trust pins')
        model_id_actual, model_hex, head_version, root_hex = self.head
        require(model_id_actual == str(uuid.UUID(str(model_id))) and bytes.fromhex(root_hex) == root,
                'model ID or externally pinned HEAD disagrees')
        require(0 <= earliest <= head_version < 2**63 - 1 and len(self.catalog) == head_version - earliest + 1,
                'externally pinned retention range disagrees with catalog')
        if self.floor is None:
            require(earliest == 0, 'truncated catalog lacks signed checkpoint')
        else:
            version, checkpoint_hex, window, floor_earliest, signer_hex, signature_hex = self.floor
            require(earliest == floor_earliest and earliest <= version <= head_version and version - earliest < window,
                    'checkpoint retention metadata disagrees')
            require(trusted_signer is not None and bytes.fromhex(signer_hex) == trusted_signer,
                    'checkpoint signer disagrees with the external key')
            checkpoint_root = bytes.fromhex(checkpoint_hex)
            require(version in self.catalog and self.catalog[version][0] == checkpoint_root,
                    'checkpoint root disagrees with version catalog')
            Ed25519PublicKey.from_public_bytes(trusted_signer).verify(
                bytes.fromhex(signature_hex), checkpoint_message(version, checkpoint_root, window))

        model_hash = bytes.fromhex(model_hex)
        model = ints(self.get(model_hash, 'M'))
        require(len(model) >= 3, 'truncated model')
        n, k, m = model[:3]
        require(1 <= n <= 1024 and n <= k <= 60000 and 0 <= m <= n * (n - 1) // 2
                and len(model) == 4 + 3 * n + k + 4 * m, 'invalid model dimensions')
        at_labels = 4 + n
        at_edges = at_labels + k
        at_lower = at_edges + 4 * m
        offsets, labels = model[3:at_labels], model[at_labels:at_edges]
        edges = model[at_edges:at_lower]
        base_lower, base_upper = model[at_lower:at_lower + n], model[at_lower + n:]

        for version in range(head_version, earliest - 1, -1):
            raw = self.get(root, 'V')
            require(len(raw) == 144 and ints(raw[:16]) == (version, k), 'invalid version manifest fields')
            parent, current_model, cost_hash, bundle_hash = (raw[i:i + 32] for i in (16, 48, 80, 112))
            require(current_model == model_hash and self.catalog.get(version) == (root, model_hash, cost_hash, bundle_hash),
                    'version manifest and catalog disagree')
            costs = self.costs(cost_hash, k)
            bundle = self.get(bundle_hash, 'Q')
            require(len(bundle) >= 40, 'truncated query bundle')
            anchor_hash, count = bundle[:32], ints(bundle[32:40])[0]
            require(1 <= count <= 65 and len(bundle) == 40 + count * (16 * n + 32), 'invalid query bundle length')
            old_costs = old_header = None
            if anchor_hash != ZERO:
                anchor = self.get(anchor_hash, 'A')
                require(len(anchor) == 96 and anchor[:32] == model_hash, 'detached anchor model disagrees')
                old_costs = self.costs(anchor[32:64], k)
                old_proof = ints(self.get(anchor[64:], 'P'))
                old_header = native_check(lib, n, k, m,
                                          (offsets, labels, old_costs, edges, base_lower, base_upper), old_proof)
                require(old_header[0] >= 0, 'detached anchor is infeasible')

            for index in range(count):
                start = 40 + index * (16 * n + 32)
                bounds = ints(bundle[start:start + 16 * n])
                lo, hi = bounds[:n], bounds[n:]
                require(all(a <= l <= h <= b for a, l, h, b in zip(base_lower, lo, hi, base_upper)),
                        'restriction exceeds authenticated base bounds')
                require(index != 0 or (lo, hi) == (base_lower, base_upper), 'global box disagrees')
                proof_hash = bundle[start + 16 * n:start + 16 * n + 32]
                packet = ints(self.get(proof_hash, 'P'))
                require(len(packet) >= 2, 'truncated proof')
                if packet[0] == 2:
                    require(old_header is not None, 'transfer lacks a verified global anchor')
                    ranks = old_header[1:]
                    require(all(l <= rank <= h for l, rank, h in zip(lo, ranks, hi)), 'anchor witness outside target box')
                    difference = tuple(new - old for new, old in zip(costs, old_costs))
                    lower_bound = old_header[0] + sum(min(difference[o + l:o + h + 1]) for o, l, h in zip(offsets, lo, hi))
                    upper_bound = old_header[0] + sum(difference[o + r] for o, r in zip(offsets, ranks))
                    require(lower_bound == upper_bound and 0 <= upper_bound < 2**63 - 1 and
                            packet == (2, upper_bound, *ranks), 'invalid anchored transfer proof')
                else:
                    header = native_check(lib, n, k, m, (offsets, labels, costs, edges, lo, hi), packet)
                    if index == 0 and header[0] == -1:
                        require(anchor_hash == ZERO, 'infeasible global query has an anchor')
                    if index == 0 and header[0] >= 0:
                        require(anchor_hash != ZERO and anchor == model_hash + cost_hash + proof_hash,
                                'fresh global proof has wrong anchor')
            root = parent

        require(earliest != 0 or root == ZERO, 'genesis has a parent')
        return head_version


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--psql', required=True)
    parser.add_argument('--core', type=Path, required=True)
    parser.add_argument('--model', type=uuid.UUID, required=True)
    parser.add_argument('--head', type=bytes.fromhex, required=True)
    parser.add_argument('--earliest', type=int, required=True)
    parser.add_argument('--signer', type=bytes.fromhex)
    parser.add_argument('--window', type=int, required=True)
    args = parser.parse_args()
    snapshot = Snapshot(fetch_snapshot(args.psql, args.model))
    version = snapshot.validate(native_functions(args.core.resolve()), args.model, args.head, args.earliest, args.signer)
    message = checkpoint_message(version, args.head, args.window)
    print(json.dumps({'model': str(args.model), 'version': version, 'head': args.head.hex(),
                      'prior_earliest': args.earliest, 'actual_earliest': max(args.earliest, version - args.window + 1),
                      'requested_window': args.window, 'message_hex': message.hex()}))


if __name__ == '__main__':
    main()
