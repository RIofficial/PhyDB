\echo Use ALTER EXTENSION phydb_evidence UPDATE TO '1.15' to load this file. \quit
SET LOCAL search_path=pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION phydb_evidence.result_at(model_id uuid, trusted_root bytea, query_index integer)
RETURNS bigint[] AS '$libdir/phydb_evidence','phydb_native_result_at'
LANGUAGE C STABLE SECURITY DEFINER PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;
