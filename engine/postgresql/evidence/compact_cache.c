#include "postgres.h"

#include "catalog/pg_type_d.h"
#include "common/cryptohash.h"
#include "common/sha2.h"
#include "executor/spi.h"
#include "fmgr.h"
#include "native_history.h"
#include "utils/array.h"
#include "utils/memutils.h"
#include "utils/uuid.h"
#include "varatt.h"

PG_FUNCTION_INFO_V1(phydb_compact_cached_result);
PG_FUNCTION_INFO_V1(phydb_compact_remember_result);
PG_FUNCTION_INFO_V1(phydb_compact_remember_bundle);
PG_FUNCTION_INFO_V1(phydb_fast_result_at);
PG_FUNCTION_INFO_V1(phydb_fused_result_at);
PG_FUNCTION_INFO_V1(phydb_native_result_at);

extern Datum phydb_unpack83(PG_FUNCTION_ARGS);

#define CACHE_SIZE 64
#define DIGEST_SIZE PG_SHA256_DIGEST_LENGTH
#define MAX_DEPENDENCIES 72

typedef struct
{
    unsigned char model_id[UUID_LEN];
    unsigned char roots[3 * DIGEST_SIZE];
    int32 k;
    int32 query_index;
} ContextKey;

typedef struct
{
    ContextKey key;
    uint64 generation;
    unsigned char digest[DIGEST_SIZE];
    ArrayType *dependencies;
    ArrayType *result;
} VerifiedContext;

static VerifiedContext contexts[CACHE_SIZE];
static unsigned int next_context;
static SPIPlanPtr dependency_plan;
static uint64 cache_generation;

typedef struct
{
    unsigned char model[UUID_LEN];
    unsigned char root[DIGEST_SIZE];
    VerifiedContext *entry;
    uint64 generation;
} RootAlias;

static RootAlias root_aliases[256];

static void
remember_alias(const unsigned char *root, VerifiedContext *entry)
{
    RootAlias *alias = &root_aliases[root[0]];

    memcpy(alias->model, entry->key.model_id, UUID_LEN);
    memcpy(alias->root, root, DIGEST_SIZE);
    alias->entry = entry;
    alias->generation = entry->generation;
}

static void
context_key(FunctionCallInfo fcinfo, ContextKey *key)
{
    memset(key, 0, sizeof(*key));
    memcpy(key->model_id, PG_GETARG_UUID_P(0)->data, UUID_LEN);
    for (int i = 0; i < 3; i++)
    {
        bytea *root = PG_GETARG_BYTEA_PP(i + 1);

        if (VARSIZE_ANY_EXHDR(root) != DIGEST_SIZE)
            ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED),
                            errmsg("invalid format-83 cache context")));
        memcpy(key->roots + i * DIGEST_SIZE, VARDATA_ANY(root), DIGEST_SIZE);
        PG_FREE_IF_COPY(root, i + 1);
    }
    key->k = PG_GETARG_INT32(4);
    key->query_index = PG_GETARG_INT32(5);
}

static void
update_digest(pg_cryptohash_ctx *ctx, const void *bytes, Size size)
{
    if (pg_cryptohash_update(ctx, bytes, size) < 0)
        elog(ERROR, "cannot hash format-83 snapshot dependencies");
}

static void
hash_varlena(pg_cryptohash_ctx *ctx, Datum value, bool isnull)
{
    int32 length = -1;
    struct varlena *data = NULL;

    if (!isnull)
    {
        data = PG_DETOAST_DATUM_PACKED(value);
        length = VARSIZE_ANY_EXHDR(data);
    }
    update_digest(ctx, &length, sizeof(length));
    if (data)
    {
        update_digest(ctx, VARDATA_ANY(data), length);
        if ((Pointer) data != DatumGetPointer(value))
            pfree(data);
    }
}

static void
dependency_digest(uint64 first, const int columns[6], unsigned char digest[DIGEST_SIZE])
{
    pg_cryptohash_ctx *ctx;

    ctx = pg_cryptohash_create(PG_SHA256);
    if (ctx == NULL || pg_cryptohash_init(ctx) < 0)
        elog(ERROR, "cannot initialize format-83 dependency digest");
    for (uint64 row = first; row < SPI_processed; row++)
    {
        HeapTuple source = SPI_tuptable->vals[row];
        TupleDesc desc = SPI_tuptable->tupdesc;
        bool isnull;
        Datum codec = SPI_getbinval(source, desc, columns[2], &isnull);
        int16 codec_number = isnull ? -1 : DatumGetInt16(codec);
        Datum length = SPI_getbinval(source, desc, columns[3], &isnull);
        int32 raw_length = isnull ? -1 : DatumGetInt32(length);

        update_digest(ctx, &codec_number, sizeof(codec_number));
        update_digest(ctx, &raw_length, sizeof(raw_length));
        for (int col = 1; col <= 6; col++)
        {
            Datum value;

            if (col == 3 || col == 4)
                continue;
            value = SPI_getbinval(source, desc, columns[col - 1], &isnull);
            hash_varlena(ctx, value, isnull);
        }
    }
    if (pg_cryptohash_final(ctx, digest, DIGEST_SIZE) < 0)
        elog(ERROR, "cannot finalize format-83 dependency digest");
    pg_cryptohash_free(ctx);
}

/*
 * Re-read every physical dependency under the stable caller's MVCC snapshot.
 * A memoized proof is accepted only when all serialized inputs are identical.
 */
static bool
visible_dependencies(Datum id, ArrayType *dependencies, unsigned char digest[DIGEST_SIZE])
{
    Datum args[] = {id, PointerGetDatum(dependencies)};
    Oid types[] = {UUIDOID, BYTEAARRAYOID};
    int count = ArrayGetNItems(ARR_NDIM(dependencies), ARR_DIMS(dependencies));

    if (count < 1 || count > MAX_DEPENDENCIES)
        return false;
    if (SPI_connect() != SPI_OK_CONNECT)
        elog(ERROR, "cannot read format-83 snapshot dependencies");
    if (dependency_plan == NULL)
    {
        dependency_plan = SPI_prepare(
            "SELECT hash,tag,codec,raw_length,payload,packed_costs "
            "FROM phydb_evidence._objects WHERE id=$1 AND hash=ANY($2) ORDER BY hash",
            lengthof(types), types);
        if (dependency_plan == NULL || SPI_keepplan(dependency_plan) != 0)
            elog(ERROR, "cannot prepare format-83 snapshot dependency query");
    }
    if (SPI_execute_plan(dependency_plan, args, NULL, true, 0) != SPI_OK_SELECT)
        elog(ERROR, "cannot load format-83 snapshot dependencies");
    if (SPI_processed != count)
    {
        SPI_finish();
        return false;
    }
    {
        static const int columns[] = {1, 2, 3, 4, 5, 6};

        dependency_digest(0, columns, digest);
    }
    SPI_finish();
    return true;
}

static bool
matches_context(const VerifiedContext *entry, const ContextKey *key)
{
    return entry->result != NULL &&
           memcmp(&entry->key, key, offsetof(ContextKey, query_index)) == 0 &&
           (entry->key.query_index == key->query_index || entry->key.query_index == -1);
}

static VerifiedContext *
find_context(const ContextKey *key)
{
    for (int j = 0; j < CACHE_SIZE; j++)
        if (matches_context(&contexts[j], key))
            return &contexts[j];
    return NULL;
}

static void
forget_context(VerifiedContext *entry)
{
    pfree(entry->dependencies);
    pfree(entry->result);
    entry->dependencies = NULL;
    entry->result = NULL;
}

static ArrayType *
cached_array(const VerifiedContext *entry, int query_index)
{
    ArrayType *result;

    if (entry->key.query_index == -1)
    {
        Datum packed;
        bool isnull;
        int index;

        if (query_index < 0 || query_index >= ARR_DIMS(entry->result)[0])
            return NULL;
        index = query_index + 1;
        packed = array_get_element(PointerGetDatum(entry->result), 1, &index,
                                   -1, -1, false, TYPALIGN_INT, &isnull);
        if (isnull)
            return NULL;
        return DatumGetArrayTypeP(DirectFunctionCall1(phydb_unpack83, packed));
    }
    result = palloc(VARSIZE(entry->result));
    memcpy(result, entry->result, VARSIZE(entry->result));
    return result;
}

static ArrayType *
read_cached_context(Datum model, const ContextKey *key)
{
    VerifiedContext *entry = find_context(key);
    unsigned char digest[DIGEST_SIZE];

    if (entry == NULL)
        return NULL;
    if (visible_dependencies(model, entry->dependencies, digest) &&
        memcmp(digest, entry->digest, sizeof(digest)) == 0)
        return cached_array(entry, key->query_index);
    forget_context(entry);
    return NULL;
}

Datum
phydb_compact_cached_result(PG_FUNCTION_ARGS)
{
    ContextKey key;
    ArrayType *result;

    context_key(fcinfo, &key);
    result = read_cached_context(PG_GETARG_DATUM(0), &key);
    if (result == NULL)
        PG_RETURN_NULL();
    PG_RETURN_ARRAYTYPE_P(result);
}

static void
store_context(Datum model, const ContextKey *key, ArrayType *dependencies, ArrayType *result)
{
    unsigned char digest[DIGEST_SIZE];
    VerifiedContext *entry;
    ArrayType *stored_dependencies;
    ArrayType *stored_result;

    if (VARSIZE(dependencies) > 4096 || VARSIZE(result) > 16384 ||
        !visible_dependencies(model, dependencies, digest))
        return;

    /*
     * Allocate both copies before invalidating the previous entry. Neither
     * copy refers to executor or SPI memory after the transaction ends.
     */
    stored_dependencies = MemoryContextAlloc(TopMemoryContext, VARSIZE(dependencies));
    stored_result = MemoryContextAlloc(TopMemoryContext, VARSIZE(result));
    memcpy(stored_dependencies, dependencies, VARSIZE(dependencies));
    memcpy(stored_result, result, VARSIZE(result));
    entry = &contexts[next_context++ % CACHE_SIZE];
    if (entry->result != NULL)
    {
        pfree(entry->dependencies);
        pfree(entry->result);
    }
    entry->dependencies = stored_dependencies;
    entry->result = stored_result;
    entry->key = *key;
    entry->generation = ++cache_generation;
    memcpy(entry->digest, digest, sizeof(entry->digest));
}

static Datum
remember_context(FunctionCallInfo fcinfo, bool bundle)
{
    ContextKey key;
    ArrayType *dependencies = PG_GETARG_ARRAYTYPE_P(6);
    ArrayType *result = PG_GETARG_ARRAYTYPE_P(7);

    context_key(fcinfo, &key);
    if (bundle)
    {
        if (ARR_NDIM(result) != 1 || ARR_LBOUND(result)[0] != 1 ||
            ARR_DIMS(result)[0] > 65 || ARR_ELEMTYPE(result) != BYTEAOID)
            PG_RETURN_VOID();
        key.query_index = -1;
    }
    store_context(PG_GETARG_DATUM(0), &key, dependencies, result);
    PG_FREE_IF_COPY(dependencies, 6);
    PG_FREE_IF_COPY(result, 7);
    PG_RETURN_VOID();
}

Datum
phydb_compact_remember_result(PG_FUNCTION_ARGS)
{
    return remember_context(fcinfo, false);
}

Datum
phydb_compact_remember_bundle(PG_FUNCTION_ARGS)
{
    return remember_context(fcinfo, true);
}

static void
access_denied(void)
{
    ereport(ERROR, (errcode(ERRCODE_INSUFFICIENT_PRIVILEGE),
                    errmsg("PhyDB model is unavailable to this login")));
}

static void
malformed_manifest(void)
{
    ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED),
                    errmsg("missing or inconsistent format-83 manifest")));
}

static Datum
manifest_field(int field)
{
    bool isnull;
    Datum value = SPI_getbinval(SPI_tuptable->vals[0], SPI_tuptable->tupdesc, field, &isnull);

    if (isnull)
        malformed_manifest();
    return value;
}

static uint64
read_le64(const unsigned char *source)
{
    uint64 result = 0;

    for (int i = 0; i < 8; i++)
        result |= (uint64) source[i] << (i * 8);
    return result;
}

static bytea *
make_digest(const unsigned char *bytes)
{
    bytea *value = palloc(VARHDRSZ + DIGEST_SIZE);

    SET_VARSIZE(value, VARHDRSZ + DIGEST_SIZE);
    memcpy(VARDATA(value), bytes, DIGEST_SIZE);
    return value;
}

static int64
check_manifest(FunctionCallInfo fcinfo, bytea *requested, ContextKey *key,
               unsigned char parent[DIGEST_SIZE])
{
    bytea *raw;
    uint8 digest[DIGEST_SIZE];
    char tag = 'V';
    pg_cryptohash_ctx *ctx;
    text *actual_tag;
    const unsigned char *payload;
    int64 version;
    int32 manifest_size;
    uint64 k;

    version = DatumGetInt64(manifest_field(1));
    actual_tag = DatumGetTextPP(manifest_field(5));
    raw = DatumGetByteaPP(manifest_field(8));
    manifest_size = DatumGetInt32(manifest_field(7));
    if (VARSIZE_ANY_EXHDR(actual_tag) != 1 || VARDATA_ANY(actual_tag)[0] != tag ||
        DatumGetInt16(manifest_field(6)) != 0 ||
        manifest_size != 144 || VARSIZE_ANY_EXHDR(raw) != manifest_size)
        malformed_manifest();
    payload = (const unsigned char *) VARDATA_ANY(raw);
    k = read_le64(payload + 8);
    if (version < 0 || read_le64(payload) != (uint64) version || k < 1 || k > 60000)
        malformed_manifest();
    ctx = pg_cryptohash_create(PG_SHA256);
    if (ctx == NULL || pg_cryptohash_init(ctx) < 0)
        elog(ERROR, "cannot initialize format-83 manifest digest");
    update_digest(ctx, &tag, 1);
    update_digest(ctx, payload, manifest_size);
    if (pg_cryptohash_final(ctx, digest, DIGEST_SIZE) < 0)
        elog(ERROR, "cannot finalize format-83 manifest digest");
    pg_cryptohash_free(ctx);
    if (memcmp(digest, VARDATA_ANY(requested), DIGEST_SIZE) != 0)
        malformed_manifest();

    memset(key, 0, sizeof(*key));
    memcpy(key->model_id, PG_GETARG_UUID_P(0)->data, UUID_LEN);
    for (int i = 0; i < 3; i++)
    {
        bytea *identity = DatumGetByteaPP(manifest_field(2 + i));

        if (VARSIZE_ANY_EXHDR(identity) != DIGEST_SIZE ||
            memcmp(VARDATA_ANY(identity), payload + 48 + i * DIGEST_SIZE, DIGEST_SIZE) != 0)
            malformed_manifest();
        memcpy(key->roots + i * DIGEST_SIZE, VARDATA_ANY(identity), DIGEST_SIZE);
    }
    memcpy(parent, payload + 16, DIGEST_SIZE);
    key->k = (int32) k;
    key->query_index = PG_GETARG_INT32(2);
    return version;
}

/* Public only through the existing SECURITY DEFINER result_at function. */
static Datum
normal_result_at(FunctionCallInfo fcinfo, bool track_alias, bool native)
{
    static SPIPlanPtr manifest_plan;
    static SPIPlanPtr verify_plan;
    ContextKey key;
    Datum args[8];
    const Oid manifest_types[] = {UUIDOID, BYTEAOID};
    const Oid verify_types[] = {UUIDOID, INT8OID, INT4OID, BYTEAOID,
                               BYTEAOID, BYTEAOID, BYTEAOID, INT4OID};
    char missing[2] = {' ', ' '};
    int64 version;
    bytea *requested;
    unsigned char public_root[DIGEST_SIZE];
    unsigned char parent[DIGEST_SIZE];
    ArrayType *result;

    if (PG_ARGISNULL(0))
        access_denied();
    args[0] = PG_GETARG_DATUM(0);
    args[1] = PG_ARGISNULL(1) ? (Datum) 0 : PG_GETARG_DATUM(1);
    if (PG_ARGISNULL(1))
        missing[1] = 'n';
    if (SPI_connect() != SPI_OK_CONNECT)
        elog(ERROR, "cannot read trusted format-83 manifest");
    if (manifest_plan == NULL)
    {
        manifest_plan = SPI_prepare(
            "SELECT v.version,v.model_hash,v.cost_hash,v.bundle_hash,v.tag,v.codec,v.raw_length,v.payload "
            "FROM phydb_evidence._models AS m "
            "LEFT JOIN phydb_evidence._manifest_rows AS v ON v.id=m.id AND v.root=$2 "
            "WHERE m.id=$1 AND m.owner_oid=session_user::regrole::oid",
            lengthof(manifest_types), (Oid *) manifest_types);
        if (manifest_plan == NULL || SPI_keepplan(manifest_plan) != 0)
            elog(ERROR, "cannot prepare trusted format-83 manifest query");
    }
    if (SPI_execute_plan(manifest_plan, args, missing, true, 1) != SPI_OK_SELECT)
        elog(ERROR, "cannot load trusted format-83 manifest");
    if (SPI_processed != 1)
        access_denied();
    if (PG_ARGISNULL(2))
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("missing query index")));
    if (PG_ARGISNULL(1))
        malformed_manifest();
    requested = PG_GETARG_BYTEA_PP(1);
    if (VARSIZE_ANY_EXHDR(requested) != DIGEST_SIZE)
        malformed_manifest();

    version = check_manifest(fcinfo, requested, &key, parent);
    memcpy(public_root, VARDATA_ANY(requested), DIGEST_SIZE);
    SPI_finish();

    result = read_cached_context(args[0], &key);
    if (result != NULL)
    {
        VerifiedContext *entry = track_alias ? find_context(&key) : NULL;

        if (entry != NULL)
            remember_alias(public_root, entry);
        PG_RETURN_ARRAYTYPE_P(result);
    }

    if (native)
    {
        ArrayType *dependencies;
        ArrayType *answers;

        result = phydb_check_compact_bundle(args[0], key.roots, key.k, key.query_index,
                                            &dependencies, &answers);
        if (result != NULL)
        {
            ContextKey retained_key = key;
            VerifiedContext *entry;

            if (answers != NULL)
                retained_key.query_index = -1;
            store_context(args[0], &retained_key, dependencies, answers ? answers : result);
            entry = find_context(&key);
            if (entry != NULL)
                remember_alias(public_root, entry);
            PG_RETURN_ARRAYTYPE_P(result);
        }
    }

    if (SPI_connect() != SPI_OK_CONNECT)
        elog(ERROR, "cannot enter format-83 proof verification");
    if (verify_plan == NULL)
    {
        verify_plan = SPI_prepare(
            "SELECT phydb_evidence._inspect_and_cache($1,"
            "ROW($2,$3,$4,$5,$6,$7)::phydb_evidence._manifest,"
            "phydb_evidence._read_model($1,$5),$8,true)",
            lengthof(verify_types), (Oid *) verify_types);
        if (verify_plan == NULL || SPI_keepplan(verify_plan) != 0)
            elog(ERROR, "cannot prepare format-83 proof verification");
    }
    args[1] = Int64GetDatum(version);
    args[2] = Int32GetDatum(key.k);
    args[3] = PointerGetDatum(make_digest(parent));
    for (int i = 0; i < 3; i++)
        args[i + 4] = PointerGetDatum(make_digest(key.roots + DIGEST_SIZE * i));
    args[7] = Int32GetDatum(key.query_index);
    if (SPI_execute_plan(verify_plan, args, NULL, true, 1) != SPI_OK_SELECT || SPI_processed != 1)
        elog(ERROR, "cannot complete format-83 proof verification");
    {
        ArrayType *value = DatumGetArrayTypeP(manifest_field(1));

        result = SPI_palloc(VARSIZE(value));
        memcpy(result, value, VARSIZE(value));
    }
    SPI_finish();
    if (track_alias)
    {
        VerifiedContext *entry = find_context(&key);

        if (entry != NULL)
            remember_alias(public_root, entry);
    }
    PG_RETURN_ARRAYTYPE_P(result);
}

Datum
phydb_fast_result_at(PG_FUNCTION_ARGS)
{
    return normal_result_at(fcinfo, false, false);
}

static Datum
fused_result_at(FunctionCallInfo fcinfo, bool native)
{
    static SPIPlanPtr plan;
    static Oid types[] = {UUIDOID, BYTEAOID, BYTEAARRAYOID};
    static const int columns[] = {9, 5, 6, 7, 8, 10};
    RootAlias *alias;
    VerifiedContext *entry;
    bytea *root;
    const unsigned char *address;
    Datum args[3];
    ContextKey key;
    unsigned char parent[DIGEST_SIZE];
    unsigned char digest[DIGEST_SIZE];
    ArrayType *result = NULL;
    int expected;

    if (PG_ARGISNULL(0) || PG_ARGISNULL(1) || PG_ARGISNULL(2))
        return normal_result_at(fcinfo, true, native);
    root = PG_GETARG_BYTEA_PP(1);
    if (VARSIZE_ANY_EXHDR(root) != DIGEST_SIZE)
        return normal_result_at(fcinfo, true, native);
    address = (const unsigned char *) VARDATA_ANY(root);
    alias = &root_aliases[address[0]];
    entry = alias->entry;
    if (entry == NULL || entry->result == NULL || entry->generation != alias->generation ||
        memcmp(alias->model, PG_GETARG_UUID_P(0)->data, UUID_LEN) != 0 ||
        memcmp(alias->root, address, DIGEST_SIZE) != 0 ||
        (entry->key.query_index != -1 && entry->key.query_index != PG_GETARG_INT32(2)))
        return normal_result_at(fcinfo, true, native);

    args[0] = PG_GETARG_DATUM(0);
    args[1] = PointerGetDatum(root);
    args[2] = PointerGetDatum(entry->dependencies);
    if (SPI_connect() != SPI_OK_CONNECT)
        elog(ERROR, "cannot fetch immutable format-83 dependencies");
    if (plan == NULL)
    {
        plan = SPI_prepare(
            "WITH manifest AS MATERIALIZED ("
            " SELECT v.version,v.model_hash,v.cost_hash,v.bundle_hash,v.tag,v.codec,v.raw_length,v.payload"
            " FROM phydb_evidence._models m LEFT JOIN phydb_evidence._manifest_rows v"
            " ON v.id=m.id AND v.root=$2 WHERE m.id=$1 AND m.owner_oid=session_user::regrole::oid)"
            " SELECT manifest.*,NULL::bytea AS hash,NULL::bytea AS packed_costs,0 AS priority FROM manifest"
            " UNION ALL"
            " SELECT NULL::bigint,NULL::bytea,NULL::bytea,NULL::bytea,o.tag,o.codec,o.raw_length,o.payload,"
            " o.hash,o.packed_costs,1 FROM phydb_evidence._objects o WHERE o.id=$1 AND o.hash=ANY($3)"
            " AND EXISTS (SELECT FROM manifest WHERE version IS NOT NULL)"
            " ORDER BY priority,hash",
            lengthof(types), types);
        if (plan == NULL || SPI_keepplan(plan) != 0)
            elog(ERROR, "cannot prepare fused format-83 object lookup");
    }
    if (SPI_execute_plan(plan, args, NULL, true, 0) != SPI_OK_SELECT)
        elog(ERROR, "cannot fetch fused format-83 dependencies");
    if (SPI_processed == 0)
        access_denied();
    check_manifest(fcinfo, root, &key, parent);
    expected = ArrayGetNItems(ARR_NDIM(entry->dependencies), ARR_DIMS(entry->dependencies));
    if (SPI_processed == 1 + expected && matches_context(entry, &key))
    {
        dependency_digest(1, columns, digest);
        if (memcmp(digest, entry->digest, DIGEST_SIZE) == 0)
        {
            ArrayType *value = cached_array(entry, key.query_index);

            if (value != NULL)
            {
                result = SPI_palloc(VARSIZE(value));
                memcpy(result, value, VARSIZE(value));
            }
        }
        else
            forget_context(entry);
    }
    SPI_finish();
    if (result == NULL)
        return normal_result_at(fcinfo, true, native);
    PG_FREE_IF_COPY(root, 1);
    PG_RETURN_ARRAYTYPE_P(result);
}


Datum
phydb_fused_result_at(PG_FUNCTION_ARGS)
{
    return fused_result_at(fcinfo, false);
}

Datum
phydb_native_result_at(PG_FUNCTION_ARGS)
{
    return fused_result_at(fcinfo, true);
}
