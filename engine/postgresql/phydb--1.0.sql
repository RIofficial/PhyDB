\echo Use "CREATE EXTENSION phydb" to load this file. \quit

CREATE FUNCTION phydb_solve(
    offsets bigint[], labels bigint[], costs bigint[], edges bigint[],
    lower_ranks bigint[], upper_ranks bigint[])
RETURNS bigint[]
AS 'MODULE_PATHNAME', 'phydb_solve'
LANGUAGE C IMMUTABLE PARALLEL UNSAFE;

CREATE FUNCTION phydb_verify(
    offsets bigint[], labels bigint[], costs bigint[], edges bigint[],
    lower_ranks bigint[], upper_ranks bigint[], packet bigint[])
RETURNS boolean
AS 'MODULE_PATHNAME', 'phydb_verify'
LANGUAGE C IMMUTABLE PARALLEL UNSAFE;

CREATE FUNCTION phydb_result(
    offsets bigint[], labels bigint[], costs bigint[], edges bigint[],
    lower_ranks bigint[], upper_ranks bigint[], packet bigint[])
RETURNS bigint[]
AS 'MODULE_PATHNAME', 'phydb_result'
LANGUAGE C IMMUTABLE PARALLEL UNSAFE;
