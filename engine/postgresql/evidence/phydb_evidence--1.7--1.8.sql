\echo Use ALTER EXTENSION phydb_evidence UPDATE TO '1.8' to load this file. \quit

SET LOCAL search_path = pg_catalog, pg_temp;

CREATE FUNCTION phydb_evidence._legacy_read_tree(model_id uuid, tree_hash bytea, k integer, a integer, b integer)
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
    RETURN phydb_evidence._legacy_read_tree(model_id, substring(raw, 1, 32), k, a, mid)
        || phydb_evidence._legacy_read_tree(model_id, substring(raw, 33, 32), k, mid, b);
END;
$$;

ALTER TABLE phydb_evidence._objects ADD COLUMN packed_costs bytea;
ALTER TABLE phydb_evidence._objects ADD CHECK (
    packed_costs IS NULL OR tag = 'N' AND octet_length(packed_costs) BETWEEN 1 AND 480000
);

CREATE FUNCTION phydb_evidence._tree_bytes(bytea, integer, integer)
        RETURNS bytea AS '$libdir/phydb_evidence','phydb_compact_tree_bytes' LANGUAGE C IMMUTABLE STRICT;
        CREATE FUNCTION phydb_evidence._cost_frame(bytea)
        RETURNS bytea AS '$libdir/phydb_evidence','phydb_compact_cost_pack' LANGUAGE C IMMUTABLE STRICT;
        CREATE FUNCTION phydb_evidence._unframe_cost(bytea,integer)
        RETURNS bytea AS '$libdir/phydb_evidence','phydb_compact_cost_unpack' LANGUAGE C IMMUTABLE STRICT;
        REVOKE ALL ON FUNCTION phydb_evidence._cost_frame(bytea), phydb_evidence._unframe_cost(bytea,integer) FROM PUBLIC;

CREATE OR REPLACE FUNCTION phydb_evidence._read_tree(model_id uuid, tree_hash bytea, k integer, a integer, b integer)
RETURNS bytea LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    stored record;
    raw bytea;
BEGIN
    IF a=0 AND b=(k+127)/128 AND b>1 THEN
        SELECT o.tag,o.codec,o.raw_length,o.payload,o.packed_costs INTO stored
        FROM phydb_evidence._objects AS o WHERE o.id=model_id AND o.hash=tree_hash;
        IF FOUND AND stored.packed_costs IS NOT NULL THEN
            raw := CASE WHEN octet_length(stored.packed_costs)=8*k THEN stored.packed_costs
                        ELSE phydb_evidence._unframe_cost(stored.packed_costs,k) END;
            IF stored.tag IS DISTINCT FROM 'N' OR stored.codec IS DISTINCT FROM 0 OR
               stored.raw_length IS DISTINCT FROM 64 OR octet_length(raw) IS DISTINCT FROM 8*k OR
               phydb_evidence._hash('N',stored.payload) IS DISTINCT FROM tree_hash OR
               phydb_evidence._tree_bytes(raw,0,b) IS DISTINCT FROM stored.payload THEN
                RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'packed costs do not authenticate to the requested root';
            END IF;
            RETURN raw;
        END IF;
    END IF;
    RETURN phydb_evidence._legacy_read_tree(model_id,tree_hash,k,a,b);
END
$$;

CREATE OR REPLACE FUNCTION phydb_evidence._costs(model_id uuid, cost_root bytea, k integer)
RETURNS bigint[] LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT phydb_evidence._unpack(phydb_evidence._read_tree(model_id,cost_root,k,0,(k+127)/128))
$$;

CREATE FUNCTION phydb_evidence._store_costs(model_id uuid, costs bigint[], compressed boolean)
RETURNS bytea LANGUAGE plpgsql VOLATILE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    n integer := cardinality(costs);
    leaves integer := (n+127)/128;
    raw bytea := phydb_evidence._pack(costs);
    node bytea;
    root bytea;
BEGIN
    IF leaves=1 THEN
        RETURN phydb_evidence._put(model_id,'L',raw,compressed);
    END IF;
    node := phydb_evidence._tree_bytes(raw,0,leaves);
    root := phydb_evidence._hash('N',node);
    IF EXISTS (SELECT 1 FROM phydb_evidence._objects AS o WHERE o.id=model_id AND o.hash=root) THEN
        IF phydb_evidence._read_tree(model_id,root,n,0,leaves) IS DISTINCT FROM raw THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'colliding packed cost root';
        END IF;
    ELSE
        INSERT INTO phydb_evidence._objects (id,hash,tag,codec,raw_length,payload,packed_costs)
        VALUES (model_id,root,'N',0,64,node,
                CASE WHEN compressed THEN phydb_evidence._cost_frame(raw) ELSE raw END);
    END IF;
    RETURN root;
END
$$;

REVOKE ALL ON FUNCTION phydb_evidence._tree_bytes(bytea,integer,integer),
    phydb_evidence._store_costs(uuid,bigint[],boolean),
    phydb_evidence._legacy_read_tree(uuid,bytea,integer,integer,integer) FROM PUBLIC;

ALTER TABLE phydb_evidence._versions
    ADD COLUMN parent83 bytea,
    ADD COLUMN labels83 integer,
    ADD CHECK (parent83 IS NULL AND labels83 IS NULL OR
               parent83 IS NOT NULL AND labels83 IS NOT NULL AND
               octet_length(parent83)=32 AND labels83 BETWEEN 1 AND 60000);

-- Referenced by HEAD and the signed floor through the existing version keys.
-- New manifests are backed by this same row, and legacy V objects remain readable.
ALTER TABLE phydb_evidence._versions DROP CONSTRAINT _versions_id_root_fkey;

CREATE FUNCTION phydb_evidence._manifest_bytes(
    version83 bigint, labels83 integer, parent83 bytea, model83 bytea, cost83 bytea, bundle83 bytea
) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT SET search_path=pg_catalog,pg_temp AS $$
    SELECT phydb_evidence._pack(ARRAY[version83, labels83::bigint]) || parent83 || model83 || cost83 || bundle83
$$;

CREATE VIEW phydb_evidence._manifest_rows AS
SELECT v.id, v.version, v.root, v.model_hash, v.cost_hash, v.bundle_hash,
       CASE WHEN v.parent83 IS NOT NULL THEN 'V' ELSE o.tag END AS tag,
       CASE WHEN v.parent83 IS NOT NULL THEN 0::smallint ELSE o.codec END AS codec,
       CASE WHEN v.parent83 IS NOT NULL THEN 144 ELSE o.raw_length END AS raw_length,
       CASE WHEN v.parent83 IS NOT NULL THEN phydb_evidence._manifest_bytes(
           v.version, v.labels83, v.parent83, v.model_hash, v.cost_hash, v.bundle_hash)
           ELSE o.payload END AS payload
FROM phydb_evidence._versions AS v
LEFT JOIN phydb_evidence._objects AS o
    ON v.parent83 IS NULL AND o.id=v.id AND o.hash=v.root;

CREATE FUNCTION phydb_evidence._legacy_object(model_id uuid, object_hash bytea, expected_tag text)
RETURNS bytea AS '$libdir/phydb_evidence','phydb_r16_get'
LANGUAGE C STABLE PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION phydb_evidence._get(model_id uuid, object_hash bytea, expected_tag text)
RETURNS bytea LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    raw bytea;
BEGIN
    IF expected_tag='V' THEN
        SELECT v.payload INTO raw FROM phydb_evidence._manifest_rows AS v
        WHERE v.id=model_id AND v.root=object_hash AND v.tag='V' AND v.codec=0
          AND v.raw_length=144 AND octet_length(v.payload)=144;
        IF NOT FOUND OR phydb_evidence._hash('V',raw) IS DISTINCT FROM object_hash THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'missing or inconsistent packed format-83 manifest';
        END IF;
        RETURN raw;
    END IF;
    RETURN phydb_evidence._legacy_object(model_id,object_hash,expected_tag);
END
$$;

REVOKE ALL ON FUNCTION phydb_evidence._manifest_bytes(bigint,integer,bytea,bytea,bytea,bytea),
    phydb_evidence._legacy_object(uuid,bytea,text) FROM PUBLIC;
REVOKE ALL ON phydb_evidence._manifest_rows FROM PUBLIC;

CREATE FUNCTION phydb_evidence._cached_result(uuid,bytea,bytea,bytea,integer,integer)
RETURNS bigint[] AS '$libdir/phydb_evidence','phydb_compact_cached_result'
LANGUAGE C STABLE STRICT PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;

CREATE FUNCTION phydb_evidence._remember_result(uuid,bytea,bytea,bytea,integer,integer,bytea[],bigint[])
RETURNS void AS '$libdir/phydb_evidence','phydb_compact_remember_result'
LANGUAGE C STABLE STRICT PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;

CREATE FUNCTION phydb_evidence._cache_dependencies(
    model_id uuid, manifest phydb_evidence._manifest, model phydb_evidence._model
) RETURNS bytea[] LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    bundle bytea := phydb_evidence._get(model_id,manifest.bundle_hash,'Q');
    count83 integer := phydb_evidence._bundle_count(bundle,model.n);
    anchor_hash bytea := substring(bundle,1,32);
    anchor bytea;
    cost_hashes bytea[] := ARRAY[manifest.cost_hash];
    hashes bytea[] := ARRAY[manifest.model_hash,manifest.bundle_hash];
    proofs bytea[];
BEGIN
    IF anchor_hash<>phydb_evidence._zero() THEN
        anchor := phydb_evidence._get(model_id,anchor_hash,'A');
        cost_hashes := array_append(cost_hashes,substring(anchor,33,32));
        hashes := hashes || ARRAY[anchor_hash,substring(anchor,65,32)];
    END IF;
    IF model.k>128 AND EXISTS (
        SELECT 1 FROM unnest(cost_hashes) AS wanted(hash)
        WHERE NOT EXISTS (
            SELECT 1 FROM phydb_evidence._objects AS o
            WHERE o.id=model_id AND o.hash=wanted.hash AND o.tag='N' AND o.packed_costs IS NOT NULL
        )
    ) THEN
        -- Legacy trees can span many independent rows. Keep their regular verification path.
        RETURN NULL;
    END IF;
    SELECT array_agg(substring(bundle,41+i*(16*model.n+32)+16*model.n,32))
    INTO proofs FROM generate_series(0,count83-1) AS entries(i);
    RETURN (SELECT array_agg(DISTINCT hash) FROM unnest(hashes || cost_hashes || proofs) AS all_objects(hash));
END
$$;

REVOKE ALL ON FUNCTION phydb_evidence._cached_result(uuid,bytea,bytea,bytea,integer,integer),
    phydb_evidence._remember_result(uuid,bytea,bytea,bytea,integer,integer,bytea[],bigint[]),
    phydb_evidence._cache_dependencies(uuid,phydb_evidence._manifest,phydb_evidence._model) FROM PUBLIC;

CREATE OR REPLACE FUNCTION phydb_evidence.result_at(model_id uuid, trusted_root bytea, query_index integer)
RETURNS bigint[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    model phydb_evidence._model;
    entry record;
    numbers bigint[];
    answer bigint[];
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    IF query_index IS NULL THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'missing query index'; END IF;
    SELECT v.version, v.root, v.model_hash, v.cost_hash, v.bundle_hash, v.tag, v.codec, v.raw_length, v.payload INTO entry FROM phydb_evidence._manifest_rows AS v WHERE v.id = model_id AND v.root = trusted_root;
    IF NOT FOUND OR entry.tag IS DISTINCT FROM 'V' OR entry.codec IS DISTINCT FROM 0 OR
       entry.raw_length IS DISTINCT FROM 144 OR octet_length(entry.payload) IS DISTINCT FROM 144 OR
       phydb_evidence._hash('V', entry.payload) IS DISTINCT FROM trusted_root OR
       substring(entry.payload, 49, 96) IS DISTINCT FROM (entry.model_hash || entry.cost_hash || entry.bundle_hash) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'missing or inconsistent format-83 manifest';
    END IF;
    numbers := phydb_evidence._unpack(substring(entry.payload,1,16));
    IF numbers[1] IS DISTINCT FROM entry.version OR numbers[2] NOT BETWEEN 1 AND 60000 THEN
        RAISE EXCEPTION USING ERRCODE='XX001', MESSAGE='invalid format-83 manifest version or label count';
    END IF;
    manifest := ROW(entry.version,numbers[2]::integer,substring(entry.payload,17,32),
                    entry.model_hash,entry.cost_hash,entry.bundle_hash);
    answer := phydb_evidence._cached_result(model_id,manifest.model_hash,manifest.cost_hash,
        manifest.bundle_hash,manifest.k,query_index);
    IF answer IS NOT NULL THEN RETURN answer; END IF;
    model := phydb_evidence._read_model(model_id,manifest.model_hash);
    answer := phydb_evidence._inspect_checked(model_id,manifest,model,query_index,true);
    PERFORM phydb_evidence._remember_result(model_id,manifest.model_hash,manifest.cost_hash,
        manifest.bundle_hash,manifest.k,query_index,
        phydb_evidence._cache_dependencies(model_id,manifest,model),answer);
    RETURN answer;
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
        SELECT v.version, v.root, v.model_hash, v.cost_hash, v.bundle_hash, v.tag, v.codec, v.raw_length, v.payload FROM phydb_evidence._manifest_rows AS v WHERE v.id = model_id ORDER BY v.version DESC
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

ALTER TABLE phydb_evidence._heads DROP CONSTRAINT _heads_id_version_root_fkey;
ALTER TABLE phydb_evidence._floor DROP CONSTRAINT _floor_id_version_root_fkey;
ALTER TABLE phydb_evidence._versions DROP CONSTRAINT _versions_id_version_root_key;
ALTER TABLE phydb_evidence._heads ADD FOREIGN KEY (id,root) REFERENCES phydb_evidence._versions (id,root);
ALTER TABLE phydb_evidence._floor ADD FOREIGN KEY (id,root) REFERENCES phydb_evidence._versions (id,root);

CREATE FUNCTION phydb_evidence._check_version_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF NEW.root IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM phydb_evidence._versions AS v
        WHERE v.id=NEW.id AND v.root=NEW.root AND v.version=NEW.version
    ) THEN
        RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'version and root do not bind the same PhyDB catalog row';
    END IF;
    RETURN NEW;
END
$$;

CREATE FUNCTION phydb_evidence._immutable_version_key() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
    IF (NEW.id, NEW.root, NEW.version) IS DISTINCT FROM (OLD.id, OLD.root, OLD.version) THEN
        RAISE EXCEPTION USING ERRCODE = '23503', MESSAGE = 'PhyDB catalog identity is immutable';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER heads_version_binding BEFORE INSERT OR UPDATE OF id,version,root
ON phydb_evidence._heads FOR EACH ROW EXECUTE FUNCTION phydb_evidence._check_version_binding();
CREATE TRIGGER floor_version_binding BEFORE INSERT OR UPDATE OF id,version,root
ON phydb_evidence._floor FOR EACH ROW EXECUTE FUNCTION phydb_evidence._check_version_binding();
CREATE TRIGGER versions_identity BEFORE UPDATE OF id,root,version
ON phydb_evidence._versions FOR EACH ROW EXECUTE FUNCTION phydb_evidence._immutable_version_key();
REVOKE ALL ON FUNCTION phydb_evidence._check_version_binding(), phydb_evidence._immutable_version_key() FROM PUBLIC;

ALTER TABLE phydb_evidence._versions ALTER COLUMN model_hash DROP NOT NULL;
ALTER TABLE phydb_evidence._versions ADD CHECK (model_hash IS NOT NULL OR parent83 IS NOT NULL);

CREATE OR REPLACE VIEW phydb_evidence._manifest_rows AS
SELECT v.id, v.version, v.root, coalesce(v.model_hash, m.model_hash) AS model_hash,
       v.cost_hash, v.bundle_hash,
       CASE WHEN v.parent83 IS NOT NULL THEN 'V' ELSE o.tag END AS tag,
       CASE WHEN v.parent83 IS NOT NULL THEN 0::smallint ELSE o.codec END AS codec,
       CASE WHEN v.parent83 IS NOT NULL THEN 144 ELSE o.raw_length END AS raw_length,
       CASE WHEN v.parent83 IS NOT NULL THEN phydb_evidence._manifest_bytes(
           v.version, v.labels83, v.parent83, coalesce(v.model_hash,m.model_hash), v.cost_hash, v.bundle_hash)
           ELSE o.payload END AS payload
FROM phydb_evidence._versions AS v
LEFT JOIN phydb_evidence._models AS m ON v.model_hash IS NULL AND m.id=v.id
LEFT JOIN phydb_evidence._objects AS o ON v.parent83 IS NULL AND o.id=v.id AND o.hash=v.root;

CREATE OR REPLACE FUNCTION phydb_evidence._read_manifest(model_id uuid, trusted_root bytea)
RETURNS phydb_evidence._manifest LANGUAGE plpgsql STABLE SET search_path=pg_catalog,pg_temp AS $$
DECLARE
    entry record;
    numbers bigint[];
BEGIN
    SELECT v.version,v.model_hash,v.cost_hash,v.bundle_hash,v.tag,v.codec,v.raw_length,v.payload
    INTO entry FROM phydb_evidence._manifest_rows AS v WHERE v.id=model_id AND v.root=trusted_root;
    IF NOT FOUND OR entry.tag IS DISTINCT FROM 'V' OR entry.codec IS DISTINCT FROM 0 OR
       entry.raw_length IS DISTINCT FROM 144 OR octet_length(entry.payload) IS DISTINCT FROM 144 OR
       phydb_evidence._hash('V',entry.payload) IS DISTINCT FROM trusted_root OR
       substring(entry.payload,49,96) IS DISTINCT FROM
           (entry.model_hash || entry.cost_hash || entry.bundle_hash) THEN
        RAISE EXCEPTION USING ERRCODE='XX001', MESSAGE='invalid or inconsistent format-83 manifest';
    END IF;
    numbers := phydb_evidence._unpack(substring(entry.payload,1,16));
    IF numbers[1] IS DISTINCT FROM entry.version OR numbers[2] NOT BETWEEN 1 AND 60000 THEN
        RAISE EXCEPTION USING ERRCODE='XX001', MESSAGE='invalid format-83 manifest version or label count';
    END IF;
    RETURN ROW(entry.version,numbers[2]::integer,substring(entry.payload,17,32),
               entry.model_hash,entry.cost_hash,entry.bundle_hash);
END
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
    IF anchor.cost_hash IS NOT NULL AND anchor.cost_hash = previous.cost_hash AND costs = anchor.costs THEN
        cost_hash := previous.cost_hash;
    ELSE
        cost_hash := phydb_evidence._store_costs(model_id,costs,compressed);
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
    new_root := phydb_evidence._hash('V',phydb_evidence._manifest_bytes(
        version83,model.k,expected_head,model_hash,cost_hash,bundle_hash));
    INSERT INTO phydb_evidence._versions (id,version,root,model_hash,cost_hash,bundle_hash,parent83,labels83)
    VALUES (model_id,version83,new_root,NULL,cost_hash,bundle_hash,expected_head,model.k);
    UPDATE phydb_evidence._heads AS heads SET version = version83, root = new_root WHERE heads.id = model_id;
    RETURN new_root;
END;
$$;

CREATE FUNCTION phydb_evidence._snapshot_objects(model_id uuid)
RETURNS TABLE(hash bytea, tag text, codec smallint, raw_length integer, payload bytea)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
    WITH RECURSIVE model_size AS (
        SELECT (phydb_evidence._unpack(substring(
            phydb_evidence._get(model_id,m.model_hash,'M'),9,8)))[1]::integer AS k
        FROM phydb_evidence._models AS m WHERE m.id=model_id
    ), segments(raw,a,b,root_segment) AS (
        SELECT phydb_evidence._read_tree(model_id,o.hash,m.k,0,(m.k+127)/128),
               0,(m.k+127)/128,true
        FROM phydb_evidence._objects AS o CROSS JOIN model_size AS m
        WHERE o.id=model_id AND o.packed_costs IS NOT NULL
        UNION ALL
        SELECT s.raw,c.a,c.b,false FROM segments AS s
        CROSS JOIN LATERAL (VALUES (s.a,(s.a+s.b)/2),((s.a+s.b)/2,s.b)) AS c(a,b)
        WHERE s.b-s.a>1
    ), virtual_costs AS (
        SELECT CASE WHEN b-a=1 THEN 'L' ELSE 'N' END AS tag,
               phydb_evidence._tree_bytes(raw,a,b) AS payload
        FROM segments WHERE NOT root_segment
    ), objects AS (
        SELECT o.hash,o.tag,o.codec,o.raw_length,o.payload,0 AS priority
        FROM phydb_evidence._objects AS o WHERE o.id=model_id
        UNION ALL
        SELECT v.root,v.tag,v.codec,v.raw_length,v.payload,1
        FROM phydb_evidence._manifest_rows AS v
        JOIN phydb_evidence._versions AS p ON p.id=v.id AND p.version=v.version
        WHERE v.id=model_id AND p.parent83 IS NOT NULL
        UNION ALL
        SELECT phydb_evidence._hash(c.tag,c.payload),c.tag,0::smallint,octet_length(c.payload),c.payload,2
        FROM virtual_costs AS c
    )
    SELECT DISTINCT ON (o.hash) o.hash,o.tag,o.codec,o.raw_length,o.payload
    FROM objects AS o ORDER BY o.hash,o.priority
$$;

REVOKE ALL ON FUNCTION phydb_evidence._snapshot_objects(uuid) FROM PUBLIC;

CREATE OR REPLACE FUNCTION phydb_evidence.cost_proof(model_id uuid, trusted_root bytea, trusted_model bytea, flat_index integer)
RETURNS bytea LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    a integer := 0;
    b integer;
    mid integer;
    leaf_index integer;
    raw bytea;
    cost_raw bytea;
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
    cost_raw := phydb_evidence._read_tree(model_id,manifest.cost_hash,manifest.k,0,b);
    leaf_index := flat_index / 128;
    WHILE b - a > 1 LOOP
        mid := (a + b) / 2;
        raw := phydb_evidence._tree_bytes(cost_raw,a,b);
        IF leaf_index < mid THEN
            path := path || '\x00'::bytea || substring(raw, 33, 32);
            b := mid;
        ELSE
            path := path || '\x01'::bytea || substring(raw, 1, 32);
            a := mid;
        END IF;
    END LOOP;
    raw := phydb_evidence._tree_bytes(cost_raw,a,b);
    IF octet_length(raw) <> 8 * least(128, manifest.k - a * 128) THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'invalid cost-proof leaf length';
    END IF;
    RETURN phydb_evidence._get(model_id, trusted_root, 'V') ||
           phydb_evidence._pack(ARRAY[flat_index, octet_length(raw)]::bigint[]) || raw ||
           phydb_evidence._pack(ARRAY[octet_length(path) / 33]::bigint[]) || path;
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence._gc_children(model_id uuid, object_hash bytea, n integer)
RETURNS SETOF bytea LANGUAGE plpgsql STABLE AS $$
DECLARE
    tag83 text;
    packed_costs bytea;
    packed_k integer;
    raw bytea;
    entry_count integer;
BEGIN
    IF EXISTS (SELECT 1 FROM phydb_evidence._versions AS v
               WHERE v.id=model_id AND v.root=object_hash AND v.parent83 IS NOT NULL) THEN
        tag83 := 'V';
    ELSE
        SELECT o.tag,o.packed_costs INTO tag83,packed_costs
        FROM phydb_evidence._objects AS o WHERE o.id=model_id AND o.hash=object_hash;
    END IF;
    IF tag83 IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'missing object in PhyDB live closure';
    END IF;
    IF tag83='N' AND packed_costs IS NOT NULL THEN
        SELECT (phydb_evidence._unpack(substring(
            phydb_evidence._get(model_id,m.model_hash,'M'),9,8)))[1]::integer
        INTO STRICT packed_k FROM phydb_evidence._models AS m WHERE m.id=model_id;
        PERFORM phydb_evidence._read_tree(model_id,object_hash,packed_k,0,(packed_k+127)/128);
        RETURN;
    END IF;
    raw := phydb_evidence._get(model_id, object_hash, tag83);
    CASE tag83
    WHEN 'V' THEN
        -- The parent is a historical commitment rather than a live edge.
        RETURN NEXT substring(raw, 49, 32);
        RETURN NEXT substring(raw, 81, 32);
        RETURN NEXT substring(raw, 113, 32);
    WHEN 'A' THEN
        RETURN NEXT substring(raw, 1, 32);
        RETURN NEXT substring(raw, 33, 32);
        RETURN NEXT substring(raw, 65, 32);
    WHEN 'N' THEN
        RETURN NEXT substring(raw, 1, 32);
        RETURN NEXT substring(raw, 33, 32);
    WHEN 'Q' THEN
        IF substring(raw, 1, 32) <> phydb_evidence._zero() THEN
            RETURN NEXT substring(raw, 1, 32);
        END IF;
        entry_count := phydb_evidence._bundle_count(raw, n);
        FOR i IN 0..entry_count - 1 LOOP
            RETURN NEXT substring(raw, 41 + i * (16 * n + 32) + 16 * n, 32);
        END LOOP;
    ELSE
        RETURN;
    END CASE;
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence.prune(model_id uuid, trusted_head bytea, trusted_earliest bigint,
                                    requested_window integer, trusted_signer bytea, signature bytea)
RETURNS TABLE (earliest bigint, removed_versions bigint, removed_objects bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    locked phydb_evidence._heads;
    model_hash bytea;
    model phydb_evidence._model;
    retain_from bigint;
    prior_objects bigint;
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    IF requested_window IS NULL OR requested_window NOT BETWEEN 1 AND 1000000 OR
       octet_length(trusted_head) IS DISTINCT FROM 32 OR trusted_earliest IS NULL OR trusted_earliest < 0 OR
       octet_length(trusted_signer) IS DISTINCT FROM 32 OR octet_length(signature) IS DISTINCT FROM 64 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB pruning checkpoint arguments';
    END IF;
    SELECT h.* INTO STRICT locked FROM phydb_evidence._heads AS h WHERE h.id = model_id FOR UPDATE;
    IF locked.root IS DISTINCT FROM trusted_head OR locked.version IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'PhyDB pruning head is stale';
    END IF;
    IF NOT phydb_evidence._ed25519_verify(
        phydb_evidence._checkpoint_message(locked.version, trusted_head, requested_window), trusted_signer, signature) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB pruning checkpoint signature';
    END IF;

    PERFORM phydb_evidence.audit(model_id, trusted_head, trusted_earliest, trusted_signer);
    retain_from := greatest(trusted_earliest, locked.version - requested_window + 1);
    SELECT m.model_hash INTO STRICT model_hash FROM phydb_evidence._models AS m WHERE m.id = model_id;
    model := phydb_evidence._read_model(model_id, model_hash);

    INSERT INTO phydb_evidence._floor AS floor
    VALUES (model_id, locked.version, trusted_head, requested_window, retain_from, trusted_signer, signature)
    ON CONFLICT (id) DO UPDATE SET version = excluded.version, root = excluded.root,
        requested_window = excluded.requested_window, earliest = excluded.earliest, signature = excluded.signature;

    SELECT count(*) INTO prior_objects FROM phydb_evidence._snapshot_objects(model_id);
    DELETE FROM phydb_evidence._versions AS v WHERE v.id = model_id AND v.version < retain_from;
    GET DIAGNOSTICS removed_versions = ROW_COUNT;

    WITH RECURSIVE live(object_hash) AS (
        SELECT v.root FROM phydb_evidence._versions AS v WHERE v.id = model_id
        UNION
        SELECT children.hash FROM live
        CROSS JOIN LATERAL phydb_evidence._gc_children(model_id, live.object_hash, model.n) AS children(hash)
    )
    DELETE FROM phydb_evidence._objects AS o WHERE o.id = model_id
      AND NOT EXISTS (SELECT 1 FROM live WHERE live.object_hash = o.hash);
    SELECT prior_objects-count(*) INTO removed_objects FROM phydb_evidence._snapshot_objects(model_id);

    earliest := retain_from;
    RETURN NEXT;
END;
$$;


DO $privileges$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT p.oid::regprocedure AS routine, acl.grantee
        FROM pg_proc AS p JOIN pg_namespace AS ns ON ns.oid=p.pronamespace
        CROSS JOIN LATERAL aclexplode(p.proacl) AS acl
        WHERE ns.nspname='phydb_evidence'
          AND p.proname IN ('_tree_bytes','_cost_frame','_unframe_cost','_legacy_read_tree','_store_costs',
              '_manifest_bytes','_legacy_object','_check_version_binding','_immutable_version_key','_snapshot_objects',
              '_cached_result','_remember_result','_cache_dependencies')
          AND acl.grantee<>p.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s',entry.routine,
            CASE WHEN entry.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
    END LOOP;
    FOR entry IN
        SELECT r.oid::regclass AS relation, acl.grantee
        FROM pg_class AS r JOIN pg_namespace AS ns ON ns.oid=r.relnamespace
        CROSS JOIN LATERAL aclexplode(r.relacl) AS acl
        WHERE ns.nspname='phydb_evidence' AND r.relname='_manifest_rows' AND acl.grantee<>r.relowner
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE %s FROM %s',entry.relation,
            CASE WHEN entry.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
    END LOOP;
END
$privileges$;
