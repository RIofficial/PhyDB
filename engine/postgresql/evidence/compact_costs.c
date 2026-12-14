#include "postgres.h"

#include "common/cryptohash.h"
#include "common/sha2.h"
#include "fmgr.h"
#include "varatt.h"

PG_FUNCTION_INFO_V1(phydb_compact_cost_pack);
PG_FUNCTION_INFO_V1(phydb_compact_cost_unpack);
PG_FUNCTION_INFO_V1(phydb_compact_tree_bytes);

#define COST_LIMIT UINT64CONST(100000000000)
#define LEAF_WORDS 128
#define MAX_COST_COUNT 60000
#define FRAME_HEADER 10

static uint64
read_cost(const unsigned char *src)
{
    uint64 value = 0;

    for (int i = 0; i < 8; i++)
        value |= (uint64) src[i] << (8 * i);
    return value;
}

static void
write_cost(unsigned char *dst, uint64 value)
{
    for (int i = 0; i < 8; i++)
        dst[i] = (unsigned char) (value >> (8 * i));
}

static void
bad_costs(void)
{
    ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED),
                    errmsg("inconsistent packed format-83 cost vector")));
}

Datum
phydb_compact_cost_pack(PG_FUNCTION_ARGS)
{
    bytea *raw = PG_GETARG_BYTEA_PP(0);
    Size size = VARSIZE_ANY_EXHDR(raw);
    const unsigned char *values = (const unsigned char *) VARDATA_ANY(raw);
    uint64 minimum = COST_LIMIT;
    uint64 maximum = 0;
    uint64 accumulator = 0;
    int pending = 0;
    int width = 0;
    int count;
    Size compressed_size;
    bytea *packed;
    unsigned char *data;

    if (size == 0 || size % 8 != 0 || size > 8 * MAX_COST_COUNT)
        bad_costs();
    count = size / 8;
    for (int i = 0; i < count; i++)
    {
        uint64 value = read_cost(values + 8 * i);

        if (value > COST_LIMIT)
            ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                            errmsg("invalid format-83 cost value")));
        minimum = Min(minimum, value);
        maximum = Max(maximum, value);
    }
    for (uint64 delta = maximum - minimum; delta != 0; delta >>= 1)
        width++;
    compressed_size = FRAME_HEADER + ((Size) width * count + 7) / 8;
    packed = palloc(VARHDRSZ + compressed_size);
    SET_VARSIZE(packed, VARHDRSZ + compressed_size);
    data = (unsigned char *) VARDATA(packed);
    data[0] = 2;
    data[1] = width;
    write_cost(data + 2, minimum);
    data += FRAME_HEADER;
    for (int i = 0; i < count; i++)
    {
        accumulator |= (read_cost(values + 8 * i) - minimum) << pending;
        pending += width;
        while (pending >= 8)
        {
            *data++ = (unsigned char) accumulator;
            accumulator >>= 8;
            pending -= 8;
        }
    }
    if (pending != 0)
        *data = (unsigned char) accumulator;

    PG_FREE_IF_COPY(raw, 0);
    PG_RETURN_BYTEA_P(packed);
}

Datum
phydb_compact_cost_unpack(PG_FUNCTION_ARGS)
{
    bytea *packed = PG_GETARG_BYTEA_PP(0);
    Size size = VARSIZE_ANY_EXHDR(packed);
    const unsigned char *data = (const unsigned char *) VARDATA_ANY(packed);
    int count = PG_GETARG_INT32(1);
    uint64 minimum;
    uint64 mask;
    uint64 accumulator = 0;
    int pending = 0;
    int width;
    bytea *raw;
    unsigned char *values;

    if (count < 1 || count > MAX_COST_COUNT || size < FRAME_HEADER ||
        data[0] != 2 || data[1] > 37)
        bad_costs();
    width = data[1];
    minimum = read_cost(data + 2);
    if (minimum > COST_LIMIT || size != FRAME_HEADER + ((Size) width * count + 7) / 8)
        bad_costs();
    mask = (UINT64CONST(1) << width) - 1;
    raw = palloc(VARHDRSZ + 8 * count);
    SET_VARSIZE(raw, VARHDRSZ + 8 * count);
    values = (unsigned char *) VARDATA(raw);
    data += FRAME_HEADER;
    for (int i = 0; i < count; i++)
    {
        uint64 value;

        while (pending < width)
        {
            accumulator |= (uint64) *data++ << pending;
            pending += 8;
        }
        value = minimum + (accumulator & mask);
        if (value > COST_LIMIT)
            bad_costs();
        write_cost(values + 8 * i, value);
        accumulator >>= width;
        pending -= width;
    }
    if (accumulator != 0)
        bad_costs();
    PG_FREE_IF_COPY(packed, 0);
    PG_RETURN_BYTEA_P(raw);
}

static void
hash_node(pg_cryptohash_ctx *ctx, const unsigned char *values, int count,
          int first, int last, unsigned char hash[PG_SHA256_DIGEST_LENGTH]);

static void
node_bytes(pg_cryptohash_ctx *ctx, const unsigned char *values, int count,
           int first, int last, unsigned char raw[2 * PG_SHA256_DIGEST_LENGTH])
{
    int midpoint = (first + last) / 2;

    hash_node(ctx, values, count, first, midpoint, raw);
    hash_node(ctx, values, count, midpoint, last, raw + PG_SHA256_DIGEST_LENGTH);
}

static void
hash_node(pg_cryptohash_ctx *ctx, const unsigned char *values, int count,
          int first, int last, unsigned char hash[PG_SHA256_DIGEST_LENGTH])
{
    unsigned char bytes[2 * PG_SHA256_DIGEST_LENGTH];
    const unsigned char *payload;
    unsigned char tag;
    Size size;

    if (last - first == 1)
    {
        tag = 'L';
        payload = values + first * LEAF_WORDS * 8;
        size = Min(LEAF_WORDS, count - first * LEAF_WORDS) * 8;
    }
    else
    {
        tag = 'N';
        node_bytes(ctx, values, count, first, last, bytes);
        payload = bytes;
        size = sizeof(bytes);
    }
    if (pg_cryptohash_init(ctx) < 0 || pg_cryptohash_update(ctx, &tag, 1) < 0 ||
        pg_cryptohash_update(ctx, payload, size) < 0 ||
        pg_cryptohash_final(ctx, hash, PG_SHA256_DIGEST_LENGTH) < 0)
        elog(ERROR, "cannot hash packed format-83 cost tree");
}

Datum
phydb_compact_tree_bytes(PG_FUNCTION_ARGS)
{
    bytea *raw = PG_GETARG_BYTEA_PP(0);
    Size size = VARSIZE_ANY_EXHDR(raw);
    int first = PG_GETARG_INT32(1);
    int last = PG_GETARG_INT32(2);
    int count = size / 8;
    const unsigned char *values = (const unsigned char *) VARDATA_ANY(raw);
    bytea *result;
    Size result_size;

    if (size == 0 || size % 8 != 0 || size > 8 * MAX_COST_COUNT ||
        first < 0 || last <= first || last > (count + LEAF_WORDS - 1) / LEAF_WORDS)
        bad_costs();
    if (last - first == 1)
    {
        result_size = Min(LEAF_WORDS, count - first * LEAF_WORDS) * 8;
        result = palloc(VARHDRSZ + result_size);
        memcpy(VARDATA(result), values + first * LEAF_WORDS * 8, result_size);
    }
    else
    {
        pg_cryptohash_ctx *ctx = pg_cryptohash_create(PG_SHA256);

        if (ctx == NULL)
            elog(ERROR, "cannot allocate packed format-83 SHA-256 context");
        result_size = 2 * PG_SHA256_DIGEST_LENGTH;
        result = palloc(VARHDRSZ + result_size);
        node_bytes(ctx, values, count, first, last, (unsigned char *) VARDATA(result));
        pg_cryptohash_free(ctx);
    }
    SET_VARSIZE(result, VARHDRSZ + result_size);
    PG_FREE_IF_COPY(raw, 0);
    PG_RETURN_BYTEA_P(result);
}
