\echo Use ALTER EXTENSION phydb_evidence UPDATE TO '1.14' to load this file. \quit
SET LOCAL search_path=pg_catalog,pg_temp;

CREATE OR REPLACE FUNCTION phydb_evidence._legacy_object(model_id uuid, object_hash bytea, expected_tag text)
RETURNS bytea AS '$libdir/phydb_evidence','phydb_get_cached_object'
LANGUAGE C STABLE PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;
