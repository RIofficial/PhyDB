\echo Use "ALTER EXTENSION phydb_evidence UPDATE TO '1.2'" to load this file. \quit

SET LOCAL search_path = pg_catalog, pg_temp;

CREATE FUNCTION phydb_evidence._batch_support(internal) RETURNS internal
AS '$libdir/phydb', 'phydb_batch_support' LANGUAGE C IMMUTABLE STRICT PARALLEL SAFE;

CREATE FUNCTION phydb_evidence._solve_batch(bigint[], bigint[], bigint[], bigint[], bigint[], bigint[], bigint[], bigint[], text)
RETURNS TABLE (query_index integer, feasible boolean, objective bigint, ranks bigint[], packet bigint[])
AS '$libdir/phydb', 'phydb_solve_batch' LANGUAGE C IMMUTABLE PARALLEL UNSAFE
COST 1000 ROWS 9 SUPPORT phydb_evidence._batch_support;

CREATE FUNCTION phydb_evidence.query_batch_at(
    model_id uuid, trusted_root bytea,
    restricted_lower bigint[] DEFAULT '{}'::bigint[], restricted_upper bigint[] DEFAULT '{}'::bigint[],
    strategy text DEFAULT 'deterministic'
)
RETURNS TABLE (query_index integer, feasible boolean, objective bigint, ranks bigint[], packet bigint[])
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
COST 1000 ROWS 9 SUPPORT phydb_evidence._batch_support AS $$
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
    costs := phydb_evidence._unpack(phydb_evidence._read_tree(
        model_id, manifest.cost_hash, model.k, 0, (model.k + 127) / 128));
    RETURN QUERY SELECT * FROM phydb_evidence._solve_batch(model.offsets, model.labels, costs, model.edges,
        model.lo, model.hi, restricted_lower, restricted_upper, strategy);
END;
$$;

REVOKE ALL ON FUNCTION phydb_evidence._batch_support(internal),
    phydb_evidence._solve_batch(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],text),
    phydb_evidence.query_batch_at(uuid,bytea,bigint[],bigint[],text) FROM PUBLIC;

DO $privileges$
DECLARE
    grantee name;
BEGIN
    FOR grantee IN
        SELECT DISTINCT r.rolname FROM pg_catalog.pg_proc AS proc
        CROSS JOIN LATERAL pg_catalog.aclexplode(proc.proacl) AS acl
        JOIN pg_catalog.pg_roles AS r ON r.oid = acl.grantee
        WHERE proc.oid IN ('phydb_evidence._batch_support(internal)'::regprocedure,
                          'phydb_evidence._solve_batch(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],text)'::regprocedure,
                          'phydb_evidence.query_batch_at(uuid,bytea,bigint[],bigint[],text)'::regprocedure)
          AND acl.grantee <> proc.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION phydb_evidence._batch_support(internal),
            phydb_evidence._solve_batch(bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],text),
            phydb_evidence.query_batch_at(uuid,bytea,bigint[],bigint[],text) FROM %I', grantee);
    END LOOP;
END;
$privileges$;
