\set ECHO none
\set ON_ERROR_STOP on
CREATE EXTENSION phydb;

DO $test$
DECLARE
    o bigint[] := ARRAY[0,3,6];
    x bigint[] := ARRAY[0,1,2,0,1,2];
    f bigint[] := ARRAY[4,0,8,4,0,8];
    e bigint[] := ARRAY[0,1,1,1];
    l bigint[] := ARRAY[0,0];
    h bigint[] := ARRAY[2,2];
    p bigint[];
BEGIN
    p := phydb_solve(o,x,f,e,l,h);
    IF NOT phydb_verify(o,x,f,e,l,h,p) OR
       phydb_result(o,x,f,e,l,h,p) IS DISTINCT FROM ARRAY[0,1,1]::bigint[] THEN
        RAISE EXCEPTION 'feasible query failed';
    END IF;

    IF phydb_verify(o,x,f,e,l,h,p || ARRAY[0]::bigint[]) OR
       phydb_verify(o,x,f,e,l,h,p[1:3]) OR
       phydb_verify(o,x,f,e,l,h,ARRAY[2,0,1,1]) OR
       phydb_verify(o,x,f,e,l,h,ARRAY[]::bigint[]) OR
       phydb_verify(o,x,ARRAY[5,1,9,5,1,9],e,l,h,p) THEN
        RAISE EXCEPTION 'verifier accepted an invalid certificate';
    END IF;

    l := ARRAY[0,2];
    h := l;
    p := phydb_solve(o,x,f,e,l,h);
    IF p IS DISTINCT FROM ARRAY[0,-1]::bigint[] OR
       NOT phydb_verify(o,x,f,e,l,h,p) OR
       phydb_result(o,x,f,e,l,h,p) IS DISTINCT FROM ARRAY[-1]::bigint[] OR
       phydb_verify(o,x,f,e,ARRAY[0,0],ARRAY[2,2],p) THEN
        RAISE EXCEPTION 'infeasibility certificate failed';
    END IF;
END;
$test$;

CREATE FUNCTION pg_temp.expect_phydb_error(command text, expected text, message text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql AS $test$
BEGIN
    BEGIN
        EXECUTE command;
    EXCEPTION WHEN OTHERS THEN
        IF SQLSTATE <> expected OR (message IS NOT NULL AND SQLERRM <> message) THEN
            RAISE;
        END IF;
        RETURN;
    END;
    RAISE EXCEPTION 'expected SQLSTATE % from %', expected, command;
END;
$test$;

DO $test$
BEGIN
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,2],ARRAY[0,1],ARRAY[1],ARRAY[]::bigint[],ARRAY[0],ARRAY[1])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,1,2],ARRAY[0,1],ARRAY[0,1],ARRAY[0,1,2],ARRAY[0,0],ARRAY[0,0])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,2],ARRAY[[0,1]],ARRAY[0,1],ARRAY[]::bigint[],ARRAY[0],ARRAY[1])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        $q$SELECT phydb_solve(ARRAY[0,2],'[0:1]={0,1}',ARRAY[0,1],ARRAY[]::bigint[],ARRAY[0],ARRAY[1])$q$, '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,2],ARRAY[0,NULL],ARRAY[0,1],ARRAY[]::bigint[],ARRAY[0],ARRAY[1])', '22004');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_verify(ARRAY[0,1],ARRAY[0],ARRAY[0],ARRAY[]::bigint[],ARRAY[0],ARRAY[0],NULL)', '22004');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_result(ARRAY[0,1],ARRAY[0],ARRAY[0],ARRAY[]::bigint[],ARRAY[0],ARRAY[0],ARRAY[0,-1])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,1,2],ARRAY[0,1],ARRAY[0,1],ARRAY[0,1,1,-1],ARRAY[0,0],ARRAY[0,0])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,1,2,3],ARRAY[0,1,2],ARRAY[0,1,2],ARRAY[0,1,1,1,0,1,1,1],ARRAY[0,0,0],ARRAY[0,0,0])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_verify(ARRAY[0,2],ARRAY[0,9223372036854775807],ARRAY[0,1],ARRAY[]::bigint[],ARRAY[0],ARRAY[1],ARRAY[0,-1])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,2],ARRAY[0,1],ARRAY[0,-1],ARRAY[]::bigint[],ARRAY[0],ARRAY[1])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_solve(ARRAY[0,2],ARRAY[0,1],ARRAY[0,1],ARRAY[]::bigint[],ARRAY[0],ARRAY[2])', '22023');
    PERFORM pg_temp.expect_phydb_error(
        'SELECT phydb_verify(ARRAY[0,1],ARRAY[0],ARRAY[0],ARRAY[]::bigint[],ARRAY[0],ARRAY[0],array_fill(0::bigint, ARRAY[4194305]))', '54000');

    -- Equal labels make this dense model feasible. Its graph exceeds the native arc cap.
    PERFORM pg_temp.expect_phydb_error($q$
        SELECT phydb_solve(
            ARRAY(SELECT 900 * i FROM generate_series(0,50) AS i),
            ARRAY(SELECT j FROM generate_series(0,49) AS i, generate_series(0,899) AS j ORDER BY i,j),
            array_fill(0::bigint, ARRAY[45000]),
            ARRAY(SELECT edge.v FROM generate_series(0,49) AS i, generate_series(i+1,49) AS j
                  CROSS JOIN LATERAL unnest(ARRAY[i,j,0,1]) WITH ORDINALITY AS edge(v,pos)
                  ORDER BY i,j,edge.pos),
            array_fill(0::bigint, ARRAY[50]), array_fill(899::bigint, ARRAY[50]))
    $q$, '54000', 'PhyDB native solver could not complete exact execution within its resource limits');
END;
$test$;

-- Store the arrays so the adapter also reads compressed or out-of-line inputs.
CREATE TEMP TABLE toast_case (labels bigint[], costs bigint[]);
ALTER TABLE toast_case ALTER COLUMN labels SET STORAGE EXTERNAL;
INSERT INTO toast_case
SELECT array_agg(i ORDER BY i), array_agg((i - 3800)::bigint * (i - 3800) ORDER BY i)
FROM generate_series(0,3999) AS i;

DO $test$
BEGIN
    IF (SELECT phydb_result(ARRAY[0,4000], labels, costs, ARRAY[]::bigint[], ARRAY[0], ARRAY[3999],
                            phydb_solve(ARRAY[0,4000], labels, costs, ARRAY[]::bigint[], ARRAY[0], ARRAY[3999]))
        FROM toast_case) IS DISTINCT FROM ARRAY[0,3800]::bigint[] THEN
        RAISE EXCEPTION 'TOAST array round trip failed';
    END IF;
END;
$test$;

\echo PhyDB SQL validation, certificate, resource and TOAST checks passed
