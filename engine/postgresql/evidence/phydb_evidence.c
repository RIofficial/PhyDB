#include "postgres.h"

#include "catalog/pg_type_d.h"
#include "fmgr.h"
#include "utils/array.h"

#include <openssl/evp.h>
#include <zlib.h>

PG_MODULE_MAGIC;
PG_FUNCTION_INFO_V1(phydb_pack83);
PG_FUNCTION_INFO_V1(phydb_unpack83);
PG_FUNCTION_INFO_V1(phydb_deflate83);
PG_FUNCTION_INFO_V1(phydb_deflate83_fast);
PG_FUNCTION_INFO_V1(phydb_inflate83);
PG_FUNCTION_INFO_V1(phydb_transfer83);
PG_FUNCTION_INFO_V1(phydb_ed25519_verify83);

#define MAX_OBJECT_BYTES (32 * 1024 * 1024)
#define MAX_COST INT64CONST(100000000000)

static size_t
read_vector(ArrayType *array, const int64 **values)
{
    if (ARR_NDIM(array) > 1 ||
        (ARR_NDIM(array) == 1 && ARR_LBOUND(array)[0] != 1) ||
        array_contains_nulls(array))
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("expected a one-dimensional, non-null bigint vector with lower bound 1")));

    *values = (const int64 *) ARR_DATA_PTR(array);
    return ARR_NDIM(array) == 0 ? 0 : ARR_DIMS(array)[0];
}

static ArrayType *
allocate_vector(int count)
{
    size_t bytes;
    ArrayType *array;

    if (count == 0)
        return construct_empty_array(INT8OID);
    bytes = ARR_OVERHEAD_NONULLS(1) + (size_t) count * sizeof(int64);
    array = palloc0(bytes);
    SET_VARSIZE(array, bytes);
    ARR_NDIM(array) = 1;
    ARR_ELEMTYPE(array) = INT8OID;
    ARR_DIMS(array)[0] = count;
    ARR_LBOUND(array)[0] = 1;
    return array;
}

Datum
phydb_pack83(PG_FUNCTION_ARGS)
{
    ArrayType *array = PG_GETARG_ARRAYTYPE_P(0);
    const int64 *values;
    size_t count = read_vector(array, &values);
    bytea *result;
    unsigned char *out;

    if (count > MAX_OBJECT_BYTES / 8)
        ereport(ERROR, (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                        errmsg("format-83 object exceeds 32 MiB")));
    result = palloc(VARHDRSZ + 8 * count);
    SET_VARSIZE(result, VARHDRSZ + 8 * count);
    out = (unsigned char *) VARDATA(result);

    for (size_t i = 0; i < count; i++)
    {
        uint64 value = (uint64) values[i];

        for (int j = 0; j < 8; j++)
            out[8 * i + j] = (unsigned char) (value >> (8 * j));
    }
    PG_FREE_IF_COPY(array, 0);
    PG_RETURN_BYTEA_P(result);
}

Datum
phydb_unpack83(PG_FUNCTION_ARGS)
{
    bytea *input = PG_GETARG_BYTEA_PP(0);
    int length = VARSIZE_ANY_EXHDR(input);
    const unsigned char *raw = (const unsigned char *) VARDATA_ANY(input);
    ArrayType *result;
    int64 *out;

    if (length > MAX_OBJECT_BYTES || length % 8 != 0)
        ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED),
                        errmsg("invalid length for format-83 integer vector")));
    result = allocate_vector(length / 8);
    out = (int64 *) ARR_DATA_PTR(result);

    for (int i = 0; i < length / 8; i++)
    {
        uint64 value = 0;

        for (int j = 0; j < 8; j++)
            value |= (uint64) raw[8 * i + j] << (8 * j);
        memcpy(out + i, &value, sizeof(value));
    }
    PG_FREE_IF_COPY(input, 0);
    PG_RETURN_ARRAYTYPE_P(result);
}

static Datum
deflate83(FunctionCallInfo fcinfo, int level)
{
    bytea *input = PG_GETARG_BYTEA_PP(0);
    int length = VARSIZE_ANY_EXHDR(input);
    uLongf capacity;
    bytea *result;

    if (length < 1 || length > MAX_OBJECT_BYTES)
        ereport(ERROR, (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                        errmsg("invalid format-83 object size for compression")));
    capacity = compressBound(length);
    result = palloc(VARHDRSZ + capacity);
    if (compress2((Bytef *) VARDATA(result), &capacity,
                  (const Bytef *) VARDATA_ANY(input), length, level) != Z_OK)
        elog(ERROR, "format-83 zlib compression failed");

    PG_FREE_IF_COPY(input, 0);
    if (capacity >= (uLongf) length)
    {
        pfree(result);
        PG_RETURN_NULL();
    }
    SET_VARSIZE(result, VARHDRSZ + capacity);
    PG_RETURN_BYTEA_P(result);
}

Datum
phydb_deflate83(PG_FUNCTION_ARGS)
{
    return deflate83(fcinfo, 6);
}

Datum
phydb_deflate83_fast(PG_FUNCTION_ARGS)
{
    return deflate83(fcinfo, 1);
}

Datum
phydb_inflate83(PG_FUNCTION_ARGS)
{
    bytea *input = PG_GETARG_BYTEA_PP(0);
    uLong length = VARSIZE_ANY_EXHDR(input);
    int raw_length = PG_GETARG_INT32(1);
    bytea *result;
    uLongf capacity;

    if (raw_length < 1 || raw_length > MAX_OBJECT_BYTES || length >= (uLong) raw_length)
        ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED),
                        errmsg("invalid format-83 zlib object lengths")));
    result = palloc(VARHDRSZ + raw_length);
    capacity = raw_length;
    if (uncompress2((Bytef *) VARDATA(result), &capacity,
                    (const Bytef *) VARDATA_ANY(input), &length) != Z_OK ||
        capacity != (uLongf) raw_length || length != (uLong) VARSIZE_ANY_EXHDR(input))
        ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED),
                        errmsg("format-83 zlib payload failed exact decoding")));

    SET_VARSIZE(result, VARHDRSZ + raw_length);
    PG_FREE_IF_COPY(input, 0);
    PG_RETURN_BYTEA_P(result);
}

/* The caller has verified the anchor's self-contained global proof for the
 * same model and checked that the target box is nested in its base box. */
static bool
transfer_checked(size_t n, size_t k, const int64 *offsets,
                 const int64 *cost, const int64 *old_cost, const int64 *header,
                 const int64 *lo, const int64 *hi, int64 *optimum)
{
    __int128 lower = header[0];
    __int128 upper = header[0];

    if (header[0] < 0 || offsets[0] != 0 || offsets[n] != (int64) k)
        return false;
    for (size_t j = 0; j < k; j++)
        if (cost[j] < 0 || cost[j] > MAX_COST || old_cost[j] < 0 || old_cost[j] > MAX_COST)
            return false;

    for (size_t i = 0; i < n; i++)
    {
        int64 start = offsets[i];
        int64 end = offsets[i + 1];
        int64 witness = header[i + 1];
        int64 delta = PG_INT64_MAX;

        if (start < 0 || end <= start || end > (int64) k ||
            lo[i] < 0 || hi[i] >= end - start || witness < lo[i] || witness > hi[i])
            return false;
        for (int64 j = start + lo[i]; j <= start + hi[i]; j++)
            delta = Min(delta, cost[j] - old_cost[j]);
        lower += delta;
        upper += cost[start + witness] - old_cost[start + witness];
    }
    if (lower != upper || upper < 0 || upper >= PG_INT64_MAX)
        return false;
    *optimum = (int64) upper;
    return true;
}

Datum
phydb_transfer83(PG_FUNCTION_ARGS)
{
    ArrayType *arrays[6];
    const int64 *vectors[6];
    size_t lengths[6];
    size_t n;
    size_t k;
    int64 optimum;
    ArrayType *result;
    int64 *packet;

    for (int i = 0; i < 6; i++)
    {
        arrays[i] = PG_GETARG_ARRAYTYPE_P(i);
        lengths[i] = read_vector(arrays[i], &vectors[i]);
    }
    n = lengths[4];
    k = lengths[1];
    if (n == 0 || n > 1024 || k < n || k > 60000 || lengths[0] != n + 1 ||
        lengths[2] != k || lengths[3] != n + 1 || lengths[5] != n)
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("invalid format-83 transfer vector lengths")));

    if (!transfer_checked(n, k, vectors[0], vectors[1], vectors[2], vectors[3],
                          vectors[4], vectors[5], &optimum))
    {
        for (int i = 0; i < 6; i++)
            PG_FREE_IF_COPY(arrays[i], i);
        PG_RETURN_NULL();
    }
    result = allocate_vector((int) n + 2);
    packet = (int64 *) ARR_DATA_PTR(result);
    packet[0] = 2;
    packet[1] = optimum;
    memcpy(packet + 2, vectors[3] + 1, n * sizeof(int64));
    for (int i = 0; i < 6; i++)
        PG_FREE_IF_COPY(arrays[i], i);
    PG_RETURN_ARRAYTYPE_P(result);
}

Datum
phydb_ed25519_verify83(PG_FUNCTION_ARGS)
{
    bytea *message = PG_GETARG_BYTEA_PP(0);
    bytea *public_key = PG_GETARG_BYTEA_PP(1);
    bytea *signature = PG_GETARG_BYTEA_PP(2);
    EVP_PKEY *key;
    EVP_MD_CTX *context;
    int result = -1;

    if (VARSIZE_ANY_EXHDR(message) != 60 || VARSIZE_ANY_EXHDR(public_key) != 32 ||
        VARSIZE_ANY_EXHDR(signature) != 64)
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("invalid format-83 checkpoint message, key or signature length")));

    key = EVP_PKEY_new_raw_public_key(EVP_PKEY_ED25519, NULL,
                                     (const unsigned char *) VARDATA_ANY(public_key), 32);
    context = EVP_MD_CTX_new();
    if (key && context && EVP_DigestVerifyInit(context, NULL, NULL, NULL, key) == 1)
        result = EVP_DigestVerify(context,
                                  (const unsigned char *) VARDATA_ANY(signature), 64,
                                  (const unsigned char *) VARDATA_ANY(message), 60);
    EVP_MD_CTX_free(context);
    EVP_PKEY_free(key);
    PG_FREE_IF_COPY(message, 0);
    PG_FREE_IF_COPY(public_key, 1);
    PG_FREE_IF_COPY(signature, 2);

    if (result < 0)
        elog(ERROR, "format-83 Ed25519 verification could not run");
    PG_RETURN_BOOL(result == 1);
}
