\echo Use ALTER EXTENSION phydb_evidence UPDATE TO '1.12' to load this file. \quit
SET LOCAL search_path=pg_catalog,pg_temp;

-- Canonical packets and their checked headers remain deterministic.
CREATE OR REPLACE FUNCTION phydb_evidence._solve_with_header(
    bigint[],bigint[],bigint[],bigint[],bigint[],bigint[],
    OUT packet bigint[], OUT header bigint[])
RETURNS record AS '$libdir/phydb','phydb_solve_with_header_memo'
LANGUAGE C IMMUTABLE PARALLEL UNSAFE;
