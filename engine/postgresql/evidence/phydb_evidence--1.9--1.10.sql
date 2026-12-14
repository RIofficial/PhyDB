\echo Use ALTER EXTENSION phydb_evidence UPDATE TO '1.10' to load this file. \quit
SET LOCAL search_path=pg_catalog,pg_temp;

CREATE FUNCTION phydb_evidence._remember_bundle(uuid,bytea,bytea,bytea,integer,integer,bytea[],bytea[])
RETURNS void AS '$libdir/phydb_evidence','phydb_compact_remember_bundle'
LANGUAGE C STABLE STRICT PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;

DO $privileges$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT p.oid::regprocedure AS routine, acl.grantee
        FROM pg_proc AS p JOIN pg_namespace AS ns ON ns.oid=p.pronamespace
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) AS acl
        WHERE ns.nspname='phydb_evidence' AND p.proname='_remember_bundle' AND acl.grantee<>p.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s',entry.routine,
            CASE WHEN entry.grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(entry.grantee)) END);
    END LOOP;
END
$privileges$;

CREATE OR REPLACE FUNCTION phydb_evidence._inspect_and_cache(model_id uuid, manifest phydb_evidence._manifest,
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
    store_bundle boolean := count83 * ((model.n+1)*8+8)+64 <= 16384;
    checked_results bytea[] := ARRAY[]::bytea[];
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
        IF store_bundle THEN
            checked_results := array_append(checked_results, phydb_evidence._pack(header));
        END IF;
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
        IF store_bundle THEN
            PERFORM phydb_evidence._remember_bundle(model_id,manifest.model_hash,manifest.cost_hash,
                manifest.bundle_hash,manifest.k,query_index,unique_objects,checked_results);
        ELSE
            PERFORM phydb_evidence._remember_result(model_id,manifest.model_hash,manifest.cost_hash,
                manifest.bundle_hash,manifest.k,query_index,unique_objects,answer);
        END IF;
    END IF;
    RETURN answer;
END;
$$;
