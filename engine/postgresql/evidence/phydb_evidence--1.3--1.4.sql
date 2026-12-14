\echo Use "ALTER EXTENSION phydb_evidence UPDATE TO '1.4'" to load this file. \quit
SET LOCAL search_path = pg_catalog, pg_temp;

-- Caller owns the model HEAD lock. Revalidate all incoming addresses and
-- compare existing rows byte-for-byte. A conflict cannot silently succeed.
-- The bounded queue is flushed before publishing any version directory row.
CREATE FUNCTION phydb_evidence._put_batch(model_id uuid, tags text[], hashes bytea[], raws bytea[], compressed boolean)
RETURNS void LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    bad bigint;
    missing bigint;
    written bigint;
BEGIN
    IF model_id IS NULL OR compressed IS NULL OR cardinality(tags) IS NULL OR
       cardinality(tags) NOT BETWEEN 1 AND 70 OR
       cardinality(hashes) IS DISTINCT FROM cardinality(tags) OR
       cardinality(raws) IS DISTINCT FROM cardinality(tags) OR
       array_ndims(tags) IS DISTINCT FROM 1 OR array_lower(tags,1) IS DISTINCT FROM 1 OR
       array_ndims(hashes) IS DISTINCT FROM 1 OR array_lower(hashes,1) IS DISTINCT FROM 1 OR
       array_ndims(raws) IS DISTINCT FROM 1 OR array_lower(raws,1) IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid evidence batch shape';
    END IF;
    IF EXISTS (SELECT 1 FROM unnest(tags, hashes, raws) AS i(t,h,r)
        WHERE i.t IS NULL OR i.t NOT IN ('P','A','Q','V') OR i.h IS NULL OR i.r IS NULL OR
        octet_length(i.r) NOT BETWEEN 1 AND 33554432 OR
        phydb_evidence._hash(i.t,i.r) IS DISTINCT FROM i.h)
       OR (SELECT sum(octet_length(r)::bigint) FROM unnest(raws) AS u(r)) > 35651584 THEN
        RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='invalid evidence batch content';
    END IF;
    WITH incoming AS MATERIALIZED (
        SELECT DISTINCT i.h,i.t,i.r FROM unnest(tags,hashes,raws) AS i(t,h,r)
    ), checked AS MATERIALIZED (
        SELECT i.*, o.hash AS stored_hash,
            CASE WHEN o.hash IS NULL THEN false
                 WHEN o.tag IS DISTINCT FROM i.t OR o.raw_length IS DISTINCT FROM octet_length(i.r) THEN true
                 ELSE (CASE o.codec WHEN 0 THEN o.payload
                        WHEN 1 THEN phydb_evidence._inflate(o.payload,o.raw_length) END) IS DISTINCT FROM i.r
            END AS mismatch
        FROM incoming AS i LEFT JOIN phydb_evidence._objects AS o
            ON o.id=model_id AND o.hash=i.h
    ), encoded AS MATERIALIZED (
        SELECT c.h,c.t,c.r,CASE WHEN compressed AND c.t IN ('P','Q')
            THEN phydb_evidence._deflate(c.r) END AS packed
        FROM checked AS c WHERE c.stored_hash IS NULL
    ), inserted AS (
        INSERT INTO phydb_evidence._objects(id,hash,tag,codec,raw_length,payload)
        SELECT model_id,e.h,e.t,CASE WHEN e.packed IS NULL THEN 0 ELSE 1 END,
            octet_length(e.r),coalesce(e.packed,e.r) FROM encoded AS e
        ORDER BY e.h ON CONFLICT DO NOTHING RETURNING hash
    )
    SELECT count(*) FILTER (WHERE c.mismatch),count(*) FILTER (WHERE c.stored_hash IS NULL),
           (SELECT count(*) FROM inserted) INTO bad,missing,written FROM checked AS c;
    IF bad <> 0 THEN
        RAISE EXCEPTION USING ERRCODE='XX001', MESSAGE='content address collides with a different object';
    END IF;
    IF missing <> written THEN
        RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='evidence batch insert conflict; retry transaction';
    END IF;
END;
$$;
REVOKE ALL ON FUNCTION phydb_evidence._put_batch(uuid,text[],bytea[],bytea[],boolean) FROM PUBLIC;
DO $privileges$
DECLARE grantee name;
BEGIN
    FOR grantee IN SELECT DISTINCT r.rolname FROM pg_catalog.pg_proc AS proc
        CROSS JOIN LATERAL pg_catalog.aclexplode(proc.proacl) AS acl
        JOIN pg_catalog.pg_roles AS r ON r.oid=acl.grantee
        WHERE proc.oid='phydb_evidence._put_batch(uuid,text[],bytea[],bytea[],boolean)'::regprocedure
          AND acl.grantee<>proc.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION phydb_evidence._put_batch(uuid,text[],bytea[],bytea[],boolean) FROM %I',grantee);
    END LOOP;
END;
$privileges$;

CREATE OR REPLACE FUNCTION phydb_evidence.publish(
    model_id uuid, expected_head bytea, offsets bigint[], labels bigint[], costs bigint[], edges bigint[],
    base_lower bigint[], base_upper bigint[], restricted_lower bigint[], restricted_upper bigint[],
    compressed boolean DEFAULT true
) RETURNS bytea
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    model phydb_evidence._model;
    stored phydb_evidence._models;
    locked phydb_evidence._heads;
    previous phydb_evidence._manifest;
    anchor phydb_evidence._anchor;
    zero_hash bytea := phydb_evidence._zero();
    anchor_hash bytea := zero_hash;
    new_root bytea;
    model_raw bytea;
    model_hash bytea;
    prior_bundle bytea;
    cost_hash bytea;
    proof_hash bytea;
    bundle_hash bytea;
    bundle bytea := ''::bytea;
    created_id uuid;
    version83 bigint;
    nr integer;
    l bigint[];
    h bigint[];
    proof bigint[];
    header bigint[];
    pending_tags text[] := ARRAY[]::text[];
    pending_hashes bytea[] := ARRAY[]::bytea[];
    pending_raws bytea[] := ARRAY[]::bytea[];
    pending_bytes bigint := 0;
    object_raw bytea;
BEGIN
    IF model_id IS NULL OR octet_length(expected_head) IS DISTINCT FROM 32 OR compressed IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'expected a model ID, 32-byte expected root and compression setting';
    END IF;
    IF NOT phydb_evidence._vector_ok(base_lower, 1, 1024) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB base lower vector';
    END IF;
    model.n := cardinality(base_lower);
    IF NOT phydb_evidence._vector_ok(base_upper, model.n, model.n) OR
       NOT phydb_evidence._vector_ok(offsets, model.n + 1, model.n + 1) OR
       NOT phydb_evidence._vector_ok(labels, model.n, 60000) OR
       NOT phydb_evidence._vector_ok(edges, 0, 2 * model.n * (model.n - 1)) OR
       cardinality(edges) % 4 <> 0 THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB model vector shapes';
    END IF;
    model.k := cardinality(labels);
    IF NOT phydb_evidence._vector_ok(costs, model.k, model.k) OR
       NOT phydb_evidence._vector_ok(restricted_lower, 0, 64 * model.n) OR
       cardinality(restricted_lower) % model.n <> 0 OR
       NOT phydb_evidence._vector_ok(restricted_upper, cardinality(restricted_lower), cardinality(restricted_lower)) THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'invalid PhyDB costs or restriction vector shapes';
    END IF;
    model.offsets := offsets; model.labels := labels; model.edges := edges;
    model.lo := base_lower; model.hi := base_upper;
    nr := cardinality(restricted_lower) / model.n;
    model_raw := phydb_evidence._pack(ARRAY[model.n, model.k, cardinality(edges) / 4]::bigint[] ||
                                     offsets || labels || edges || base_lower || base_upper);
    model_hash := phydb_evidence._hash('M', model_raw);

    IF expected_head = zero_hash THEN
        WITH registered AS (
            INSERT INTO phydb_evidence._models VALUES (model_id, session_user::regrole::oid, compressed, model_hash)
            ON CONFLICT (id) DO NOTHING RETURNING id
        )
        INSERT INTO phydb_evidence._objects
        SELECT registered.id, model_hash, 'M', 0, octet_length(model_raw), model_raw FROM registered
        RETURNING id INTO created_id;
        IF created_id IS NOT NULL THEN INSERT INTO phydb_evidence._heads (id) VALUES (model_id); END IF;
    END IF;

    SELECT m.* INTO stored FROM phydb_evidence._models AS m
    WHERE m.id = model_id AND m.owner_oid = session_user::regrole::oid;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'PhyDB model is unavailable to this login';
    END IF;
    SELECT current_head.* INTO STRICT locked FROM phydb_evidence._heads AS current_head
    WHERE current_head.id = model_id FOR UPDATE;
    IF coalesce(locked.root, zero_hash) IS DISTINCT FROM expected_head THEN
        RAISE EXCEPTION USING ERRCODE = '40001', MESSAGE = 'PhyDB expected head is stale';
    END IF;
    IF stored.model_hash IS DISTINCT FROM model_hash OR stored.compressed IS DISTINCT FROM compressed THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB model and compression setting are immutable';
    END IF;
    IF phydb_evidence._get(model_id, model_hash, 'M') IS DISTINCT FROM model_raw THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB persisted model bytes differ';
    END IF;
    IF locked.version >= 9223372036854775806 THEN
        RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'PhyDB version limit reached';
    END IF;

    version83 := coalesce(locked.version, -1) + 1;
    IF version83 <> 0 THEN
        previous := phydb_evidence._read_manifest(model_id, locked.root);
        IF previous.version <> locked.version OR previous.k <> model.k OR previous.model_hash <> model_hash THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'PhyDB head does not bind the immutable model';
        END IF;
        prior_bundle := phydb_evidence._get(model_id, previous.bundle_hash, 'Q');
        PERFORM phydb_evidence._bundle_count(prior_bundle, model.n);
        anchor_hash := substring(prior_bundle, 1, 32);
        anchor := phydb_evidence._read_anchor(model_id, anchor_hash, model_hash, model);
    END IF;

    -- Objects and catalog updates remain in the caller's transaction.
    IF anchor.cost_hash IS NOT NULL AND anchor.cost_hash = previous.cost_hash THEN
        -- _read_anchor authenticated every node of this exact root in this
        -- transaction and verified the global proof. HEAD is still locked.
        IF costs = anchor.costs THEN
            cost_hash := previous.cost_hash;
        ELSE
            cost_hash := phydb_evidence._write_tree_verified(model_id, costs, anchor.costs,
                0, (model.k + 127) / 128, compressed);
        END IF;
    ELSE
        cost_hash := phydb_evidence._write_tree(model_id, costs, 0, (model.k + 127) / 128,
                                               previous.cost_hash, compressed);
    END IF;
    FOR i IN 0..nr LOOP
        IF i = 0 THEN
            l := base_lower; h := base_upper;
        ELSE
            l := restricted_lower[(i - 1) * model.n + 1:i * model.n];
            h := restricted_upper[(i - 1) * model.n + 1:i * model.n];
            IF NOT phydb_evidence._nested(l, h, model) THEN
                RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'restriction is outside the PhyDB base box';
            END IF;
        END IF;

        proof := phydb_evidence._transfer(offsets, costs, anchor.costs, anchor.header, l, h);
        IF proof IS NULL THEN
            proof := phydb_evidence._solve(offsets, labels, costs, edges, l, h);
            header := phydb_evidence._result(offsets, labels, costs, edges, l, h, proof);
        ELSE
            header := proof[2:model.n + 2];
        END IF;
        object_raw := phydb_evidence._pack(proof);
        proof_hash := phydb_evidence._hash('P',object_raw);
        IF pending_bytes + octet_length(object_raw) > 1048576 AND cardinality(pending_tags)>0 THEN
            PERFORM phydb_evidence._put_batch(model_id,pending_tags,pending_hashes,pending_raws,compressed);
            pending_tags := ARRAY[]::text[]; pending_hashes := ARRAY[]::bytea[];
            pending_raws := ARRAY[]::bytea[]; pending_bytes := 0;
        END IF;
        pending_tags := array_append(pending_tags,'P'::text);
        pending_hashes := array_append(pending_hashes,proof_hash);
        pending_raws := array_append(pending_raws,object_raw);
        pending_bytes := pending_bytes + octet_length(object_raw);

        IF i = 0 THEN
            IF header[1] = -1 THEN
                anchor_hash := zero_hash;
                anchor := NULL;
            ELSIF proof[1] <> 2 THEN
                object_raw := model_hash || cost_hash || proof_hash;
        anchor_hash := phydb_evidence._hash('A',object_raw);
        IF pending_bytes + octet_length(object_raw) > 1048576 AND cardinality(pending_tags)>0 THEN
            PERFORM phydb_evidence._put_batch(model_id,pending_tags,pending_hashes,pending_raws,compressed);
            pending_tags := ARRAY[]::text[]; pending_hashes := ARRAY[]::bytea[];
            pending_raws := ARRAY[]::bytea[]; pending_bytes := 0;
        END IF;
        pending_tags := array_append(pending_tags,'A'::text);
        pending_hashes := array_append(pending_hashes,anchor_hash);
        pending_raws := array_append(pending_raws,object_raw);
        pending_bytes := pending_bytes + octet_length(object_raw);
                anchor := ROW(cost_hash, proof_hash, costs, header);
            END IF;
        END IF;
        bundle := bundle || phydb_evidence._pack(l || h) || proof_hash;
    END LOOP;

    object_raw := anchor_hash || phydb_evidence._pack(ARRAY[nr + 1]::bigint[]) || bundle;
        bundle_hash := phydb_evidence._hash('Q',object_raw);
        IF pending_bytes + octet_length(object_raw) > 1048576 AND cardinality(pending_tags)>0 THEN
            PERFORM phydb_evidence._put_batch(model_id,pending_tags,pending_hashes,pending_raws,compressed);
            pending_tags := ARRAY[]::text[]; pending_hashes := ARRAY[]::bytea[];
            pending_raws := ARRAY[]::bytea[]; pending_bytes := 0;
        END IF;
        pending_tags := array_append(pending_tags,'Q'::text);
        pending_hashes := array_append(pending_hashes,bundle_hash);
        pending_raws := array_append(pending_raws,object_raw);
        pending_bytes := pending_bytes + octet_length(object_raw);
    object_raw := phydb_evidence._pack(ARRAY[version83, model.k]) || expected_head || model_hash || cost_hash || bundle_hash;
        new_root := phydb_evidence._hash('V',object_raw);
        IF pending_bytes + octet_length(object_raw) > 1048576 AND cardinality(pending_tags)>0 THEN
            PERFORM phydb_evidence._put_batch(model_id,pending_tags,pending_hashes,pending_raws,compressed);
            pending_tags := ARRAY[]::text[]; pending_hashes := ARRAY[]::bytea[];
            pending_raws := ARRAY[]::bytea[]; pending_bytes := 0;
        END IF;
        pending_tags := array_append(pending_tags,'V'::text);
        pending_hashes := array_append(pending_hashes,new_root);
        pending_raws := array_append(pending_raws,object_raw);
        pending_bytes := pending_bytes + octet_length(object_raw);
    PERFORM phydb_evidence._put_batch(model_id,pending_tags,pending_hashes,pending_raws,compressed);
    INSERT INTO phydb_evidence._versions VALUES (model_id, version83, new_root, model_hash, cost_hash, bundle_hash);
    UPDATE phydb_evidence._heads AS heads SET version = version83, root = new_root WHERE heads.id = model_id;
    RETURN new_root;
END;
$$;
