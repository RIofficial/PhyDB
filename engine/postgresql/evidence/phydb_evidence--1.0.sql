\echo Use "CREATE EXTENSION phydb_evidence" to load this file. \quit

SET LOCAL search_path = pg_catalog, pg_temp;

DO $install$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_catalog.pg_namespace AS ns
        WHERE ns.nspname = 'phydb_evidence'
          AND (ns.nspowner <> current_user::pg_catalog.regrole::oid OR EXISTS (
                SELECT 1 FROM pg_catalog.aclexplode(ns.nspacl) AS acl
                WHERE acl.privilege_type = 'CREATE' AND acl.grantee <> ns.nspowner
          ))
    ) OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc AS proc
        WHERE proc.pronamespace = 'phydb_evidence'::pg_catalog.regnamespace
    ) OR EXISTS (
        SELECT 1 FROM pg_catalog.pg_class AS relation
        WHERE relation.relnamespace = 'phydb_evidence'::pg_catalog.regnamespace
    ) THEN
        RAISE EXCEPTION 'phydb_evidence requires an empty, extension-owner-controlled schema';
    END IF;
END;
$install$;

REVOKE ALL ON SCHEMA phydb_evidence FROM PUBLIC;

CREATE FUNCTION phydb_evidence._zero() RETURNS bytea
LANGUAGE sql IMMUTABLE AS $$ SELECT pg_catalog.decode(pg_catalog.repeat('0', 64), 'hex') $$;

CREATE TABLE phydb_evidence._models (
    id uuid PRIMARY KEY,
    owner_oid oid NOT NULL,
    compressed boolean NOT NULL,
    model_hash bytea NOT NULL CHECK (octet_length(model_hash) = 32),
    UNIQUE (id, model_hash)
);

CREATE TABLE phydb_evidence._objects (
    id uuid NOT NULL REFERENCES phydb_evidence._models (id),
    hash bytea NOT NULL CHECK (octet_length(hash) = 32 AND hash <> phydb_evidence._zero()),
    tag text NOT NULL,
    codec smallint NOT NULL,
    raw_length integer NOT NULL CHECK (raw_length BETWEEN 1 AND 33554432),
    payload bytea NOT NULL,
    PRIMARY KEY (id, hash),
    CHECK ((codec = 0 AND octet_length(payload) = raw_length) OR
           (codec = 1 AND tag IN ('L','P','Q') AND octet_length(payload) BETWEEN 1 AND raw_length - 1)),
    CHECK (CASE tag
           WHEN 'M' THEN raw_length >= 64 AND raw_length % 8 = 0
           WHEN 'L' THEN raw_length BETWEEN 8 AND 1024 AND raw_length % 8 = 0
           WHEN 'N' THEN raw_length = 64
           WHEN 'P' THEN raw_length >= 16 AND raw_length % 8 = 0
           WHEN 'A' THEN raw_length = 96
           WHEN 'Q' THEN raw_length BETWEEN 88 AND 1067080 AND raw_length % 8 = 0
           WHEN 'V' THEN raw_length = 144
           ELSE false END)
);

ALTER TABLE phydb_evidence._models ADD FOREIGN KEY (id, model_hash)
    REFERENCES phydb_evidence._objects (id, hash) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE phydb_evidence._versions (
    id uuid NOT NULL,
    version bigint NOT NULL CHECK (version >= 0 AND version < 9223372036854775807),
    root bytea NOT NULL,
    model_hash bytea NOT NULL,
    cost_hash bytea NOT NULL,
    bundle_hash bytea NOT NULL,
    PRIMARY KEY (id, version),
    UNIQUE (id, root),
    UNIQUE (id, version, root),
    FOREIGN KEY (id, model_hash) REFERENCES phydb_evidence._models (id, model_hash),
    FOREIGN KEY (id, root) REFERENCES phydb_evidence._objects (id, hash),
    FOREIGN KEY (id, cost_hash) REFERENCES phydb_evidence._objects (id, hash),
    FOREIGN KEY (id, bundle_hash) REFERENCES phydb_evidence._objects (id, hash)
);

CREATE TABLE phydb_evidence._heads (
    id uuid PRIMARY KEY REFERENCES phydb_evidence._models (id),
    version bigint,
    root bytea,
    CHECK ((version IS NULL) = (root IS NULL)),
    FOREIGN KEY (id, version, root) REFERENCES phydb_evidence._versions (id, version, root)
);

CREATE TYPE phydb_evidence._model AS (
    n integer, k integer, offsets bigint[], labels bigint[], edges bigint[],
    lo bigint[], hi bigint[]
);
CREATE TYPE phydb_evidence._manifest AS (
    version bigint, k integer, parent bytea, model_hash bytea, cost_hash bytea, bundle_hash bytea
);
CREATE TYPE phydb_evidence._anchor AS (
    cost_hash bytea, proof_hash bytea, costs bigint[], header bigint[]
);

CREATE FUNCTION phydb_evidence._pack(bigint[]) RETURNS bytea
AS 'MODULE_PATHNAME', 'phydb_pack83' LANGUAGE C IMMUTABLE STRICT;
CREATE FUNCTION phydb_evidence._unpack(bytea) RETURNS bigint[]
AS 'MODULE_PATHNAME', 'phydb_unpack83' LANGUAGE C IMMUTABLE STRICT;
CREATE FUNCTION phydb_evidence._deflate(bytea) RETURNS bytea
AS 'MODULE_PATHNAME', 'phydb_deflate83' LANGUAGE C IMMUTABLE STRICT;
CREATE FUNCTION phydb_evidence._inflate(bytea, integer) RETURNS bytea
AS 'MODULE_PATHNAME', 'phydb_inflate83' LANGUAGE C IMMUTABLE STRICT;
CREATE FUNCTION phydb_evidence._transfer(bigint[], bigint[], bigint[], bigint[], bigint[], bigint[])
RETURNS bigint[] AS 'MODULE_PATHNAME', 'phydb_transfer83' LANGUAGE C IMMUTABLE STRICT;

-- Import the same C entry points into this controlled schema.
CREATE FUNCTION phydb_evidence._solve(bigint[], bigint[], bigint[], bigint[], bigint[], bigint[])
RETURNS bigint[] AS '$libdir/phydb', 'phydb_solve' LANGUAGE C IMMUTABLE;
CREATE FUNCTION phydb_evidence._result(bigint[], bigint[], bigint[], bigint[], bigint[], bigint[], bigint[])
RETURNS bigint[] AS '$libdir/phydb', 'phydb_result' LANGUAGE C IMMUTABLE;

CREATE FUNCTION phydb_evidence._vector_ok(a bigint[], min_size integer, max_size integer)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE WHEN a IS NULL OR cardinality(a) NOT BETWEEN min_size AND max_size THEN false
                WHEN cardinality(a) = 0 THEN true
                WHEN array_ndims(a) <> 1 OR array_lower(a, 1) <> 1 THEN false
                ELSE array_position(a, NULL::bigint) IS NULL END
$$;

CREATE FUNCTION phydb_evidence._hash(tag text, raw bytea) RETURNS bytea
LANGUAGE sql STRICT AS $$ SELECT sha256(convert_to(tag, 'UTF8') || raw) $$;

CREATE FUNCTION phydb_evidence._get(model_id uuid, object_hash bytea, expected_tag text)
RETURNS bytea LANGUAGE plpgsql STABLE AS $$
DECLARE
    stored phydb_evidence._objects;
    raw bytea;
BEGIN
    SELECT o.* INTO stored FROM phydb_evidence._objects AS o
    WHERE o.id = model_id AND o.hash = object_hash;
    IF NOT FOUND OR stored.tag IS DISTINCT FROM expected_tag THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'missing or mistyped format-83 object';
    END IF;
    raw := CASE stored.codec WHEN 0 THEN stored.payload
               WHEN 1 THEN phydb_evidence._inflate(stored.payload, stored.raw_length) END;
    IF octet_length(raw) IS DISTINCT FROM stored.raw_length OR
       phydb_evidence._hash(stored.tag, raw) IS DISTINCT FROM object_hash THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'format-83 object hash or length mismatch';
    END IF;
    RETURN raw;
END;
$$;

CREATE FUNCTION phydb_evidence._put(model_id uuid, object_tag text, raw bytea, compressed boolean)
RETURNS bytea LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    object_hash bytea := phydb_evidence._hash(object_tag, raw);
    packed bytea;
BEGIN
    IF octet_length(raw) NOT BETWEEN 1 AND 33554432 OR raw IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'format-83 object exceeds its size limit';
    END IF;
    IF EXISTS (SELECT 1 FROM phydb_evidence._objects AS o WHERE o.id = model_id AND o.hash = object_hash) THEN
        IF phydb_evidence._get(model_id, object_hash, object_tag) IS DISTINCT FROM raw THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'content address collides with a different object';
        END IF;
        RETURN object_hash;
    END IF;
    IF compressed AND object_tag IN ('L','P','Q') THEN
        packed := phydb_evidence._deflate(raw);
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

CREATE FUNCTION phydb_evidence._read_model(model_id uuid, object_hash bytea)
RETURNS phydb_evidence._model LANGUAGE plpgsql STABLE AS $$
DECLARE
    values83 bigint[] := phydb_evidence._unpack(phydb_evidence._get(model_id, object_hash, 'M'));
    n integer;
    k integer;
    m integer;
    start_at integer := 4;
    result phydb_evidence._model;
BEGIN
    IF NOT coalesce(values83[1] BETWEEN 1 AND 1024 AND values83[2] BETWEEN values83[1] AND 60000, false) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid format-83 model dimensions';
    END IF;
    IF NOT coalesce(values83[3] BETWEEN 0 AND values83[1] * (values83[1] - 1) / 2, false) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid format-83 edge count';
    END IF;
    n := values83[1]; k := values83[2]; m := values83[3];
    IF cardinality(values83) <> 4 + 3 * n + k + 4 * m THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid format-83 model length';
    END IF;
    result.n := n; result.k := k;
    result.offsets := values83[start_at:start_at + n];
    start_at := start_at + n + 1;
    result.labels := values83[start_at:start_at + k - 1];
    start_at := start_at + k;
    result.edges := values83[start_at:start_at + 4 * m - 1];
    start_at := start_at + 4 * m;
    result.lo := values83[start_at:start_at + n - 1];
    result.hi := values83[start_at + n:start_at + 2 * n - 1];
    RETURN result;
END;
$$;

CREATE FUNCTION phydb_evidence._read_manifest(model_id uuid, trusted_root bytea)
RETURNS phydb_evidence._manifest LANGUAGE plpgsql STABLE AS $$
DECLARE
    raw bytea := phydb_evidence._get(model_id, trusted_root, 'V');
    numbers bigint[] := phydb_evidence._unpack(substring(raw, 1, 16));
    result phydb_evidence._manifest;
BEGIN
    IF octet_length(raw) <> 144 OR numbers[1] < 0 OR numbers[2] NOT BETWEEN 1 AND 60000 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid format-83 manifest';
    END IF;
    result := ROW(numbers[1], numbers[2]::integer, substring(raw, 17, 32),
                  substring(raw, 49, 32), substring(raw, 81, 32), substring(raw, 113, 32));
    IF NOT EXISTS (
        SELECT 1 FROM phydb_evidence._versions AS v
        WHERE v.id = model_id AND v.version = result.version AND v.root = trusted_root
          AND v.model_hash = result.model_hash AND v.cost_hash = result.cost_hash
          AND v.bundle_hash = result.bundle_hash
    ) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'format-83 manifest and version catalog disagree';
    END IF;
    RETURN result;
END;
$$;

CREATE FUNCTION phydb_evidence._write_tree(model_id uuid, costs bigint[], a integer, b integer,
                                          old_hash bytea, compressed boolean)
RETURNS bytea LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    mid integer := (a + b) / 2;
    raw bytea;
    prior bytea;
    left_hash bytea;
    right_hash bytea;
BEGIN
    IF b - a = 1 THEN
        raw := phydb_evidence._pack(costs[a * 128 + 1:least(b * 128, cardinality(costs))]);
        IF old_hash IS NOT NULL THEN
            prior := phydb_evidence._get(model_id, old_hash, 'L');
            IF octet_length(prior) <> octet_length(raw) THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid prior Merkle leaf length';
            END IF;
            IF prior = raw THEN RETURN old_hash; END IF;
        END IF;
        RETURN phydb_evidence._put(model_id, 'L', raw, compressed);
    END IF;
    IF old_hash IS NOT NULL THEN prior := phydb_evidence._get(model_id, old_hash, 'N'); END IF;
    left_hash := phydb_evidence._write_tree(model_id, costs, a, mid, substring(prior, 1, 32), compressed);
    right_hash := phydb_evidence._write_tree(model_id, costs, mid, b, substring(prior, 33, 32), compressed);
    raw := left_hash || right_hash;
    IF raw = prior THEN RETURN old_hash; END IF;
    RETURN phydb_evidence._put(model_id, 'N', raw, compressed);
END;
$$;

CREATE FUNCTION phydb_evidence._read_tree(model_id uuid, tree_hash bytea, k integer, a integer, b integer)
RETURNS bytea LANGUAGE plpgsql STABLE AS $$
DECLARE
    mid integer := (a + b) / 2;
    raw bytea;
BEGIN
    IF b - a = 1 THEN
        raw := phydb_evidence._get(model_id, tree_hash, 'L');
        IF octet_length(raw) <> 8 * least(128, k - a * 128) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid Merkle leaf length';
        END IF;
        RETURN raw;
    END IF;
    raw := phydb_evidence._get(model_id, tree_hash, 'N');
    RETURN phydb_evidence._read_tree(model_id, substring(raw, 1, 32), k, a, mid)
        || phydb_evidence._read_tree(model_id, substring(raw, 33, 32), k, mid, b);
END;
$$;

CREATE FUNCTION phydb_evidence._nested(l bigint[], h bigint[], model phydb_evidence._model)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
    SELECT phydb_evidence._vector_ok(l, model.n, model.n)
       AND phydb_evidence._vector_ok(h, model.n, model.n)
       AND NOT EXISTS (SELECT 1 FROM generate_series(1, model.n) AS i
                       WHERE l[i] < (model.lo)[i] OR h[i] > (model.hi)[i] OR l[i] > h[i])
$$;

CREATE FUNCTION phydb_evidence._read_anchor(model_id uuid, anchor_hash bytea,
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
    result.header := phydb_evidence._result(model.offsets, model.labels, result.costs, model.edges,
                                           model.lo, model.hi, proof);
    IF (result.header)[1] < 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'detached anchor lacks a feasible global proof';
    END IF;
    RETURN result;
END;
$$;

CREATE FUNCTION phydb_evidence._bundle_count(raw bytea, n integer) RETURNS integer
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE
    count83 bigint;
BEGIN
    IF octet_length(raw) < 40 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'truncated format-83 query bundle';
    END IF;
    count83 := (phydb_evidence._unpack(substring(raw, 33, 8)))[1];
    IF count83 NOT BETWEEN 1 AND 65 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid format-83 query count';
    END IF;
    IF octet_length(raw) <> 40 + count83 * (16 * n + 32) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid format-83 query bundle length';
    END IF;
    RETURN count83::integer;
END;
$$;

CREATE FUNCTION phydb_evidence._require_owner(model_id uuid) RETURNS void
LANGUAGE plpgsql STABLE AS $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM phydb_evidence._models AS m
                   WHERE m.id = model_id AND m.owner_oid = session_user::regrole::oid) THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PhyDB model is unavailable to this login';
    END IF;
END;
$$;

CREATE FUNCTION phydb_evidence.publish(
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
    cost_hash := phydb_evidence._write_tree(model_id, costs, 0, (model.k + 127) / 128,
                                           previous.cost_hash, compressed);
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
            proof := phydb_evidence._solve(offsets, labels, costs, edges, l, h);
            header := phydb_evidence._result(offsets, labels, costs, edges, l, h, proof);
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

CREATE FUNCTION phydb_evidence.head(model_id uuid) RETURNS TABLE (version bigint, root bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    RETURN QUERY SELECT coalesce(h.version, -1), coalesce(h.root, phydb_evidence._zero())
                 FROM phydb_evidence._heads AS h WHERE h.id = model_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'missing PhyDB head';
    END IF;
END;
$$;

CREATE FUNCTION phydb_evidence._inspect(model_id uuid, manifest phydb_evidence._manifest, query_index integer)
RETURNS bigint[] LANGUAGE plpgsql STABLE AS $$
DECLARE
    model phydb_evidence._model := phydb_evidence._read_model(model_id, manifest.model_hash);
    raw bytea := phydb_evidence._get(model_id, manifest.bundle_hash, 'Q');
    count83 integer := phydb_evidence._bundle_count(raw, model.n);
    costs bigint[];
    anchor_hash bytea := substring(raw, 1, 32);
    anchor phydb_evidence._anchor;
    entry_at integer;
    bounds bigint[];
    l bigint[];
    h bigint[];
    proof_hash bytea;
    packet bigint[];
    header bigint[];
    result bigint[];
BEGIN
    IF manifest.k <> model.k THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'manifest and model label counts disagree';
    END IF;
    IF query_index IS NOT NULL AND query_index NOT BETWEEN 0 AND count83 - 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB query index is outside the bundle';
    END IF;
    costs := phydb_evidence._unpack(phydb_evidence._read_tree(
        model_id, manifest.cost_hash, model.k, 0, (model.k + 127) / 128));
    anchor := phydb_evidence._read_anchor(model_id, anchor_hash, manifest.model_hash, model);
    FOR i IN 0..count83 - 1 LOOP
        entry_at := 41 + i * (16 * model.n + 32);
        bounds := phydb_evidence._unpack(substring(raw, entry_at, 16 * model.n));
        l := bounds[1:model.n];
        h := bounds[model.n + 1:2 * model.n];
        IF NOT phydb_evidence._nested(l, h, model) OR (i = 0 AND (l <> model.lo OR h <> model.hi)) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid bounds in format-83 bundle';
        END IF;
        proof_hash := substring(raw, entry_at + 16 * model.n, 32);
        packet := phydb_evidence._unpack(phydb_evidence._get(model_id, proof_hash, 'P'));
        IF packet[1] = 2 THEN
            IF packet IS DISTINCT FROM phydb_evidence._transfer(model.offsets, costs, anchor.costs, anchor.header, l, h) THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'format-83 transfer proof disagrees with checked anchor';
            END IF;
            header := packet[2:model.n + 2];
        ELSE
            header := phydb_evidence._result(model.offsets, model.labels, costs, model.edges, l, h, packet);
        END IF;
        IF i = 0 THEN
            IF header[1] = -1 AND anchor_hash <> phydb_evidence._zero() THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'infeasible bundle has a detached anchor';
            ELSIF header[1] >= 0 AND packet[1] <> 2 AND
                  (anchor.cost_hash IS DISTINCT FROM manifest.cost_hash OR anchor.proof_hash IS DISTINCT FROM proof_hash) THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'fresh global proof is missing its exact anchor binding';
            END IF;
        END IF;
        IF i = query_index THEN result := header; END IF;
    END LOOP;
    RETURN result;
END;
$$;

CREATE FUNCTION phydb_evidence.result_at(model_id uuid, trusted_root bytea, query_index integer)
RETURNS bigint[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    IF query_index IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'missing query index'; END IF;
    RETURN phydb_evidence._inspect(model_id, phydb_evidence._read_manifest(model_id, trusted_root), query_index);
END;
$$;

CREATE FUNCTION phydb_evidence.query_at(model_id uuid, trusted_root bytea, lower_ranks bigint[], upper_ranks bigint[])
RETURNS bigint[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    model phydb_evidence._model;
    costs bigint[];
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
    costs := phydb_evidence._unpack(phydb_evidence._read_tree(
        model_id, manifest.cost_hash, model.k, 0, (model.k + 127) / 128));
    RETURN phydb_evidence._solve(model.offsets, model.labels, costs, model.edges, lower_ranks, upper_ranks);
END;
$$;

CREATE FUNCTION phydb_evidence.audit(model_id uuid, trusted_head bytea, trusted_earliest bigint)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    current_head phydb_evidence._heads;
    manifest phydb_evidence._manifest;
    cursor_hash bytea;
    cursor_version bigint;
    earliest bigint;
    latest bigint;
    version_count bigint;
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    SELECT h.* INTO STRICT current_head FROM phydb_evidence._heads AS h WHERE h.id = model_id;
    IF current_head.root IS DISTINCT FROM trusted_head OR current_head.version IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB external head does not match the snapshot';
    END IF;
    SELECT min(v.version), max(v.version), count(*) INTO earliest, latest, version_count
    FROM phydb_evidence._versions AS v WHERE v.id = model_id;
    IF earliest IS DISTINCT FROM trusted_earliest OR earliest IS DISTINCT FROM 0::bigint OR
       latest IS DISTINCT FROM current_head.version OR version_count <> current_head.version + 1 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB catalog or external earliest version mismatch';
    END IF;

    cursor_hash := trusted_head;
    cursor_version := current_head.version;
    WHILE cursor_version >= 0 LOOP
        manifest := phydb_evidence._read_manifest(model_id, cursor_hash);
        IF manifest.version <> cursor_version THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB version chain is out of order';
        END IF;
        PERFORM phydb_evidence._inspect(model_id, manifest, NULL);
        cursor_hash := manifest.parent;
        cursor_version := cursor_version - 1;
    END LOOP;
    IF cursor_hash <> phydb_evidence._zero() THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB genesis has a parent';
    END IF;
    RETURN version_count;
END;
$$;

CREATE FUNCTION phydb_evidence.export_model_cost(model_id uuid, trusted_root bytea)
RETURNS bytea LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    model_raw bytea;
    cost_raw bytea;
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    manifest := phydb_evidence._read_manifest(model_id, trusted_root);
    model_raw := phydb_evidence._get(model_id, manifest.model_hash, 'M');
    IF (phydb_evidence._unpack(substring(model_raw, 9, 8)))[1] <> manifest.k THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'manifest and model label counts disagree';
    END IF;
    cost_raw := phydb_evidence._read_tree(model_id, manifest.cost_hash, manifest.k, 0, (manifest.k + 127) / 128);
    RETURN phydb_evidence._pack(ARRAY[octet_length(model_raw), octet_length(cost_raw)]::bigint[]) || model_raw || cost_raw;
END;
$$;

CREATE FUNCTION phydb_evidence.cost_proof(model_id uuid, trusted_root bytea, trusted_model bytea, flat_index integer)
RETURNS bytea LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    a integer := 0;
    b integer;
    mid integer;
    leaf_index integer;
    cursor_hash bytea;
    raw bytea;
    path bytea := ''::bytea;
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    manifest := phydb_evidence._read_manifest(model_id, trusted_root);
    IF manifest.model_hash IS DISTINCT FROM trusted_model OR flat_index IS NULL OR
       flat_index NOT BETWEEN 0 AND manifest.k - 1 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB trusted model or cost index does not match';
    END IF;
    raw := phydb_evidence._get(model_id, trusted_model, 'M');
    IF (phydb_evidence._unpack(substring(raw, 9, 8)))[1] <> manifest.k THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'manifest and model label counts disagree';
    END IF;
    b := (manifest.k + 127) / 128;
    leaf_index := flat_index / 128;
    cursor_hash := manifest.cost_hash;
    WHILE b - a > 1 LOOP
        mid := (a + b) / 2;
        raw := phydb_evidence._get(model_id, cursor_hash, 'N');
        IF leaf_index < mid THEN
            path := path || '\x00'::bytea || substring(raw, 33, 32);
            cursor_hash := substring(raw, 1, 32);
            b := mid;
        ELSE
            path := path || '\x01'::bytea || substring(raw, 1, 32);
            cursor_hash := substring(raw, 33, 32);
            a := mid;
        END IF;
    END LOOP;
    raw := phydb_evidence._get(model_id, cursor_hash, 'L');
    IF octet_length(raw) <> 8 * least(128, manifest.k - a * 128) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid cost-proof leaf length';
    END IF;
    RETURN phydb_evidence._get(model_id, trusted_root, 'V') ||
           phydb_evidence._pack(ARRAY[flat_index, octet_length(raw)]::bigint[]) || raw ||
           phydb_evidence._pack(ARRAY[octet_length(path) / 33]::bigint[]) || path;
END;
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA phydb_evidence FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA phydb_evidence FROM PUBLIC;

DO $privileges$
DECLARE
    grantee name;
BEGIN
    -- Strip any grants inherited from the installer's default privileges.
    FOR grantee IN
        SELECT DISTINCT r.rolname FROM pg_catalog.pg_roles AS r JOIN (
            SELECT acl.grantee FROM pg_catalog.pg_class AS relation
            CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS acl
            WHERE relation.relnamespace = 'phydb_evidence'::pg_catalog.regnamespace
              AND acl.grantee <> relation.relowner
            UNION
            SELECT acl.grantee FROM pg_catalog.pg_proc AS proc
            CROSS JOIN LATERAL pg_catalog.aclexplode(proc.proacl) AS acl
            WHERE proc.pronamespace = 'phydb_evidence'::pg_catalog.regnamespace
              AND acl.grantee <> proc.proowner
        ) AS grants ON grants.grantee = r.oid
    LOOP
        EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA phydb_evidence FROM %I', grantee);
        EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA phydb_evidence FROM %I', grantee);
    END LOOP;
END;
$privileges$;
