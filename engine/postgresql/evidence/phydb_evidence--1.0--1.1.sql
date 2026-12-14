\echo Use "ALTER EXTENSION phydb_evidence UPDATE TO '1.1'" to load this file. \quit

SET LOCAL search_path = pg_catalog, pg_temp;

CREATE TABLE phydb_evidence._floor (
    id uuid PRIMARY KEY REFERENCES phydb_evidence._models (id),
    version bigint NOT NULL,
    root bytea NOT NULL CHECK (octet_length(root) = 32),
    requested_window integer NOT NULL CHECK (requested_window BETWEEN 1 AND 1000000),
    earliest bigint NOT NULL CHECK (earliest >= 0),
    signer bytea NOT NULL CHECK (octet_length(signer) = 32),
    signature bytea NOT NULL CHECK (octet_length(signature) = 64),
    CHECK (earliest <= version AND version - earliest < requested_window),
    FOREIGN KEY (id, version, root) REFERENCES phydb_evidence._versions (id, version, root),
    FOREIGN KEY (id, earliest) REFERENCES phydb_evidence._versions (id, version)
);

CREATE FUNCTION phydb_evidence._ed25519_verify(bytea, bytea, bytea) RETURNS boolean
AS 'MODULE_PATHNAME', 'phydb_ed25519_verify83' LANGUAGE C IMMUTABLE STRICT;

CREATE FUNCTION phydb_evidence._checkpoint_message(version bigint, root bytea, requested_window integer)
RETURNS bytea LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT convert_to('PHYDB83-CKPT', 'UTF8') || phydb_evidence._pack(ARRAY[version]) ||
           root || phydb_evidence._pack(ARRAY[requested_window::bigint])
$$;

CREATE FUNCTION phydb_evidence.audit(model_id uuid, trusted_head bytea, trusted_earliest bigint, trusted_signer bytea)
RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    current_head phydb_evidence._heads;
    checkpoint phydb_evidence._floor;
    manifest phydb_evidence._manifest;
    cursor_hash bytea;
    cursor_version bigint;
    earliest bigint;
    latest bigint;
    version_count bigint;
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
    SELECT min(v.version), max(v.version), count(*) INTO earliest, latest, version_count
    FROM phydb_evidence._versions AS v WHERE v.id = model_id;
    IF earliest IS DISTINCT FROM trusted_earliest OR latest IS DISTINCT FROM current_head.version OR
       version_count <> current_head.version - trusted_earliest + 1 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB catalog or external earliest version mismatch';
    END IF;

    SELECT f.* INTO checkpoint FROM phydb_evidence._floor AS f WHERE f.id = model_id;
    IF FOUND THEN
        IF checkpoint.signer IS DISTINCT FROM trusted_signer THEN
            RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB checkpoint signer does not match the external key';
        END IF;
        IF checkpoint.earliest IS DISTINCT FROM earliest OR checkpoint.version > current_head.version OR
           checkpoint.version - earliest >= checkpoint.requested_window OR
           NOT phydb_evidence._ed25519_verify(phydb_evidence._checkpoint_message(
                   checkpoint.version, checkpoint.root, checkpoint.requested_window), trusted_signer, checkpoint.signature) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB checkpoint signature or retained floor is invalid';
        END IF;
    ELSIF earliest <> 0 THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB truncated history lacks a signed checkpoint';
    END IF;

    cursor_hash := trusted_head;
    cursor_version := current_head.version;
    WHILE cursor_version >= earliest LOOP
        manifest := phydb_evidence._read_manifest(model_id, cursor_hash);
        IF manifest.version <> cursor_version OR
           (cursor_version = checkpoint.version AND cursor_hash IS DISTINCT FROM checkpoint.root) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB version chain or checkpoint root disagrees';
        END IF;
        -- Recheck the mathematics of every retained version, including the signed portion.
        PERFORM phydb_evidence._inspect(model_id, manifest, NULL);
        cursor_hash := manifest.parent;
        cursor_version := cursor_version - 1;
    END LOOP;
    IF earliest = 0 AND cursor_hash <> phydb_evidence._zero() THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB genesis has a parent';
    END IF;
    RETURN version_count;
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence.audit(model_id uuid, trusted_head bytea, trusted_earliest bigint)
RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT phydb_evidence.audit(model_id, trusted_head, trusted_earliest, NULL::bytea)
$$;

CREATE FUNCTION phydb_evidence.checkpoint(model_id uuid)
RETURNS TABLE (version bigint, root bytea, requested_window integer, earliest bigint, signer bytea, signature bytea)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM phydb_evidence._require_owner(model_id);
    RETURN QUERY SELECT f.version, f.root, f.requested_window, f.earliest, f.signer, f.signature
                 FROM phydb_evidence._floor AS f WHERE f.id = model_id;
END;
$$;

CREATE FUNCTION phydb_evidence._gc_children(model_id uuid, object_hash bytea, n integer)
RETURNS SETOF bytea LANGUAGE plpgsql STABLE AS $$
DECLARE
    tag83 text;
    raw bytea;
    entry_count integer;
BEGIN
    SELECT o.tag INTO tag83 FROM phydb_evidence._objects AS o WHERE o.id = model_id AND o.hash = object_hash;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'missing object in PhyDB live closure';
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

CREATE FUNCTION phydb_evidence.prune(model_id uuid, trusted_head bytea, trusted_earliest bigint,
                                    requested_window integer, trusted_signer bytea, signature bytea)
RETURNS TABLE (earliest bigint, removed_versions bigint, removed_objects bigint)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    locked phydb_evidence._heads;
    model_hash bytea;
    model phydb_evidence._model;
    retain_from bigint;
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
    GET DIAGNOSTICS removed_objects = ROW_COUNT;

    earliest := retain_from;
    RETURN NEXT;
END;
$$;

REVOKE ALL ON phydb_evidence._floor FROM PUBLIC;
REVOKE ALL ON FUNCTION phydb_evidence._ed25519_verify(bytea,bytea,bytea),
    phydb_evidence._checkpoint_message(bigint,bytea,integer), phydb_evidence._gc_children(uuid,bytea,integer),
    phydb_evidence.audit(uuid,bytea,bigint,bytea), phydb_evidence.checkpoint(uuid),
    phydb_evidence.prune(uuid,bytea,bigint,integer,bytea,bytea) FROM PUBLIC;

DO $privileges$
DECLARE
    grantee name;
BEGIN
    FOR grantee IN
        SELECT DISTINCT r.rolname FROM pg_catalog.pg_roles AS r JOIN (
            SELECT acl.grantee FROM pg_catalog.pg_class AS relation
            CROSS JOIN LATERAL pg_catalog.aclexplode(relation.relacl) AS acl
            WHERE relation.oid = 'phydb_evidence._floor'::regclass AND acl.grantee <> relation.relowner
            UNION
            SELECT acl.grantee FROM pg_catalog.pg_proc AS proc
            CROSS JOIN LATERAL pg_catalog.aclexplode(proc.proacl) AS acl
            WHERE proc.oid IN ('phydb_evidence._ed25519_verify(bytea,bytea,bytea)'::regprocedure,
                              'phydb_evidence._checkpoint_message(bigint,bytea,integer)'::regprocedure,
                              'phydb_evidence._gc_children(uuid,bytea,integer)'::regprocedure,
                              'phydb_evidence.audit(uuid,bytea,bigint,bytea)'::regprocedure,
                              'phydb_evidence.checkpoint(uuid)'::regprocedure,
                              'phydb_evidence.prune(uuid,bytea,bigint,integer,bytea,bytea)'::regprocedure)
              AND acl.grantee <> proc.proowner
        ) AS grants ON grants.grantee = r.oid
    LOOP
        EXECUTE format('REVOKE ALL ON phydb_evidence._floor FROM %I', grantee);
        EXECUTE format('REVOKE ALL ON FUNCTION phydb_evidence._ed25519_verify(bytea,bytea,bytea),
                        phydb_evidence._checkpoint_message(bigint,bytea,integer), phydb_evidence._gc_children(uuid,bytea,integer),
                        phydb_evidence.audit(uuid,bytea,bigint,bytea), phydb_evidence.checkpoint(uuid),
                        phydb_evidence.prune(uuid,bytea,bigint,integer,bytea,bytea) FROM %I', grantee);
    END LOOP;
END;
$privileges$;
