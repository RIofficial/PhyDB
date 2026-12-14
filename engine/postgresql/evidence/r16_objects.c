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

#include <zlib.h>

PG_FUNCTION_INFO_V1(phydb_r16_get);
PG_FUNCTION_INFO_V1(phydb_get_cached_object);
PG_FUNCTION_INFO_V1(phydb_r16_put);
PG_FUNCTION_INFO_V1(phydb_put_packed_proof);
PG_FUNCTION_INFO_V1(phydb_decode_packed_proof);
PG_FUNCTION_INFO_V1(phydb_r16_encode);
PG_FUNCTION_INFO_V1(phydb_r16_nested);

#define MAX_RAW (32 * 1024 * 1024)

extern Datum phydb_compact_cost_unpack(PG_FUNCTION_ARGS);
extern Datum phydb_compact_tree_bytes(PG_FUNCTION_ARGS);

static SPIPlanPtr find_object_plan;
static SPIPlanPtr insert_object_plan;

static void
corrupt_object(void)
{
    ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED),
                    errmsg("missing, mistyped, or inconsistent format-83 object")));
}

static void
object_hash(char tag, bytea *raw, uint8 digest[PG_SHA256_DIGEST_LENGTH])
{
    pg_cryptohash_ctx *context = pg_cryptohash_create(PG_SHA256);
    bool ok;

    if (context == NULL)
        elog(ERROR, "cannot allocate format-83 SHA-256 context");
    ok = pg_cryptohash_init(context) == 0 &&
         pg_cryptohash_update(context, (const uint8 *) &tag, 1) == 0 &&
         pg_cryptohash_update(context, (const uint8 *) VARDATA_ANY(raw),
                              VARSIZE_ANY_EXHDR(raw)) == 0 &&
         pg_cryptohash_final(context, digest, PG_SHA256_DIGEST_LENGTH) == 0;
    pg_cryptohash_free(context);
    if (!ok)
        elog(ERROR, "cannot hash format-83 object");
}

static bool
find_object(Datum model, bytea *hash, bool read_only)
{
    Datum args[] = {model, PointerGetDatum(hash)};
    Oid types[] = {UUIDOID, BYTEAOID};

    if (find_object_plan == NULL)
    {
        find_object_plan = SPI_prepare(
            "SELECT tag, codec, raw_length, payload, packed_costs FROM phydb_evidence._objects WHERE id=$1 AND hash=$2",
            lengthof(types), types);
        if (find_object_plan == NULL || SPI_keepplan(find_object_plan) != 0)
            elog(ERROR, "cannot prepare format-83 lookup");
    }
    if (SPI_execute_plan(find_object_plan, args, NULL, read_only, 1) != SPI_OK_SELECT)
        elog(ERROR, "cannot look up format-83 object");
    return SPI_processed == 1;
}

static Datum
object_column(int index)
{
    bool is_null;
    Datum result = SPI_getbinval(SPI_tuptable->vals[0], SPI_tuptable->tupdesc, index, &is_null);

    if (is_null)
        corrupt_object();
    return result;
}

/* The extra format is physical. Canonical P stays a vector of signed LE64. */
static uint64
proof_read_le64(const unsigned char *source)
{
    uint64 value = 0;

    for (int i = 0; i < 8; i++)
        value |= (uint64) source[i] << (8 * i);
    return value;
}

static void
proof_write_le64(unsigned char *target, uint64 value)
{
    for (int i = 0; i < 8; i++)
        target[i] = (unsigned char) (value >> (8 * i));
}

static void
decode_packed_proof(bytea *stored, bytea *raw)
{
    const unsigned char *frame = (const unsigned char *) VARDATA_ANY(stored);
    Size frame_length = VARSIZE_ANY_EXHDR(stored);
    Size length = VARSIZE(raw) - VARHDRSZ;
    const unsigned char *cursor;
    const unsigned char *end;
    unsigned char *integers;
    uLongf expected;
    uLongf written;
    uLong consumed;

    if (frame_length <= 4 || frame_length >= length || length < 16 ||
        length > MAX_RAW || length % 8 != 0)
        corrupt_object();
    expected = 0;
    for (int i = 0; i < 4; i++)
        expected |= (uLongf) frame[i] << (8 * i);
    if (expected < length / 8 || expected > length / 8 * 10)
        corrupt_object();
    integers = palloc(expected);
    written = expected;
    consumed = frame_length - 4;
    if (uncompress2(integers, &written, frame + 4, &consumed) != Z_OK ||
        written != expected || consumed != frame_length - 4)
        corrupt_object();

    cursor = integers;
    end = integers + expected;
    for (Size offset = 0; offset < length; offset += 8)
    {
        uint64 value = 0;
        unsigned char part;

        for (int shift = 0;; shift += 7)
        {
            if (cursor == end)
                corrupt_object();
            part = *cursor++;
            if (shift == 63 && part > 1)
                corrupt_object();
            value |= (uint64) (part & 127) << shift;
            if ((part & 128) == 0)
            {
                if (shift != 0 && part == 0)
                    corrupt_object();
                break;
            }
        }
        proof_write_le64((unsigned char *) VARDATA(raw) + offset,
                         (value >> 1) ^ (UINT64CONST(0) - (value & 1)));
    }
    if (cursor != end)
        corrupt_object();
    pfree(integers);
}

Datum
phydb_decode_packed_proof(PG_FUNCTION_ARGS)
{
    bytea *packed = PG_GETARG_BYTEA_PP(0);
    int length = PG_GETARG_INT32(1);
    bytea *raw;

    if (length < 16 || length > MAX_RAW || length % 8 != 0)
        corrupt_object();
    raw = palloc(VARHDRSZ + length);
    SET_VARSIZE(raw, VARHDRSZ + length);
    decode_packed_proof(packed, raw);
    PG_FREE_IF_COPY(packed, 0);
    PG_RETURN_BYTEA_P(raw);
}

static bytea *
encode_packed_proof(bytea *raw)
{
    Size length = VARSIZE_ANY_EXHDR(raw);
    const unsigned char *source = (const unsigned char *) VARDATA_ANY(raw);
    unsigned char *integers = palloc(length / 8 * 10);
    unsigned char *cursor = integers;
    bytea *payload;
    Size compact_length;
    uLongf stored;

    for (Size offset = 0; offset < length; offset += 8)
    {
        uint64 word = proof_read_le64(source + offset);
        uint64 value = (word << 1) ^ (UINT64CONST(0) - (word >> 63));

        while (value >= 128)
        {
            *cursor++ = (unsigned char) ((value & 127) | 128);
            value >>= 7;
        }
        *cursor++ = (unsigned char) value;
    }
    compact_length = cursor - integers;
    stored = compressBound(compact_length);
    payload = palloc(VARHDRSZ + 4 + stored);
    if (compress2((unsigned char *) VARDATA(payload) + 4, &stored,
                  integers, compact_length, 5) != Z_OK)
        elog(ERROR, "cannot compress packed format-83 proof");
    pfree(integers);

    if (stored + 4 >= length)
    {
        pfree(payload);
        return NULL;
    }
    for (int i = 0; i < 4; i++)
        VARDATA(payload)[i] = (unsigned char) (compact_length >> (8 * i));
    SET_VARSIZE(payload, VARHDRSZ + 4 + stored);
    return payload;
}

typedef struct
{
    int16 codec;
    int length;
    bytea *stored;
} ObjectRecord;

static ObjectRecord
read_object(char expected_tag)
{
    text *tag = DatumGetTextPP(object_column(1));
    ObjectRecord row = {
        DatumGetInt16(object_column(2)),
        DatumGetInt32(object_column(3)),
        DatumGetByteaPP(object_column(4))
    };
    Size stored_length = VARSIZE_ANY_EXHDR(row.stored);

    if (VARSIZE_ANY_EXHDR(tag) != 1 || *VARDATA_ANY(tag) != expected_tag ||
        row.length < 1 || row.length > MAX_RAW ||
        (row.codec == 0 && stored_length != row.length) ||
        (row.codec == 1 && (stored_length >= row.length || strchr("LPQ", expected_tag) == NULL)) ||
        (row.codec == 2 && expected_tag != 'P') ||
        (row.codec < 0 || row.codec > 2))
        corrupt_object();
    return row;
}

/* The returned canonical bytes belong to the SPI caller. */
static bytea *
decode_object(const ObjectRecord *row)
{
    int length = row->length;
    bytea *stored = row->stored;
    Size payload_length = VARSIZE_ANY_EXHDR(stored);
    bytea *raw;

    raw = SPI_palloc(VARHDRSZ + length);
    SET_VARSIZE(raw, VARHDRSZ + length);
    if (row->codec == 0)
        memcpy(VARDATA(raw), VARDATA_ANY(stored), length);
    else if (row->codec == 2)
        decode_packed_proof(stored, raw);
    else
    {
        uLongf written = length;
        uLong consumed = payload_length;

        if (uncompress2((Bytef *) VARDATA(raw), &written,
                        (const Bytef *) VARDATA_ANY(stored), &consumed) != Z_OK ||
            written != length || consumed != payload_length)
            corrupt_object();
    }
    return raw;
}

#define DECODE_CACHE_SLOTS 64
#define DECODE_CACHE_ENTRY_BYTES (64 * 1024)

typedef struct
{
    unsigned char address[PG_SHA256_DIGEST_LENGTH];
    char tag;
    int16 codec;
    Size stored_length;
    bytea *data;
} DecodedObject;

static DecodedObject decoded_objects[DECODE_CACHE_SLOTS];

/*
 * The row was fetched in the caller's snapshot. Only exact physical contents
 * previously decoded and checked against this type and address can be used.
 */
static bytea *
authenticate_object(const ObjectRecord *row, char tag, const unsigned char *address,
                    bool use_cache)
{
    uint8 digest[PG_SHA256_DIGEST_LENGTH];
    Size stored_length = VARSIZE_ANY_EXHDR(row->stored);
    Size raw_size = VARHDRSZ + row->length;
    DecodedObject *entry = NULL;
    bytea *raw;

    if (use_cache && raw_size + stored_length <= DECODE_CACHE_ENTRY_BYTES)
    {
        entry = &decoded_objects[address[0] % DECODE_CACHE_SLOTS];
        if (entry->data != NULL && entry->stored_length == stored_length &&
            entry->tag == tag && entry->codec == row->codec &&
            VARSIZE(entry->data) == raw_size &&
            memcmp(entry->address, address, sizeof(digest)) == 0 &&
            memcmp((char *) entry->data + raw_size, VARDATA_ANY(row->stored), stored_length) == 0)
        {
            raw = SPI_palloc(raw_size);
            memcpy(raw, entry->data, raw_size);
            return raw;
        }
    }
    raw = decode_object(row);
    object_hash(tag, raw, digest);
    if (memcmp(digest, address, sizeof(digest)) != 0)
        corrupt_object();
    if (entry != NULL)
    {
        bytea *copy = MemoryContextAlloc(TopMemoryContext, raw_size + stored_length);

        memcpy(copy, raw, raw_size);
        memcpy((char *) copy + raw_size, VARDATA_ANY(row->stored), stored_length);
        if (entry->data != NULL)
            pfree(entry->data);
        memcpy(entry->address, address, sizeof(digest));
        entry->tag = tag;
        entry->codec = row->codec;
        entry->stored_length = stored_length;
        entry->data = copy;
    }
    return raw;
}

static Datum
get_object(FunctionCallInfo fcinfo, bool use_cache)
{
    bytea *hash;
    text *tag;
    ObjectRecord row;
    bytea *raw;

    if (PG_ARGISNULL(0) || PG_ARGISNULL(1) || PG_ARGISNULL(2))
        corrupt_object();
    hash = PG_GETARG_BYTEA_PP(1);
    tag = PG_GETARG_TEXT_PP(2);
    if (VARSIZE_ANY_EXHDR(hash) != PG_SHA256_DIGEST_LENGTH || VARSIZE_ANY_EXHDR(tag) != 1)
        corrupt_object();
    if (SPI_connect() != SPI_OK_CONNECT)
        elog(ERROR, "cannot enter format-83 SPI lookup");
    if (!find_object(PG_GETARG_DATUM(0), hash, true))
        corrupt_object();
    row = read_object(*VARDATA_ANY(tag));
    raw = authenticate_object(&row, *VARDATA_ANY(tag),
                              (const unsigned char *) VARDATA_ANY(hash), use_cache);
    SPI_finish();
    PG_FREE_IF_COPY(hash, 1);
    PG_FREE_IF_COPY(tag, 2);
    PG_RETURN_BYTEA_P(raw);
}

bytea *
phydb_read_compact_cost(Datum model, bytea *hash, int labels)
{
    bytea *result = NULL;
    ObjectRecord row;

    if (SPI_connect() != SPI_OK_CONNECT)
        elog(ERROR, "cannot enter format-83 cost lookup");
    if (!find_object(model, hash, true))
        corrupt_object();
    if (labels <= 128)
    {
        row = read_object('L');
        if (row.length != 8 * labels)
            corrupt_object();
        result = authenticate_object(&row, 'L', (const unsigned char *) VARDATA(hash), true);
    }
    else
    {
        bool isnull;
        Datum frame = SPI_getbinval(SPI_tuptable->vals[0], SPI_tuptable->tupdesc, 5, &isnull);

        if (!isnull)
        {
            bytea *packed = DatumGetByteaPP(frame);
            bytea *raw = VARSIZE_ANY_EXHDR(packed) == 8 * labels ? packed :
                DatumGetByteaPP(DirectFunctionCall2(phydb_compact_cost_unpack,
                    PointerGetDatum(packed), Int32GetDatum(labels)));
            bytea *node;
            bytea *expected;

            row = read_object('N');
            if (row.codec != 0 || row.length != 64 || VARSIZE_ANY_EXHDR(raw) != 8 * labels)
                corrupt_object();
            node = authenticate_object(&row, 'N', (const unsigned char *) VARDATA(hash), true);
            expected = DatumGetByteaPP(DirectFunctionCall3(phydb_compact_tree_bytes,
                PointerGetDatum(raw), Int32GetDatum(0), Int32GetDatum((labels + 127) / 128)));
            if (VARSIZE_ANY_EXHDR(expected) != 64 ||
                memcmp(VARDATA_ANY(node), VARDATA_ANY(expected), 64) != 0)
                corrupt_object();
            result = SPI_palloc(VARHDRSZ + 8 * labels);
            SET_VARSIZE(result, VARHDRSZ + 8 * labels);
            memcpy(VARDATA(result), VARDATA_ANY(raw), 8 * labels);
            pfree(node);
        }
    }
    SPI_finish();
    return result;
}

Datum
phydb_r16_get(PG_FUNCTION_ARGS)
{
    return get_object(fcinfo, false);
}

Datum
phydb_get_cached_object(PG_FUNCTION_ARGS)
{
    return get_object(fcinfo, true);
}

static bytea *
encode(bytea *raw, int level)
{
    Size length = VARSIZE_ANY_EXHDR(raw);
    uLongf stored = compressBound(length);
    bytea *data = palloc(VARHDRSZ + stored);

    if (compress2((Bytef *) VARDATA(data), &stored, (const Bytef *) VARDATA_ANY(raw), length, level) != Z_OK)
        elog(ERROR, "cannot compress format-83 payload");
    if (stored >= length)
    {
        pfree(data);
        return NULL;
    }
    SET_VARSIZE(data, VARHDRSZ + stored);
    return data;
}

static void
match_existing(char tag, bytea *new_raw)
{
    ObjectRecord row = read_object(tag);
    bytea *raw = decode_object(&row);

    if (VARSIZE_ANY_EXHDR(raw) != VARSIZE_ANY_EXHDR(new_raw) ||
        memcmp(VARDATA_ANY(raw), VARDATA_ANY(new_raw), VARSIZE_ANY_EXHDR(raw)) != 0)
        corrupt_object();
    pfree(raw);
}

static Datum
put_object(FunctionCallInfo fcinfo, bool packed_proof)
{
    Datum model;
    text *tag_value;
    bytea *raw;
    bytea *hash;
    char tag;
    Size size;
    bool compressed;

    if (PG_ARGISNULL(0) || PG_ARGISNULL(1) || PG_ARGISNULL(2) || PG_ARGISNULL(3))
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("format-83 object arguments must be present")));
    model = PG_GETARG_DATUM(0);
    tag_value = PG_GETARG_TEXT_PP(1);
    raw = PG_GETARG_BYTEA_PP(2);
    compressed = PG_GETARG_BOOL(3);
    size = VARSIZE_ANY_EXHDR(raw);
    if (size < 1 || size > MAX_RAW)
        ereport(ERROR, (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                        errmsg("format-83 object exceeds its size limit")));
    if (VARSIZE_ANY_EXHDR(tag_value) != 1)
        corrupt_object();
    tag = *VARDATA_ANY(tag_value);
    hash = palloc(VARHDRSZ + PG_SHA256_DIGEST_LENGTH);
    SET_VARSIZE(hash, VARHDRSZ + PG_SHA256_DIGEST_LENGTH);
    object_hash(tag, raw, (uint8 *) VARDATA(hash));

    if (SPI_connect() != SPI_OK_CONNECT)
        elog(ERROR, "cannot enter format-83 SPI write");
    if (find_object(model, hash, false))
        match_existing(tag, raw);
    else
    {
        bool packed = packed_proof && tag == 'P' && size >= 16 && size % 8 == 0;
        bytea *payload = NULL;
        int16 codec = 0;
        Datum args[6];
        Oid types[] = {UUIDOID, BYTEAOID, TEXTOID, INT2OID, INT4OID, BYTEAOID};

        if (compressed && strchr("LPQ", tag) != NULL)
        {
            payload = packed ? encode_packed_proof(raw) :
                      encode(raw, tag == 'P' && size >= 131072 ? 1 : 6);
            if (payload != NULL)
                codec = packed ? 2 : 1;
        }
        args[0] = model;
        args[1] = PointerGetDatum(hash);
        args[2] = PointerGetDatum(tag_value);
        args[3] = Int16GetDatum(codec);
        args[4] = Int32GetDatum((int32) size);
        args[5] = PointerGetDatum(payload ? payload : raw);

        if (insert_object_plan == NULL)
        {
            insert_object_plan = SPI_prepare(
                "INSERT INTO phydb_evidence._objects (id,hash,tag,codec,raw_length,payload) "
                "VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING",
                lengthof(types), types);
            if (insert_object_plan == NULL || SPI_keepplan(insert_object_plan) != 0)
                elog(ERROR, "cannot prepare format-83 insert");
        }
        if (SPI_execute_plan(insert_object_plan, args, NULL, false, 0) != SPI_OK_INSERT)
            elog(ERROR, "cannot insert format-83 object");
        if (SPI_processed == 0)
        {
            if (!find_object(model, hash, false))
                corrupt_object();
            match_existing(tag, raw);
        }
    }
    SPI_finish();
    PG_FREE_IF_COPY(tag_value, 1);
    PG_FREE_IF_COPY(raw, 2);
    PG_RETURN_BYTEA_P(hash);
}

Datum
phydb_r16_put(PG_FUNCTION_ARGS)
{
    return put_object(fcinfo, false);
}

Datum
phydb_put_packed_proof(PG_FUNCTION_ARGS)
{
    return put_object(fcinfo, true);
}

/* Static size bands choose the codec before encoding, with ordinary zlib framing. */
Datum
phydb_r16_encode(PG_FUNCTION_ARGS)
{
    bytea *raw = PG_GETARG_BYTEA_PP(0);
    int length = VARSIZE_ANY_EXHDR(raw);
    bytea *result;

    if (length < 1 || length > MAX_RAW)
        ereport(ERROR, (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                        errmsg("format-83 object exceeds its size limit")));
    result = encode(raw, length < 2048 ? 1 : length < 131072 ? 9 : 1);
    PG_FREE_IF_COPY(raw, 0);
    if (result == NULL)
        PG_RETURN_NULL();
    PG_RETURN_BYTEA_P(result);
}

Datum
phydb_r16_nested(PG_FUNCTION_ARGS)
{
    ArrayType *vectors[4];
    const int64 *bounds[4];
    int count = PG_GETARG_INT32(4);
    bool valid = count >= 1 && count <= 1024;
    int loaded = 0;

    for (; valid && loaded < lengthof(vectors); loaded++)
    {
        ArrayType *array = PG_GETARG_ARRAYTYPE_P(loaded);

        vectors[loaded] = array;
        valid = ARR_NDIM(array) == 1 && ARR_LBOUND(array)[0] == 1 &&
                ARR_DIMS(array)[0] == count && !array_contains_nulls(array);
        if (valid)
            bounds[loaded] = (const int64 *) ARR_DATA_PTR(array);
    }
    for (int j = 0; valid && j < count; j++)
        valid = bounds[0][j] >= bounds[2][j] && bounds[1][j] <= bounds[3][j] &&
                bounds[0][j] <= bounds[1][j];
    for (int i = 0; i < loaded; i++)
        PG_FREE_IF_COPY(vectors[i], i);
    PG_RETURN_BOOL(valid);
}
