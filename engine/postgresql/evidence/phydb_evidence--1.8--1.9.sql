\echo Use ALTER EXTENSION phydb_evidence UPDATE TO '1.9' to load this file. \quit
SET LOCAL search_path=pg_catalog,pg_temp;

DO $constraints$
DECLARE
    name83 name;
BEGIN
    SELECT conname INTO STRICT name83 FROM pg_constraint
    WHERE conrelid='phydb_evidence._objects'::regclass AND contype='c'
      AND pg_get_constraintdef(oid) LIKE '%codec%';
    EXECUTE format('ALTER TABLE phydb_evidence._objects DROP CONSTRAINT %I',name83);
END
$constraints$;

ALTER TABLE phydb_evidence._objects ADD CONSTRAINT _objects_codec_check CHECK (
    codec=0 AND octet_length(payload)=raw_length OR
    codec=1 AND tag IN ('L','P','Q') AND octet_length(payload) BETWEEN 1 AND raw_length-1 OR
    codec=2 AND tag='P' AND octet_length(payload) BETWEEN 5 AND raw_length-1
);

CREATE OR REPLACE FUNCTION phydb_evidence._put(model_id uuid, object_tag text, raw bytea, compressed boolean)
RETURNS bytea AS '$libdir/phydb_evidence','phydb_put_packed_proof'
LANGUAGE C VOLATILE PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;

CREATE FUNCTION phydb_evidence._decode_packed_proof(bytea,integer) RETURNS bytea
AS '$libdir/phydb_evidence','phydb_decode_packed_proof' LANGUAGE C IMMUTABLE STRICT;

CREATE OR REPLACE FUNCTION phydb_evidence._snapshot_objects(model_id uuid)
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
        SELECT o.hash,o.tag,CASE WHEN o.codec=2 THEN 0::smallint ELSE o.codec END AS codec,o.raw_length,
               CASE WHEN o.codec=2 THEN phydb_evidence._decode_packed_proof(o.payload,o.raw_length)
                    ELSE o.payload END AS payload,0 AS priority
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

CREATE FUNCTION phydb_evidence._inspect_and_cache(model_id uuid, manifest phydb_evidence._manifest,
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
    costs_used bytea[] := ARRAY[manifest.cost_hash];
    objects_used bytea[] := ARRAY[manifest.model_hash,manifest.bundle_hash];
    unique_objects bytea[];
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
        costs_used := array_append(costs_used,anchor_cost_hash);
        objects_used := objects_used || ARRAY[anchor_hash,anchor_proof_hash];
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
        objects_used := array_append(objects_used,proof_hash);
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
    -- Old cost trees can have separate leaf rows and use full verification on every read.
    IF model.k <= 128 OR NOT EXISTS (
        SELECT FROM unnest(costs_used) AS wanted(hash) WHERE NOT EXISTS (
            SELECT FROM phydb_evidence._objects AS o
            WHERE o.id=model_id AND o.hash=wanted.hash AND o.tag='N' AND o.packed_costs IS NOT NULL
        )
    ) THEN
        SELECT array_agg(DISTINCT hash) INTO unique_objects
        FROM unnest(objects_used || costs_used) AS deps(hash);
        PERFORM phydb_evidence._remember_result(model_id,manifest.model_hash,manifest.cost_hash,
            manifest.bundle_hash,manifest.k,query_index,unique_objects,answer);
    END IF;
    RETURN answer;
END;
$$;

CREATE OR REPLACE FUNCTION phydb_evidence.result_at(model_id uuid, trusted_root bytea, query_index integer)
RETURNS bigint[] LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    manifest phydb_evidence._manifest;
    model phydb_evidence._model;
    entry record;
    numbers bigint[];
    answer bigint[];
BEGIN
    IF query_index IS NULL THEN
        PERFORM phydb_evidence._require_owner(model_id);
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='missing query index';
    END IF;
    SELECT v.version, v.model_hash, v.cost_hash, v.bundle_hash, v.tag, v.codec, v.raw_length, v.payload
      INTO entry
      FROM phydb_evidence._manifest_rows AS v
      JOIN phydb_evidence._models AS m ON m.id=v.id
      WHERE v.id=model_id AND v.root=trusted_root AND m.owner_oid=session_user::regrole::oid;
    IF NOT FOUND THEN
        PERFORM phydb_evidence._require_owner(model_id);
        RAISE EXCEPTION USING ERRCODE='XX001', MESSAGE='missing or inconsistent format-83 manifest';
    END IF;
    IF entry.tag IS DISTINCT FROM 'V' OR entry.codec IS DISTINCT FROM 0 OR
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
    RETURN phydb_evidence._inspect_and_cache(model_id,manifest,model,query_index,true);
END;
$$;

DROP FUNCTION phydb_evidence._cache_dependencies(uuid,phydb_evidence._manifest,phydb_evidence._model);

DO $privileges$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT p.oid::regprocedure AS routine, acl.grantee
        FROM pg_proc AS p JOIN pg_namespace AS ns ON ns.oid=p.pronamespace
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) AS acl
        WHERE ns.nspname='phydb_evidence'
          AND p.proname IN ('_decode_packed_proof','_inspect_and_cache')
          AND acl.grantee<>p.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s',entry.routine,
            CASE WHEN entry.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
    END LOOP;
END
$privileges$;
