\echo Use "ALTER EXTENSION phydb_evidence UPDATE TO '1.5'" to load this file. \quit
SET LOCAL search_path = pg_catalog, pg_temp;

CREATE FUNCTION phydb_evidence._prepare_publish_r04(
    model_id uuid, expected_head bytea, model_hash bytea, model_raw bytea,
    model phydb_evidence._model, costs bigint[], restricted_lower bigint[], restricted_upper bigint[],
    OUT observed phydb_evidence._heads, OUT previous phydb_evidence._manifest,
    OUT anchor phydb_evidence._anchor, OUT anchor_hash bytea,
    OUT proof_raws bytea[], OUT global_header bigint[], OUT global_kind bigint
) RETURNS record LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    prior_bundle bytea;
    zero_hash bytea := phydb_evidence._zero();
    working_anchor phydb_evidence._anchor;
    proof bigint[];
    header bigint[];
    l bigint[];
    h bigint[];
    raw bytea;
    prepared_bytes bigint := 0;
    nr integer := cardinality(restricted_lower) / model.n;
BEGIN
    -- STABLE gives the entire read phase one statement snapshot. A concurrent
    -- prune can delete rows from a newer snapshot, not from this one.
    SELECT current_head.* INTO STRICT observed FROM phydb_evidence._heads AS current_head
    WHERE current_head.id = model_id;
    IF coalesce(observed.root, zero_hash) IS DISTINCT FROM expected_head THEN
        RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='PhyDB expected head is stale';
    END IF;
    IF phydb_evidence._get(model_id, model_hash, 'M') IS DISTINCT FROM model_raw THEN
        RAISE EXCEPTION USING ERRCODE='XX001', MESSAGE='PhyDB persisted model bytes differ';
    END IF;
    IF observed.version >= 9223372036854775806 THEN
        RAISE EXCEPTION USING ERRCODE='54000', MESSAGE='PhyDB version limit reached';
    END IF;
    anchor_hash := zero_hash;
    IF observed.version IS NOT NULL THEN
        previous := phydb_evidence._read_manifest(model_id, observed.root);
        IF previous.version <> observed.version OR previous.k <> model.k OR previous.model_hash <> model_hash THEN
            RAISE EXCEPTION USING ERRCODE='XX001', MESSAGE='PhyDB head does not bind the immutable model';
        END IF;
        prior_bundle := phydb_evidence._get(model_id, previous.bundle_hash, 'Q');
        PERFORM phydb_evidence._bundle_count(prior_bundle, model.n);
        anchor_hash := substring(prior_bundle, 1, 32);
        anchor := phydb_evidence._read_anchor(model_id, anchor_hash, model_hash, model);
    END IF;
    working_anchor := anchor;
    proof_raws := ARRAY[]::bytea[];
    FOR i IN 0..nr LOOP
        IF i = 0 THEN l := model.lo; h := model.hi;
        ELSE
            l := restricted_lower[(i - 1) * model.n + 1:i * model.n];
            h := restricted_upper[(i - 1) * model.n + 1:i * model.n];
            IF NOT phydb_evidence._nested(l,h,model) THEN
                RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='restriction is outside the PhyDB base box';
            END IF;
        END IF;
        proof := phydb_evidence._transfer(model.offsets,costs,working_anchor.costs,working_anchor.header,l,h);
        IF proof IS NULL THEN
            proof := phydb_evidence._solve(model.offsets,model.labels,costs,model.edges,l,h);
            header := phydb_evidence._result(model.offsets,model.labels,costs,model.edges,l,h,proof);
        ELSE
            header := proof[2:model.n+2];
        END IF;
        raw := phydb_evidence._pack(proof);
        IF octet_length(raw) NOT BETWEEN 16 AND 33554432 THEN
            RAISE EXCEPTION USING ERRCODE='54000', MESSAGE='PhyDB proof exceeds object capacity';
        END IF;
        proof_raws := array_append(proof_raws,raw);
        prepared_bytes := prepared_bytes + octet_length(raw);
        IF i=0 THEN
            global_header := header; global_kind := proof[1];
            IF header[1]=-1 THEN working_anchor := NULL;
            ELSIF proof[1]<>2 THEN
                -- Hashes are not used by transfer; they are constructed only after CAS.
                working_anchor := ROW(NULL::bytea,NULL::bytea,costs,header);
            END IF;
        END IF;
        -- Soft prefix threshold: at most 1 MiB + one <=32 MiB proof payload.
        -- The remainder uses the ordinary locked path. No proof is recomputed.
        EXIT WHEN prepared_bytes >= 1048576;
    END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION phydb_evidence._prepare_publish_r04(uuid,bytea,bytea,bytea,phydb_evidence._model,bigint[],bigint[],bigint[]) FROM PUBLIC;
DO $privileges$
DECLARE grantee name;
BEGIN
    FOR grantee IN SELECT DISTINCT r.rolname FROM pg_catalog.pg_proc AS proc
        CROSS JOIN LATERAL pg_catalog.aclexplode(proc.proacl) AS acl
        JOIN pg_catalog.pg_roles AS r ON r.oid=acl.grantee
        WHERE proc.oid='phydb_evidence._prepare_publish_r04(uuid,bytea,bytea,bytea,phydb_evidence._model,bigint[],bigint[],bigint[])'::regprocedure
          AND acl.grantee<>proc.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION phydb_evidence._prepare_publish_r04(uuid,bytea,bytea,bytea,phydb_evidence._model,bigint[],bigint[],bigint[]) FROM %I',grantee);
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
    prep record;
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
    IF stored.model_hash IS DISTINCT FROM model_hash OR stored.compressed IS DISTINCT FROM compressed THEN
        RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'PhyDB model and compression setting are immutable';
    END IF;
    SELECT * INTO STRICT prep FROM phydb_evidence._prepare_publish_r04(
        model_id,expected_head,model_hash,model_raw,model,costs,restricted_lower,restricted_upper);
    -- No persistent evidence write has occurred for an existing model yet.
    SELECT current_head.* INTO STRICT locked FROM phydb_evidence._heads AS current_head
    WHERE current_head.id = model_id FOR UPDATE;
    IF coalesce(locked.root,zero_hash) IS DISTINCT FROM expected_head OR
       locked.version IS DISTINCT FROM (prep.observed).version THEN
        RAISE EXCEPTION USING ERRCODE='40001', MESSAGE='PhyDB expected head is stale';
    END IF;
    -- Authorized writers serialize on HEAD and never mutate existing objects.
    -- A same-HEAD prune retains its complete dependency closure.
    previous := prep.previous; anchor := prep.anchor; anchor_hash := prep.anchor_hash;
    version83 := coalesce(locked.version,-1)+1;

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

        IF i < cardinality(prep.proof_raws) THEN
            object_raw := prep.proof_raws[i+1];
            IF i=0 THEN
                header := prep.global_header;
                proof := ARRAY[prep.global_kind]::bigint[];
            END IF;
        ELSE
            proof := phydb_evidence._transfer(offsets, costs, anchor.costs, anchor.header, l, h);
            IF proof IS NULL THEN
                proof := phydb_evidence._solve(offsets, labels, costs, edges, l, h);
                header := phydb_evidence._result(offsets, labels, costs, edges, l, h, proof);
            ELSE
                header := proof[2:model.n + 2];
            END IF;
            object_raw := phydb_evidence._pack(proof);
        END IF;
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
