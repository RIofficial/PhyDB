\echo Use "ALTER EXTENSION phydb_evidence UPDATE TO 1.6" to load this file. \quit

SET LOCAL search_path = pg_catalog, pg_temp;

-- Compression is physical only. The canonical P content address and the
-- existing codec-1 reader apply to both compressor levels.
CREATE FUNCTION phydb_evidence._deflate_packet(bytea) RETURNS bytea
AS 'MODULE_PATHNAME','phydb_deflate83_fast' LANGUAGE C IMMUTABLE STRICT;

CREATE FUNCTION phydb_evidence._solve_with_header(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],
    OUT packet bigint[], OUT header bigint[]) RETURNS record
AS '$libdir/phydb','phydb_solve_with_header' LANGUAGE C IMMUTABLE PARALLEL UNSAFE;

-- Math memoization hashes every operand and packet. The storage checks still
-- run on each public read. Native R05 builds still verify on every call.
CREATE FUNCTION phydb_evidence._math_result(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[])
RETURNS bigint[] AS '$libdir/phydb','phydb_result_memo' LANGUAGE C IMMUTABLE STRICT PARALLEL UNSAFE;

CREATE FUNCTION phydb_evidence._costs(model_id uuid, cost_root bytea, k integer)
RETURNS bigint[] LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    leaves integer := (k + 127) / 128;
    bytes bytea;
    node_count integer;
    valid boolean;
BEGIN
    WITH RECURSIVE nodes(a,b,hash,tag,raw_length,raw) AS (
        SELECT 0, leaves, cost_root, o.tag, o.raw_length,
               CASE o.codec WHEN 0 THEN o.payload WHEN 1 THEN phydb_evidence._inflate(o.payload,o.raw_length) END
        FROM (VALUES (1)) AS seed(dummy)
        LEFT JOIN phydb_evidence._objects AS o ON o.id = model_id AND o.hash = cost_root
        UNION ALL
        SELECT child.a, child.b, child.hash, o.tag, o.raw_length,
               CASE o.codec WHEN 0 THEN o.payload WHEN 1 THEN phydb_evidence._inflate(o.payload,o.raw_length) END
        FROM nodes AS n
        CROSS JOIN LATERAL (VALUES
            (n.a,(n.a+n.b)/2,substring(n.raw,1,32)),
            ((n.a+n.b)/2,n.b,substring(n.raw,33,32))
        ) AS child(a,b,hash)
        LEFT JOIN phydb_evidence._objects AS o ON o.id = model_id AND o.hash = child.hash
        WHERE n.b - n.a > 1 AND n.tag = 'N' AND octet_length(n.raw) = 64
    )
    SELECT count(*), bool_and((
               tag = CASE WHEN b-a=1 THEN 'L' ELSE 'N' END
               AND octet_length(raw) = raw_length
               AND raw_length = CASE WHEN b-a=1 THEN 8*least(128,k-a*128) ELSE 64 END
               AND phydb_evidence._hash(tag,raw) = hash
           ) IS TRUE),
           string_agg(raw, ''::bytea ORDER BY a) FILTER (WHERE b-a=1)
    INTO node_count,valid,bytes
    FROM nodes;
    IF node_count <> 2*leaves-1 OR valid IS DISTINCT FROM true OR octet_length(bytes) IS DISTINCT FROM 8*k THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid authenticated cost tree';
    END IF;
    RETURN phydb_evidence._unpack(bytes);
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence._put(model_id uuid, object_tag text, raw bytea, compressed boolean)
RETURNS bytea LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    object_hash bytea := phydb_evidence._hash(object_tag, raw);
    packed bytea;
    stored phydb_evidence._objects;
    persisted_raw bytea;
BEGIN
    IF octet_length(raw) NOT BETWEEN 1 AND 33554432 OR raw IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'format-83 object exceeds its size limit';
    END IF;
    -- The selected row already has the address of the incoming bytes. Verify
    -- its tag, raw length and decoded bytes in this same read. Equality to
    -- raw (whose tagged SHA-256 was computed above) implies hash equality.
    SELECT o.* INTO stored FROM phydb_evidence._objects AS o
    WHERE o.id = model_id AND o.hash = object_hash;
    IF FOUND THEN
        IF stored.tag IS DISTINCT FROM object_tag OR
           stored.raw_length IS DISTINCT FROM octet_length(raw) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'content address collides with a different object';
        END IF;
        persisted_raw := CASE stored.codec WHEN 0 THEN stored.payload
                             WHEN 1 THEN phydb_evidence._inflate(stored.payload, stored.raw_length) END;
        IF persisted_raw IS DISTINCT FROM raw THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'content address collides with a different object';
        END IF;
        RETURN object_hash;
    END IF;
    IF compressed AND object_tag IN ('L','P','Q') THEN
        packed := CASE WHEN object_tag = 'P' AND octet_length(raw) >= 131072
            THEN phydb_evidence._deflate_packet(raw) ELSE phydb_evidence._deflate(raw) END;
    END IF;
    INSERT INTO phydb_evidence._objects VALUES (
        model_id, object_hash, object_tag, CASE WHEN packed IS NULL THEN 0 ELSE 1 END,
        octet_length(raw), coalesce(packed, raw)
    ) ON CONFLICT DO NOTHING;
    IF NOT FOUND AND phydb_evidence._get(model_id, object_hash, object_tag) IS DISTINCT FROM raw THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'content address collides with a different object';
    END IF;
    RETURN object_hash;
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence._write_tree_verified(
    model_id uuid, costs bigint[], old_costs bigint[], a integer, b integer, compressed boolean
) RETURNS bytea LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    mid integer := (a + b) / 2;
    first_index integer := a * 128 + 1;
    last_index integer := least(b * 128, cardinality(costs));
    same_costs boolean := costs[first_index:last_index] = old_costs[first_index:last_index];
    raw bytea;
    object_tag text;
BEGIN
    IF b - a = 1 THEN
        raw := phydb_evidence._pack(costs[first_index:last_index]);
        object_tag := 'L';
    ELSE
        raw := phydb_evidence._write_tree_verified(model_id, costs, old_costs, a, mid, compressed)
            || phydb_evidence._write_tree_verified(model_id, costs, old_costs, mid, b, compressed);
        object_tag := 'N';
    END IF;
    -- An equal subtree is already present and hash-verified by _read_anchor.
    IF same_costs THEN RETURN phydb_evidence._hash(object_tag, raw); END IF;
    RETURN phydb_evidence._put(model_id, object_tag, raw, compressed);
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence._read_anchor(model_id uuid, anchor_hash bytea,
                                           model_hash bytea, model phydb_evidence._model)
RETURNS phydb_evidence._anchor LANGUAGE plpgsql STABLE AS $$
DECLARE
    raw bytea;
    proof bigint[];
    result phydb_evidence._anchor;
BEGIN
    IF anchor_hash = phydb_evidence._zero() THEN RETURN result; END IF;
    raw := phydb_evidence._get(model_id, anchor_hash, 'A');
    IF substring(raw, 1, 32) IS DISTINCT FROM model_hash THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'detached anchor belongs to a different model';
    END IF;
    result.cost_hash := substring(raw, 33, 32);
    result.proof_hash := substring(raw, 65, 32);
    result.costs := phydb_evidence._unpack(phydb_evidence._read_tree(
        model_id, result.cost_hash, model.k, 0, (model.k + 127) / 128));
    proof := phydb_evidence._unpack(phydb_evidence._get(model_id, result.proof_hash, 'P'));
    result.header := phydb_evidence._math_result(model.offsets, model.labels, result.costs, model.edges,
                                           model.lo, model.hi, proof);
    IF (result.header)[1] < 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'detached anchor lacks a feasible global proof';
    END IF;
    RETURN result;
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence.publish(
    model_id uuid, expected_head bytea, offsets bigint[], labels bigint[], costs bigint[], edges bigint[],
    base_lower bigint[], base_upper bigint[], restricted_lower bigint[], restricted_upper bigint[],
    compressed boolean DEFAULT true
) RETURNS bytea
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    model phydb_evidence._model;
    stored phydb_evidence._models;
    locked phydb_evidence._heads;
    previous phydb_evidence._manifest;
    anchor phydb_evidence._anchor;
    zero_hash bytea := phydb_evidence._zero();
    anchor_hash bytea := zero_hash;
    new_root bytea;
    model_raw bytea;
    model_hash bytea;
    prior_bundle bytea;
    cost_hash bytea;
    proof_hash bytea;
    bundle_hash bytea;
    bundle bytea := ''::bytea;
    created_id uuid;
    version83 bigint;
    nr integer;
    l bigint[];
    h bigint[];
    proof bigint[];
    header bigint[];
BEGIN
    IF model_id IS NULL OR octet_length(expected_head) IS DISTINCT FROM 32 OR compressed IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'expected a model ID, 32-byte expected root and compression setting';
    END IF;
    IF NOT phydb_evidence._vector_ok(base_lower, 1, 1024) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB base lower vector';
    END IF;
    model.n := cardinality(base_lower);
    IF NOT phydb_evidence._vector_ok(base_upper, model.n, model.n) OR
       NOT phydb_evidence._vector_ok(offsets, model.n + 1, model.n + 1) OR
       NOT phydb_evidence._vector_ok(labels, model.n, 60000) OR
       NOT phydb_evidence._vector_ok(edges, 0, 2 * model.n * (model.n - 1)) OR
       cardinality(edges) % 4 <> 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB model vector shapes';
    END IF;
    model.k := cardinality(labels);
    IF NOT phydb_evidence._vector_ok(costs, model.k, model.k) OR
       NOT phydb_evidence._vector_ok(restricted_lower, 0, 64 * model.n) OR
       cardinality(restricted_lower) % model.n <> 0 OR
       NOT phydb_evidence._vector_ok(restricted_upper, cardinality(restricted_lower), cardinality(restricted_lower)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB costs or restriction vector shapes';
    END IF;
    model.offsets := offsets; model.labels := labels; model.edges := edges;
    model.lo := base_lower; model.hi := base_upper;
    nr := cardinality(restricted_lower) / model.n;
    model_raw := phydb_evidence._pack(ARRAY[model.n, model.k, cardinality(edges) / 4]::bigint[] ||
                                     offsets || labels || edges || base_lower || base_upper);
    model_hash := phydb_evidence._hash('M', model_raw);

    IF expected_head = zero_hash THEN
        WITH registered AS (
            INSERT INTO phydb_evidence._models VALUES (model_id, session_user::regrole::oid, compressed, model_hash)
            ON CONFLICT (id) DO NOTHING RETURNING id
        )
        INSERT INTO phydb_evidence._objects
        SELECT registered.id, model_hash, 'M', 0, octet_length(model_raw), model_raw FROM registered
        RETURNING id INTO created_id;
        IF created_id IS NOT NULL THEN INSERT INTO phydb_evidence._heads (id) VALUES (model_id); END IF;
    END IF;

    SELECT m.* INTO stored FROM phydb_evidence._models AS m
    WHERE m.id = model_id AND m.owner_oid = session_user::regrole::oid;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PhyDB model is unavailable to this login';
    END IF;
    SELECT current_head.* INTO STRICT locked FROM phydb_evidence._heads AS current_head
    WHERE current_head.id = model_id FOR UPDATE;
    IF coalesce(locked.root, zero_hash) IS DISTINCT FROM expected_head THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'PhyDB expected head is stale';
    END IF;
    IF stored.model_hash IS DISTINCT FROM model_hash OR stored.compressed IS DISTINCT FROM compressed THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB model and compression setting are immutable';
    END IF;
    IF phydb_evidence._get(model_id, model_hash, 'M') IS DISTINCT FROM model_raw THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB persisted model bytes differ';
    END IF;
    IF locked.version >= 9223372036854775806 THEN
        RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'PhyDB version limit reached';
    END IF;

    version83 := coalesce(locked.version, -1) + 1;
    IF version83 <> 0 THEN
        previous := phydb_evidence._read_manifest(model_id, locked.root);
        IF previous.version <> locked.version OR previous.k <> model.k OR previous.model_hash <> model_hash THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB head does not bind the immutable model';
        END IF;
        prior_bundle := phydb_evidence._get(model_id, previous.bundle_hash, 'Q');
        PERFORM phydb_evidence._bundle_count(prior_bundle, model.n);
        anchor_hash := substring(prior_bundle, 1, 32);
        anchor := phydb_evidence._read_anchor(model_id, anchor_hash, model_hash, model);
    END IF;

    -- Objects and catalog updates remain in the caller's transaction.
    IF anchor.cost_hash IS NOT NULL AND anchor.cost_hash = previous.cost_hash THEN
        -- _read_anchor authenticated every node of this exact root in this
        -- transaction and verified the global proof. HEAD is still locked.
        IF costs = anchor.costs THEN
            cost_hash := previous.cost_hash;
        ELSE
            cost_hash := phydb_evidence._write_tree_verified(model_id, costs, anchor.costs,
                0, (model.k + 127) / 128, compressed);
        END IF;
    ELSE
        cost_hash := phydb_evidence._write_tree(model_id, costs, 0, (model.k + 127) / 128,
                                               previous.cost_hash, compressed);
    END IF;
    FOR i IN 0..nr LOOP
        IF i = 0 THEN
            l := base_lower; h := base_upper;
        ELSE
            l := restricted_lower[(i - 1) * model.n + 1:i * model.n];
            h := restricted_upper[(i - 1) * model.n + 1:i * model.n];
            IF NOT phydb_evidence._nested(l, h, model) THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'restriction is outside the PhyDB base box';
            END IF;
        END IF;

        proof := phydb_evidence._transfer(offsets, costs, anchor.costs, anchor.header, l, h);
        IF proof IS NULL THEN
            SELECT solved.packet, solved.header INTO STRICT proof, header
            FROM phydb_evidence._solve_with_header(offsets, labels, costs, edges, l, h) AS solved;
        ELSE
            header := proof[2:model.n + 2];
        END IF;
        proof_hash := phydb_evidence._put(model_id, 'P', phydb_evidence._pack(proof), compressed);

        IF i = 0 THEN
            IF header[1] = -1 THEN
                anchor_hash := zero_hash;
                anchor := NULL;
            ELSIF proof[1] <> 2 THEN
                anchor_hash := phydb_evidence._put(model_id, 'A', model_hash || cost_hash || proof_hash, compressed);
                anchor := ROW(cost_hash, proof_hash, costs, header);
            END IF;
        END IF;
        bundle := bundle || phydb_evidence._pack(l || h) || proof_hash;
    END LOOP;

    bundle_hash := phydb_evidence._put(model_id, 'Q', anchor_hash ||
        phydb_evidence._pack(ARRAY[nr + 1]::bigint[]) || bundle, compressed);
    new_root := phydb_evidence._put(model_id, 'V', phydb_evidence._pack(ARRAY[version83, model.k]) ||
                                  expected_head || model_hash || cost_hash || bundle_hash, compressed);
    INSERT INTO phydb_evidence._versions VALUES (model_id, version83, new_root, model_hash, cost_hash, bundle_hash);
    UPDATE phydb_evidence._heads AS heads SET version = version83, root = new_root WHERE heads.id = model_id;
    RETURN new_root;
END;
$$;

CREATE FUNCTION phydb_evidence._inspect_checked(model_id uuid, manifest phydb_evidence._manifest,
                                      model phydb_evidence._model, query_index integer, fast_read boolean)
RETURNS bigint[] LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    raw bytea := phydb_evidence._get(model_id, manifest.bundle_hash, 'Q');
    count83 integer := phydb_evidence._bundle_count(raw, model.n);
    costs bigint[];
    anchor_hash bytea := substring(raw, 1, 32);
    anchor_raw bytea;
    anchor_cost_hash bytea;
    anchor_proof_hash bytea;
    anchor_costs bigint[];
    anchor_packet bigint[];
    anchor_header bigint[];
    entry_at integer;
    bounds bigint[];
    lo bigint[];
    hi bigint[];
    proof_hash bytea;
    packet bigint[];
    header bigint[];
    answer bigint[];
BEGIN
    IF manifest.k <> model.k THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'manifest and model label counts disagree';
    END IF;
    IF query_index IS NOT NULL AND query_index NOT BETWEEN 0 AND count83 - 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB query index is outside the bundle';
    END IF;
    costs := CASE WHEN fast_read THEN phydb_evidence._costs(model_id, manifest.cost_hash, model.k)
             ELSE phydb_evidence._unpack(phydb_evidence._read_tree(
                  model_id, manifest.cost_hash, model.k, 0, (model.k + 127) / 128)) END;
    IF anchor_hash <> phydb_evidence._zero() THEN
        anchor_raw := phydb_evidence._get(model_id, anchor_hash, 'A');
        IF substring(anchor_raw, 1, 32) IS DISTINCT FROM manifest.model_hash THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'detached anchor belongs to a different model';
        END IF;
        anchor_cost_hash := substring(anchor_raw, 33, 32);
        anchor_proof_hash := substring(anchor_raw, 65, 32);
        IF anchor_cost_hash = manifest.cost_hash THEN
            anchor_costs := costs;
        ELSE
            anchor_costs := CASE WHEN fast_read THEN phydb_evidence._costs(model_id, anchor_cost_hash, model.k)
                            ELSE phydb_evidence._unpack(phydb_evidence._read_tree(
                                 model_id, anchor_cost_hash, model.k, 0, (model.k + 127) / 128)) END;
        END IF;
        anchor_packet := phydb_evidence._unpack(phydb_evidence._get(model_id, anchor_proof_hash, 'P'));
        anchor_header := CASE WHEN fast_read THEN phydb_evidence._math_result(
            model.offsets, model.labels, anchor_costs, model.edges, model.lo, model.hi, anchor_packet)
        ELSE phydb_evidence._result(
            model.offsets, model.labels, anchor_costs, model.edges, model.lo, model.hi, anchor_packet) END;
        IF anchor_header[1] < 0 THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'detached anchor lacks a feasible global proof';
        END IF;
    END IF;
    FOR i IN 0..count83 - 1 LOOP
        entry_at := 41 + i * (16 * model.n + 32);
        bounds := phydb_evidence._unpack(substring(raw, entry_at, 16 * model.n));
        lo := bounds[1:model.n];
        hi := bounds[model.n + 1:2 * model.n];
        IF NOT phydb_evidence._nested(lo, hi, model) OR (i = 0 AND (lo <> model.lo OR hi <> model.hi)) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid bounds in format-83 bundle';
        END IF;
        proof_hash := substring(raw, entry_at + 16 * model.n, 32);
        IF proof_hash = anchor_proof_hash THEN
            packet := anchor_packet;
        ELSE
            packet := phydb_evidence._unpack(phydb_evidence._get(model_id, proof_hash, 'P'));
        END IF;
        IF packet[1] = 2 THEN
            IF packet IS DISTINCT FROM phydb_evidence._transfer(model.offsets, costs, anchor_costs, anchor_header, lo, hi) THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'format-83 transfer proof disagrees with checked anchor';
            END IF;
            header := packet[2:model.n + 2];
        ELSIF proof_hash = anchor_proof_hash AND manifest.cost_hash = anchor_cost_hash
              AND lo = model.lo AND hi = model.hi THEN
            -- The anchor proved the identical model, costs, packet, and query box in this snapshot.
            header := anchor_header;
        ELSE
            header := CASE WHEN fast_read THEN phydb_evidence._math_result(
                model.offsets, model.labels, costs, model.edges, lo, hi, packet)
            ELSE phydb_evidence._result(model.offsets, model.labels, costs, model.edges, lo, hi, packet) END;
        END IF;
        IF i = 0 THEN
            IF header[1] = -1 AND anchor_hash <> phydb_evidence._zero() THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'infeasible bundle has a detached anchor';
            ELSIF header[1] >= 0 AND packet[1] <> 2 AND
                  (anchor_cost_hash IS DISTINCT FROM manifest.cost_hash OR anchor_proof_hash IS DISTINCT FROM proof_hash) THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'fresh global proof is missing its exact anchor binding';
            END IF;
        END IF;
        IF i = query_index THEN answer := header; END IF;
    END LOOP;
    RETURN answer;
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence._inspect(model_id uuid, manifest phydb_evidence._manifest, query_index integer)
RETURNS bigint[] LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
    SELECT phydb_evidence._inspect_checked(model_id, manifest,
        phydb_evidence._read_model(model_id, manifest.model_hash), query_index, true)
$$;

CREATE OR REPLACE FUNCTION phydb_evidence.result_at(model_id uuid, trusted_root bytea, query_index integer)
RETURNS bigint[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    model phydb_evidence._model;
    entry record;
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    IF query_index IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'missing query index'; END IF;
    SELECT v.version, v.root, v.model_hash, v.cost_hash, v.bundle_hash, o.tag, o.codec, o.raw_length, o.payload
      INTO entry
      FROM phydb_evidence._versions AS v
      JOIN phydb_evidence._objects AS o ON o.id = v.id AND o.hash = v.root
      WHERE v.id = model_id AND v.root = trusted_root;
    IF NOT FOUND OR entry.tag IS DISTINCT FROM 'V' OR entry.codec IS DISTINCT FROM 0 OR
       entry.raw_length IS DISTINCT FROM 144 OR octet_length(entry.payload) IS DISTINCT FROM 144 OR
       phydb_evidence._hash('V', entry.payload) IS DISTINCT FROM trusted_root OR
       substring(entry.payload, 49, 96) IS DISTINCT FROM (entry.model_hash || entry.cost_hash || entry.bundle_hash) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'missing or inconsistent format-83 manifest';
    END IF;
    model := phydb_evidence._read_model(model_id, entry.model_hash);
    IF substring(entry.payload, 1, 16) IS DISTINCT FROM phydb_evidence._pack(ARRAY[entry.version, model.k::bigint]) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'format-83 manifest version or size disagrees';
    END IF;
    manifest := ROW(entry.version, model.k, substring(entry.payload,17,32), entry.model_hash,
                    entry.cost_hash, entry.bundle_hash);
    RETURN phydb_evidence._inspect_checked(model_id, manifest, model, query_index, true);
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence.audit(model_id uuid, trusted_head bytea, trusted_earliest bigint,
                                    trusted_signer bytea)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    current_head phydb_evidence._heads;
    checkpoint phydb_evidence._floor;
    model_hash83 bytea;
    model phydb_evidence._model;
    manifest phydb_evidence._manifest;
    entry record;
    cursor_hash bytea := trusted_head;
    cursor_version bigint;
    nversions bigint := 0;
    proof_key bytea;
    -- Lifetime is one call in one PostgreSQL statement snapshot. Cache only successful checks.
    checked bytea[] := ARRAY[]::bytea[];
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    IF octet_length(trusted_head) IS DISTINCT FROM 32 OR trusted_earliest IS NULL OR trusted_earliest < 0 OR
       (trusted_signer IS NOT NULL AND octet_length(trusted_signer) <> 32) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB external trust pins';
    END IF;
    SELECT h.* INTO STRICT current_head FROM phydb_evidence._heads AS h WHERE h.id = model_id;
    IF current_head.root IS DISTINCT FROM trusted_head OR current_head.version IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB external head does not match the snapshot';
    END IF;
    IF trusted_earliest > current_head.version THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB catalog or external earliest version mismatch';
    END IF;
    SELECT f.* INTO checkpoint FROM phydb_evidence._floor AS f WHERE f.id = model_id;
    IF FOUND THEN
        IF checkpoint.signer IS DISTINCT FROM trusted_signer THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB checkpoint signer does not match the external key';
        END IF;
        IF checkpoint.earliest IS DISTINCT FROM trusted_earliest OR checkpoint.version > current_head.version OR
           checkpoint.version < trusted_earliest OR checkpoint.version - trusted_earliest >= checkpoint.requested_window OR
           phydb_evidence._ed25519_verify(phydb_evidence._checkpoint_message(checkpoint.version, checkpoint.root,
                    checkpoint.requested_window), trusted_signer, checkpoint.signature) IS DISTINCT FROM true THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB checkpoint signature or retained floor is invalid';
        END IF;
    ELSIF trusted_earliest <> 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB truncated history lacks a signed checkpoint';
    END IF;
    SELECT m.model_hash INTO STRICT model_hash83 FROM phydb_evidence._models AS m WHERE m.id = model_id;
    model := phydb_evidence._read_model(model_id, model_hash83);
    cursor_version := current_head.version;

    FOR entry IN
        SELECT v.version, v.root, v.model_hash, v.cost_hash, v.bundle_hash, o.tag, o.codec, o.raw_length, o.payload
        FROM phydb_evidence._versions AS v
        LEFT JOIN phydb_evidence._objects AS o ON o.id = v.id AND o.hash = v.root
        WHERE v.id = model_id ORDER BY v.version DESC
    LOOP
        IF entry.version <> cursor_version OR cursor_version < trusted_earliest OR entry.root IS DISTINCT FROM cursor_hash OR
           entry.model_hash IS DISTINCT FROM model_hash83 OR
           (cursor_version = checkpoint.version AND cursor_hash IS DISTINCT FROM checkpoint.root) OR
           entry.tag IS DISTINCT FROM 'V' OR entry.codec IS DISTINCT FROM 0 OR
           entry.raw_length IS DISTINCT FROM 144 OR octet_length(entry.payload) IS DISTINCT FROM 144 OR
           phydb_evidence._hash('V', entry.payload) IS DISTINCT FROM cursor_hash OR
           substring(entry.payload, 1, 16) IS DISTINCT FROM phydb_evidence._pack(ARRAY[cursor_version, model.k::bigint]) OR
           substring(entry.payload, 49, 96) IS DISTINCT FROM (model_hash83 || entry.cost_hash || entry.bundle_hash) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB manifest, catalog, or chain disagrees';
        END IF;
        proof_key := entry.cost_hash || entry.bundle_hash;
        IF NOT (proof_key = ANY(checked)) THEN
            manifest := ROW(cursor_version, model.k, substring(entry.payload, 17, 32), model_hash83,
                            entry.cost_hash, entry.bundle_hash);
            PERFORM phydb_evidence._inspect_checked(model_id, manifest, model, NULL, false);
            IF cardinality(checked) < 256 THEN checked := array_append(checked, proof_key); END IF;
        END IF;
        cursor_hash := substring(entry.payload, 17, 32);
        cursor_version := cursor_version - 1;
        nversions := nversions + 1;
    END LOOP;
    IF cursor_version <> trusted_earliest - 1 OR (trusted_earliest = 0 AND cursor_hash <> phydb_evidence._zero()) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB retained range or genesis disagrees';
    END IF;
    RETURN nversions;
END;
$$;

-- The verified compact result is an execution API. Canonical publication
-- continues to produce the frozen self-contained or anchored Format-83 packet.
CREATE FUNCTION phydb_evidence.solve_topology(
    offsets bigint[], labels bigint[], costs bigint[], edges bigint[], lower_ranks bigint[], upper_ranks bigint[]
) RETURNS bigint[] AS '$libdir/phydb','phydb_dp_certified' LANGUAGE C IMMUTABLE PARALLEL UNSAFE;

CREATE FUNCTION phydb_evidence.query_topology_at(
    model_id uuid, trusted_root bytea, lower_ranks bigint[], upper_ranks bigint[]
) RETURNS bigint[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    model phydb_evidence._model;
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    manifest := phydb_evidence._read_manifest(model_id, trusted_root);
    model := phydb_evidence._read_model(model_id, manifest.model_hash);
    IF manifest.k <> model.k THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'manifest and model label counts disagree';
    END IF;
    IF NOT phydb_evidence._nested(lower_ranks, upper_ranks, model) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'historical query is outside the PhyDB base box';
    END IF;
    RETURN phydb_evidence.solve_topology(model.offsets, model.labels,
        phydb_evidence._costs(model_id, manifest.cost_hash, model.k),
        model.edges, lower_ranks, upper_ranks);
END;
$$;

-- Revoke administrator default grants on new entry points and helpers.
-- CREATE OR REPLACE preserved existing grants on the old public APIs.
DO $privileges$
DECLARE
    signature regprocedure;
    grantee oid;
BEGIN
    FOREACH signature IN ARRAY ARRAY[
        'phydb_evidence._deflate_packet(bytea)'::regprocedure,
        'phydb_evidence._solve_with_header(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[])'::regprocedure,
        'phydb_evidence._math_result(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[])'::regprocedure,
        'phydb_evidence._costs(uuid,bytea,integer)'::regprocedure,
        'phydb_evidence._write_tree_verified(uuid,bigint[],bigint[],integer,integer,boolean)'::regprocedure,
        'phydb_evidence._inspect_checked(uuid,phydb_evidence._manifest,phydb_evidence._model,integer,boolean)'::regprocedure,
        'phydb_evidence.solve_topology(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[])'::regprocedure,
        'phydb_evidence.query_topology_at(uuid,bytea,bigint[],bigint[])'::regprocedure
    ] LOOP
        FOR grantee IN
            SELECT DISTINCT acl.grantee FROM pg_proc AS p
            CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) AS acl
            WHERE p.oid = signature AND acl.grantee <> p.proowner
        LOOP
            EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', signature,
                CASE WHEN grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee)) END);
        END LOOP;
    END LOOP;
END;
$privileges$;
