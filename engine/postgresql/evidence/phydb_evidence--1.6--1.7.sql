\echo Use "ALTER EXTENSION phydb_evidence UPDATE TO '1.7'" to load this file. \quit
SET LOCAL search_path = pg_catalog, pg_temp;

-- Keep the canonical objects, external pins and existing function ACLs.
CREATE OR REPLACE FUNCTION phydb_evidence._put(model_id uuid, object_tag text, raw bytea, compressed boolean)
RETURNS bytea AS '$libdir/phydb_evidence','phydb_r16_put'
LANGUAGE C VOLATILE PARALLEL UNSAFE SET search_path=pg_catalog,pg_temp;

CREATE FUNCTION phydb_evidence._nested_native(bigint[],bigint[],bigint[],bigint[],integer)
RETURNS boolean AS '$libdir/phydb_evidence','phydb_r16_nested' LANGUAGE C IMMUTABLE STRICT;
REVOKE ALL ON FUNCTION phydb_evidence._nested_native(bigint[],bigint[],bigint[],bigint[],integer) FROM PUBLIC;
CREATE OR REPLACE FUNCTION phydb_evidence._nested(l bigint[], h bigint[], model phydb_evidence._model)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,pg_temp AS $$
    SELECT coalesce(phydb_evidence._nested_native(l,h,($3).lo,($3).hi,($3).n),false)
$$;

DO $privileges$
DECLARE
    grantee oid;
    routine regprocedure := 'phydb_evidence._nested_native(bigint[],bigint[],bigint[],bigint[],integer)'::regprocedure;
BEGIN
    FOR grantee IN
        SELECT DISTINCT acl.grantee FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) AS acl
        WHERE p.oid=routine AND acl.grantee<>p.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM %s', routine,
            CASE WHEN grantee=0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(grantee)) END);
    END LOOP;
END
$privileges$;
