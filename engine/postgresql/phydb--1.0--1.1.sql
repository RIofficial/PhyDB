\echo Use "ALTER EXTENSION phydb UPDATE TO '1.1'" to load this file. \quit

CREATE FUNCTION phydb_batch_support(internal) RETURNS internal
AS 'MODULE_PATHNAME', 'phydb_batch_support' LANGUAGE C IMMUTABLE STRICT PARALLEL SAFE;

CREATE FUNCTION phydb_solve_batch(
    offsets bigint[], labels bigint[], costs bigint[], edges bigint[],
    base_lower bigint[], base_upper bigint[],
    restricted_lower bigint[] DEFAULT '{}'::bigint[],
    restricted_upper bigint[] DEFAULT '{}'::bigint[],
    strategy text DEFAULT 'deterministic'
)
RETURNS TABLE (query_index integer, feasible boolean, objective bigint, ranks bigint[], packet bigint[])
AS 'MODULE_PATHNAME', 'phydb_solve_batch'
LANGUAGE C IMMUTABLE PARALLEL UNSAFE COST 1000 ROWS 9 SUPPORT phydb_batch_support;
