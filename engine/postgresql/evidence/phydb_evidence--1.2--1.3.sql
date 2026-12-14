\echo Use "ALTER EXTENSION phydb_evidence UPDATE TO '1.3'" to load this file. \quit

SET LOCAL search_path = pg_catalog, pg_temp;

CREATE OR REPLACE FUNCTION phydb_evidence._put(model_id uuid, object_tag text, raw bytea, compressed boolean)
RETURNS bytea LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    object_hash bytea := phydb_evidence._hash(object_tag, raw);
    packed bytea;
    stored phydb_evidence._objects;
    persisted_raw bytea;
BEGIN
    IF octet_length(raw) NOT BETWEEN 1 AND 33554432 OR raw IS NULL THEN
        RAISE EXCEPTION USING ERRCODE = '54000', MESSAGE = 'format-83 object exceeds its size limit';
    END IF;
    -- The selected row already has the address of the incoming bytes. Verify
    -- its tag, raw length and decoded bytes in this same read. Equality to
    -- raw (whose tagged SHA-256 was computed above) implies hash equality.
    SELECT o.* INTO stored FROM phydb_evidence._objects AS o
    WHERE o.id = model_id AND o.hash = object_hash;
    IF FOUND THEN
        IF stored.tag IS DISTINCT FROM object_tag OR
           stored.raw_length IS DISTINCT FROM octet_length(raw) THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'content address collides with a different object';
        END IF;
        persisted_raw := CASE stored.codec WHEN 0 THEN stored.payload
                             WHEN 1 THEN phydb_evidence._inflate(stored.payload, stored.raw_length) END;
        IF persisted_raw IS DISTINCT FROM raw THEN
            RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'content address collides with a different object';
        END IF;
        RETURN object_hash;
    END IF;
    IF compressed AND object_tag IN ('L','P','Q') THEN
        packed := phydb_evidence._deflate(raw);
    END IF;
    INSERT INTO phydb_evidence._objects VALUES (
        model_id, object_hash, object_tag, CASE WHEN packed IS NULL THEN 0 ELSE 1 END,
        octet_length(raw), coalesce(packed, raw)
    ) ON CONFLICT DO NOTHING;
    IF NOT FOUND AND phydb_evidence._get(model_id, object_hash, object_tag) IS DISTINCT FROM raw THEN
        RAISE EXCEPTION USING ERRCODE = 'XX001', MESSAGE = 'content address collides with a different object';
    END IF;
    RETURN object_hash;
END;
$$;

-- Private helper. Only called with old_costs reconstructed from the very
-- same verified prior cost root. No caller-supplied trust or persistent cache.
CREATE FUNCTION phydb_evidence._write_tree_verified(
    model_id uuid, costs bigint[], old_costs bigint[], a integer, b integer, compressed boolean
) RETURNS bytea LANGUAGE plpgsql VOLATILE AS $$
DECLARE
    mid integer := (a + b) / 2;
    first_index integer := a * 128 + 1;
    last_index integer := least(b * 128, cardinality(costs));
    same_costs boolean := costs[first_index:last_index] = old_costs[first_index:last_index];
    raw bytea;
    object_tag text;
BEGIN
    IF b - a = 1 THEN
        raw := phydb_evidence._pack(costs[first_index:last_index]);
        object_tag := 'L';
    ELSE
        raw := phydb_evidence._write_tree_verified(model_id, costs, old_costs, a, mid, compressed)
            || phydb_evidence._write_tree_verified(model_id, costs, old_costs, mid, b, compressed);
        object_tag := 'N';
    END IF;
    -- An equal subtree is already present and hash-verified by _read_anchor.
    IF same_costs THEN RETURN phydb_evidence._hash(object_tag, raw); END IF;
    RETURN phydb_evidence._put(model_id, object_tag, raw, compressed);
END;
$$;

REVOKE ALL ON FUNCTION phydb_evidence._write_tree_verified(uuid,bigint[],bigint[],integer,integer,boolean) FROM PUBLIC;
DO $privileges$
DECLARE grantee name;
BEGIN
    FOR grantee IN
        SELECT DISTINCT r.rolname FROM pg_catalog.pg_proc AS proc
        CROSS JOIN LATERAL pg_catalog.aclexplode(proc.proacl) AS acl
        JOIN pg_catalog.pg_roles AS r ON r.oid = acl.grantee
        WHERE proc.oid = 'phydb_evidence._write_tree_verified(uuid,bigint[],bigint[],integer,integer,boolean)'::regprocedure
          AND acl.grantee <> proc.proowner
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION phydb_evidence._write_tree_verified(uuid,bigint[],bigint[],integer,integer,boolean) FROM %I', grantee);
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
        proof_hash := phydb_evidence._put(model_id, 'P', phydb_evidence._pack(proof), compressed);

        IF i = 0 THEN
            IF header[1] = -1 THEN
                anchor_hash := zero_hash;
                anchor := NULL;
            ELSIF proof[1] <> 2 THEN
                anchor_hash := phydb_evidence._put(model_id, 'A', model_hash || cost_hash || proof_hash, compressed);
                anchor := ROW(cost_hash, proof_hash, costs, header);
            END IF;
        END IF;
        bundle := bundle || phydb_evidence._pack(l || h) || proof_hash;
    END LOOP;

    bundle_hash := phydb_evidence._put(model_id, 'Q', anchor_hash ||
        phydb_evidence._pack(ARRAY[nr + 1]::bigint[]) || bundle, compressed);
    new_root := phydb_evidence._put(model_id, 'V', phydb_evidence._pack(ARRAY[version83, model.k]) ||
                                  expected_head || model_hash || cost_hash || bundle_hash, compressed);
    INSERT INTO phydb_evidence._versions VALUES (model_id, version83, new_root, model_hash, cost_hash, bundle_hash);
    UPDATE phydb_evidence._heads AS heads SET version = version83, root = new_root WHERE heads.id = model_id;
    RETURN new_root;
END;
$$;
