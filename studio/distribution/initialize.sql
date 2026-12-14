\set ON_ERROR_STOP on
CREATE DATABASE phydb;
\connect phydb
BEGIN;
CREATE EXTENSION phydb;
CREATE EXTENSION phydb_evidence VERSION '1.15';
CREATE ROLE phydb LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION;
GRANT CONNECT, CREATE, TEMPORARY ON DATABASE phydb TO phydb;
GRANT USAGE, CREATE ON SCHEMA public TO phydb;
GRANT USAGE ON SCHEMA phydb_evidence TO phydb;
GRANT SELECT ON phydb_evidence._heads,phydb_evidence._models,phydb_evidence._objects,
 phydb_evidence._floor,phydb_evidence._manifest_rows TO phydb;
DO $$
DECLARE f regprocedure;
BEGIN
 FOR f IN SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid
  WHERE (n.nspname='phydb_evidence' AND p.proname IN ('audit','publish','result_at','prune','_manifest_bytes','_costs','_get','_read_model','_read_tree','_unpack','_hash','_pack','_legacy_object','_legacy_read_tree','_tree_bytes','_unframe_cost'))
  OR (n.nspname='public' AND p.proname IN ('phydb_solve_batch','phydb_verify'))
 LOOP
  EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO phydb',f);
 END LOOP;
END $$;
COMMIT;
