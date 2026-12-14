#include "postgres.h"

#include "access/detoast.h"
#include "access/htup_details.h"
#include "catalog/pg_type_d.h"
#include "common/cryptohash.h"
#include "common/sha2.h"
#include "fmgr.h"
#include "funcapi.h"
#include "miscadmin.h"
#include "utils/array.h"
#include "utils/memutils.h"
#include "utils/tuplestore.h"

#include "core_bridge.h"

PG_MODULE_MAGIC;
PG_FUNCTION_INFO_V1(phydb_solve);
PG_FUNCTION_INFO_V1(phydb_solve_with_header);
PG_FUNCTION_INFO_V1(phydb_solve_with_header_memo);
PG_FUNCTION_INFO_V1(phydb_verify);
PG_FUNCTION_INFO_V1(phydb_result);
PG_FUNCTION_INFO_V1(phydb_result_memo);
PG_FUNCTION_INFO_V1(phydb_solve_batch);

#ifdef PHYDB_R05
#include "r05_control.h"
#include <limits.h>
#include "utils/guc.h"
#include "portability/instr_time.h"

static int phydb_max_work_ticks = 0;
static bool phydb_trace_native = false;
void _PG_init(void);
void
_PG_init(void)
{
    DefineCustomIntVariable("phydb.max_work_ticks", "Per native call instrumented loop-check quota; 0 is unlimited.",
                            NULL, &phydb_max_work_ticks, 0, 0, INT_MAX,
                            PGC_USERSET, 0, NULL, NULL, NULL);
    DefineCustomBoolVariable("phydb.trace_native", "Log per-call native time and cooperative control statistics.",
                             NULL, &phydb_trace_native, false, PGC_USERSET, 0, NULL, NULL, NULL);
}
/* Read signal flags only. NEVER call CHECK_FOR_INTERRUPTS or ereport here:
 * C++ RAII frames are still live. The native control wrapper unwinds first. */
static int
r05_cancel(void *unused)
{
    (void) unused;
    return ProcDiePending || (QueryCancelPending && QueryCancelHoldoffCount == 0);
}
static void
r05_trace(const char *op, int status, phydb_r05_stats *st, instr_time start)
{
    instr_time end;
    if (!phydb_trace_native)
        return;
    INSTR_TIME_SET_CURRENT(end);
    INSTR_TIME_SUBTRACT(end, start);
    elog(LOG, "phydb R05 op=%s pid=%d status=%d ticks=%llu polls=%llu reason=%d native_ms=%.3f",
         op, MyProcPid, status, (unsigned long long) st->ticks,
         (unsigned long long) st->polls, st->reason, INSTR_TIME_GET_MILLISEC(end));
}
static void
r05_status(int status)
{
    /* Only after the native call returned: PostgreSQL may now ERROR/longjmp. */
    CHECK_FOR_INTERRUPTS();
    if (status == -4)
        ereport(ERROR, (errcode(ERRCODE_QUERY_CANCELED), errmsg("PhyDB cooperative native cancellation")));
    if (status == -5)
        ereport(ERROR, (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED), errmsg("PhyDB native work quota exhausted")));
}
#endif

/* Frozen sized ABI limits, documented in docs/ABI.md. */
#define PHYDB_MAX_N 1024
#define PHYDB_MAX_K 60000
#define PHYDB_MAX_PACKET 4194304
#define PHYDB_MAX_RESTRICTIONS 64

static p84_span
read_array(FunctionCallInfo fcinfo, int arg, Size limit, const char *name)
{
    ArrayType *array;
    p84_span span = {NULL, 0};
    int64_t *values;

    if (PG_ARGISNULL(arg))
        ereport(ERROR,
                (errcode(ERRCODE_NULL_VALUE_NOT_ALLOWED),
                 errmsg("PhyDB %s must not be NULL", name)));

    /* Inspect the raw size before expanding a compressed or external array. */
    if (toast_raw_datum_size(PG_GETARG_DATUM(arg)) >
        ARR_OVERHEAD_WITHNULLS(MAXDIM, limit) + limit * sizeof(int64_t))
        ereport(ERROR,
                (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                 errmsg("PhyDB %s exceeds the limit of %zu elements", name, limit)));

    array = PG_GETARG_ARRAYTYPE_P(arg);
    if (ARR_ELEMTYPE(array) != INT8OID || ARR_NDIM(array) > 1 ||
        (ARR_NDIM(array) == 1 && ARR_LBOUND(array)[0] != 1))
        ereport(ERROR,
                (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                 errmsg("PhyDB %s must be a one-dimensional bigint array with lower bound 1", name)));

    if (ARR_NDIM(array) == 1)
        span.count = ARR_DIMS(array)[0];
    if (span.count > limit)
        ereport(ERROR,
                (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                 errmsg("PhyDB %s exceeds the limit of %zu elements", name, limit)));
    if (array_contains_nulls(array))
        ereport(ERROR,
                (errcode(ERRCODE_NULL_VALUE_NOT_ALLOWED),
                 errmsg("PhyDB %s must not contain NULL elements", name)));

    if (span.count != 0)
    {
        /* Null-free fixed-width int8 arrays store contiguous native int64s. */
        Size bytes = span.count * sizeof(int64_t);

        values = palloc(bytes);
        memcpy(values, ARR_DATA_PTR(array), bytes);
        span.data = values;
    }
    PG_FREE_IF_COPY(array, arg);
    return span;
}

static p84_query
read_query(FunctionCallInfo fcinfo)
{
    p84_query query = {0};
    const int64_t *offsets;
    bits8 *seen;
    Size edge_limit;

    query.lower = read_array(fcinfo, 4, PHYDB_MAX_N, "lower_ranks");
    query.n = (int) query.lower.count;
    if (query.n == 0)
        ereport(ERROR,
                (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                 errmsg("PhyDB requires at least one physical variable")));

    edge_limit = (Size) query.n * (query.n - 1) / 2;
    query.offsets = read_array(fcinfo, 0, PHYDB_MAX_N + 1, "offsets");
    query.labels = read_array(fcinfo, 1, PHYDB_MAX_K, "labels");
    query.costs = read_array(fcinfo, 2, PHYDB_MAX_K, "costs");
    query.edges = read_array(fcinfo, 3, edge_limit * 4, "edges");
    query.upper = read_array(fcinfo, 5, PHYDB_MAX_N, "upper_ranks");
    query.k = (int) query.labels.count;
    query.m = (int) (query.edges.count / 4);

    if (query.offsets.count != (Size) query.n + 1 ||
        query.k < query.n || query.costs.count != query.labels.count ||
        query.edges.count % 4 != 0 || query.upper.count != query.lower.count)
        ereport(ERROR,
                (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                 errmsg("PhyDB array lengths do not match the model dimensions")));

    offsets = query.offsets.data;
    if (offsets[0] != 0 || offsets[query.n] != query.k)
        ereport(ERROR,
                (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                 errmsg("PhyDB offsets must start at zero and end at the label count")));

    for (int i = 0; i < query.n; i++)
    {
        int64_t start = offsets[i];
        int64_t end = offsets[i + 1];

        if (start < 0 || start >= end || end > query.k ||
            query.lower.data[i] < 0 || query.upper.data[i] < query.lower.data[i] ||
            query.upper.data[i] >= end - start)
            ereport(ERROR,
                    (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                     errmsg("PhyDB offsets or rank bounds are invalid at variable %d", i)));

        for (int j = (int) start; j < end; j++)
        {
            int64_t label = query.labels.data[j];
            int64_t cost = query.costs.data[j];

            if (label < -4000000000LL || label > 4000000000LL ||
                (j > start && label <= query.labels.data[j - 1]) ||
                cost < 0 || cost > 100000000000LL)
                ereport(ERROR,
                        (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                         errmsg("PhyDB label or cost is invalid at flat index %d", j)));
        }
    }

    if (query.m == 0)
        return query;

    seen = palloc0(((Size) query.n * query.n + 7) / 8);
    for (int i = 0; i < query.m; i++)
    {
        const int64_t *edge = query.edges.data + i * 4;
        Size index;
        bits8 mask;

        if (edge[0] < 0 || edge[0] >= edge[1] || edge[1] >= query.n ||
            edge[2] < 0 || edge[2] > 8000000000LL ||
            edge[3] < 0 || edge[3] > 1000000)
            ereport(ERROR,
                    (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                     errmsg("PhyDB endpoints, distance or weight are invalid at edge %d", i)));

        index = (Size) edge[0] * query.n + (Size) edge[1];
        mask = (bits8) (1U << (index % 8));
        if (seen[index / 8] & mask)
            ereport(ERROR,
                    (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                     errmsg("PhyDB edge %d duplicates an earlier endpoint pair", i)));
        seen[index / 8] |= mask;
    }
    pfree(seen);
    return query;
}

static void
release_query(const p84_query *query)
{
    pfree((void *) query->offsets.data);
    pfree((void *) query->labels.data);
    pfree((void *) query->costs.data);
    if (query->edges.data)
        pfree((void *) query->edges.data);
    pfree((void *) query->lower.data);
    pfree((void *) query->upper.data);
}

static ArrayType *
make_array(const int64_t *values, int count)
{
    Size bytes = count * sizeof(int64_t);
    Size total = ARR_OVERHEAD_NONULLS(1) + bytes;
    ArrayType *result = palloc0(total);

    SET_VARSIZE(result, total);
    ARR_NDIM(result) = 1;
    ARR_ELEMTYPE(result) = INT8OID;
    ARR_DIMS(result)[0] = count;
    ARR_LBOUND(result)[0] = 1;
    memcpy(ARR_DATA_PTR(result), values, bytes);
    return result;
}

static int
solve_checked(const p84_query *query, int flags, int64_t *packet, int64_t *header)
{
    int used = 0;
    int status;

    CHECK_FOR_INTERRUPTS();
#ifdef PHYDB_R05
    {
        phydb_r05_stats st;
        instr_time start;
        INSTR_TIME_SET_CURRENT(start);
        status = phydb_r05_solve(query, flags, packet, PHYDB_MAX_PACKET, &used,
                                 r05_cancel, NULL, (uint64_t) phydb_max_work_ticks, &st);
        r05_trace("solve", status, &st, start);
        r05_status(status);
        if (status == 0 && (used < 2 || used > PHYDB_MAX_PACKET ||
                            (header && p83_result_header(query->n, packet, used, header) != 0)))
            status = -3;
    }
#else
    status = phydb_core_solve(query, flags, packet, PHYDB_MAX_PACKET, &used, header);
    CHECK_FOR_INTERRUPTS();
#endif

    if (status == -1)
        ereport(ERROR,
                (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                 errmsg("PhyDB native solver rejected the model")));
    if (status == -2)
        ereport(ERROR,
                (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                 errmsg("PhyDB native solver could not complete exact execution within its resource limits")));
    if (status != 0)
        elog(ERROR, "PhyDB native solver returned an invalid checked result");
    return used;
}

Datum
phydb_solve(PG_FUNCTION_ARGS)
{
    p84_query query = read_query(fcinfo);
    int64_t *packet = palloc(PHYDB_MAX_PACKET * sizeof(int64_t));
    int used = solve_checked(&query, 0, packet, NULL);
    ArrayType *result;

    release_query(&query);
    result = make_array(packet, used);
    pfree(packet);
    PG_RETURN_ARRAYTYPE_P(result);
}

/* Private SQL entry for publishing a packet already checked by p84_solve. */
Datum
phydb_solve_with_header(PG_FUNCTION_ARGS)
{
    TupleDesc descriptor;
    p84_query query;
    int64_t header[PHYDB_MAX_N + 1];
    int64_t *packet;
    int used;
    Datum fields[2];
    bool is_null[2] = {false, false};

    if (get_call_result_type(fcinfo, NULL, &descriptor) != TYPEFUNC_COMPOSITE)
        elog(ERROR, "PhyDB checked solve requires two output columns");
    descriptor = BlessTupleDesc(descriptor);
    query = read_query(fcinfo);
    packet = palloc(PHYDB_MAX_PACKET * sizeof(int64_t));
    used = solve_checked(&query, 0, packet, header);
    fields[0] = PointerGetDatum(make_array(packet, used));
    fields[1] = PointerGetDatum(make_array(header, header[0] < 0 ? 1 : query.n + 1));
    pfree(packet);
    release_query(&query);
    PG_RETURN_DATUM(HeapTupleGetDatum(heap_form_tuple(descriptor, fields, is_null)));
}


static bool
verify_packet(FunctionCallInfo fcinfo, int64_t *header, int *variables)
{
    p84_query query = read_query(fcinfo);
    p84_span packet = read_array(fcinfo, 6, PHYDB_MAX_PACKET, "packet");
    int status;

    CHECK_FOR_INTERRUPTS();
#ifdef PHYDB_R05
    {
        phydb_r05_stats st;
        instr_time start;
        INSTR_TIME_SET_CURRENT(start);
        status = phydb_r05_check(&query, packet, r05_cancel, NULL,
                                 (uint64_t) phydb_max_work_ticks, &st);
        r05_trace("verify", status, &st, start);
        r05_status(status);
        if (status == 1 && header && p83_result_header(query.n, packet.data,
                                                       (int) packet.count, header) != 0)
            status = -2;
    }
#else
    status = phydb_core_verify(&query, packet, header);
    CHECK_FOR_INTERRUPTS();
#endif
    release_query(&query);
    if (packet.data)
        pfree((void *) packet.data);

    if (status < 0)
        elog(ERROR, "PhyDB native verifier or verified header decoder failed");
    if (variables)
        *variables = query.n;
    return status == 1;
}

Datum
phydb_verify(PG_FUNCTION_ARGS)
{
    PG_RETURN_BOOL(verify_packet(fcinfo, NULL, NULL));
}

Datum
phydb_result(PG_FUNCTION_ARGS)
{
    int64_t header[PHYDB_MAX_N + 1];
    int variables;

    if (!verify_packet(fcinfo, header, &variables))
        ereport(ERROR,
                (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                 errmsg("PhyDB certificate verification failed")));
    PG_RETURN_ARRAYTYPE_P(make_array(header, header[0] == -1 ? 1 : variables + 1));
}

#ifndef PHYDB_R05
#define PHYDB_MEMO_SLOTS 64
#define PHYDB_MEMO_BYTES (2 * 1024 * 1024)

typedef struct
{
    unsigned char digest[PG_SHA256_DIGEST_LENGTH];
    int count;
    int64 header[PHYDB_MAX_N + 1];
} PhyDBMemoEntry;

/*
 * The key covers the complete flat representation of every input array.
 * Only mathematical verification is cached. The caller still decodes and
 * authenticates the referenced objects and validates its own external root.
 * Backends have separate caches and no entries share allocated SQL memory.
 */
static PhyDBMemoEntry verify_memo[PHYDB_MEMO_SLOTS];

static bool
memo_key(FunctionCallInfo fcinfo, int inputs, unsigned char *digest)
{
    Size total_size = 0;
    pg_cryptohash_ctx *hash;
    bool ok;

    for (int i = 0; i < inputs; i++)
    {
        if (PG_ARGISNULL(i))
            return false;
        total_size += toast_raw_datum_size(PG_GETARG_DATUM(i));
        if (total_size > PHYDB_MEMO_BYTES)
            return false;
    }
    hash = pg_cryptohash_create(PG_SHA256);
    if (hash == NULL)
        return false;
    ok = pg_cryptohash_init(hash) == 0;
    for (int i = 0; ok && i < inputs; i++)
    {
        ArrayType *array = PG_GETARG_ARRAYTYPE_P(i);

        ok = pg_cryptohash_update(hash, (const uint8 *) array, VARSIZE(array)) == 0;
        PG_FREE_IF_COPY(array, i);
    }
    if (ok)
        ok = pg_cryptohash_final(hash, digest, PG_SHA256_DIGEST_LENGTH) == 0;
    pg_cryptohash_free(hash);
    return ok;
}
#endif

Datum
phydb_solve_with_header_memo(PG_FUNCTION_ARGS)
{
#ifdef PHYDB_R05
    return phydb_solve_with_header(fcinfo);
#else
    /* Only keep packets produced and checked by the frozen solver. */
    static struct
    {
        unsigned char digest[PG_SHA256_DIGEST_LENGTH];
        ArrayType *packet;
        Size header_offset;
    } cache[64];
    unsigned char digest[PG_SHA256_DIGEST_LENGTH];
    int index;

    CHECK_FOR_INTERRUPTS();
    if (!memo_key(fcinfo, 6, digest))
        return phydb_solve_with_header(fcinfo);
    index = digest[0] % lengthof(cache);
    if (cache[index].packet != NULL &&
        memcmp(cache[index].digest, digest, sizeof(digest)) == 0)
    {
        TupleDesc descriptor;
        Datum values[2];
        bool nulls[2] = {false, false};

        if (get_call_result_type(fcinfo, NULL, &descriptor) != TYPEFUNC_COMPOSITE)
            elog(ERROR, "PhyDB checked solve requires two output columns");
        values[0] = PointerGetDatum(cache[index].packet);
        values[1] = PointerGetDatum((char *) cache[index].packet + cache[index].header_offset);
        PG_RETURN_DATUM(HeapTupleGetDatum(heap_form_tuple(BlessTupleDesc(descriptor), values, nulls)));
    }
    else
    {
        Datum checked = phydb_solve_with_header(fcinfo);
        HeapTupleHeader tuple = DatumGetHeapTupleHeader(checked);
        bool isnull;
        ArrayType *packet = DatumGetArrayTypeP(GetAttributeByNum(tuple, 1, &isnull));
        ArrayType *header = DatumGetArrayTypeP(GetAttributeByNum(tuple, 2, &isnull));
        Size offset = MAXALIGN(VARSIZE(packet));
        Size size = offset + VARSIZE(header);

        if (size <= 64 * 1024)
        {
            ArrayType *saved = MemoryContextAlloc(TopMemoryContext, size);

            memcpy(saved, packet, VARSIZE(packet));
            memcpy((char *) saved + offset, header, VARSIZE(header));
            if (cache[index].packet != NULL)
                pfree(cache[index].packet);
            memcpy(cache[index].digest, digest, sizeof(digest));
            cache[index].packet = saved;
            cache[index].header_offset = offset;
        }
        return checked;
    }
#endif
}

Datum
phydb_result_memo(PG_FUNCTION_ARGS)
{
#ifdef PHYDB_R05
    /* The instrumented build must count and poll every native verification. */
    return phydb_result(fcinfo);
#else
    unsigned char digest[PG_SHA256_DIGEST_LENGTH];
    PhyDBMemoEntry *entry;
    int variables;
    int64 header[PHYDB_MAX_N + 1];

    CHECK_FOR_INTERRUPTS();
    if (!memo_key(fcinfo, 7, digest))
        return phydb_result(fcinfo);
    entry = &verify_memo[digest[0] % PHYDB_MEMO_SLOTS];
    if (entry->count == 0 || memcmp(entry->digest, digest, sizeof(digest)) != 0)
    {
        if (!verify_packet(fcinfo, header, &variables))
            ereport(ERROR,
                    (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                     errmsg("PhyDB certificate verification failed")));
        entry->count = header[0] == -1 ? 1 : variables + 1;
        memcpy(entry->digest, digest, sizeof(digest));
        memcpy(entry->header, header, entry->count * sizeof(int64));
    }
    PG_RETURN_ARRAYTYPE_P(make_array(entry->header, entry->count));
#endif
}


static int
read_strategy(FunctionCallInfo fcinfo)
{
    text *value;
    const char *name;
    int length;
    int flags;

    if (PG_ARGISNULL(8))
        ereport(ERROR, (errcode(ERRCODE_NULL_VALUE_NOT_ALLOWED),
                        errmsg("PhyDB strategy must not be NULL")));
    value = PG_GETARG_TEXT_PP(8);
    name = VARDATA_ANY(value);
    length = VARSIZE_ANY_EXHDR(value);
    if (length == 13 && memcmp(name, "deterministic", 13) == 0)
        flags = 0;
    else if (length == 5 && memcmp(name, "small", 5) == 0)
        flags = 2;
    else if (length == 7 && memcmp(name, "learned", 7) == 0)
        flags = 6;
    else
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("PhyDB strategy must be deterministic, small or learned")));
    PG_FREE_IF_COPY(value, 8);
    return flags;
}

Datum
phydb_solve_batch(PG_FUNCTION_ARGS)
{
    p84_query base = read_query(fcinfo);
    Size limit = (Size) base.n * PHYDB_MAX_RESTRICTIONS;
    p84_span lower = read_array(fcinfo, 6, limit, "restricted_lower");
    p84_span upper = read_array(fcinfo, 7, limit, "restricted_upper");
    int flags = read_strategy(fcinfo);
    int restrictions;
    ReturnSetInfo *result;
    int64_t *packet;
    int64_t header[PHYDB_MAX_N + 1];

    if (lower.count != upper.count || lower.count % base.n != 0)
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("PhyDB restriction lengths do not match the model dimensions")));
    restrictions = (int) (lower.count / base.n);
    for (int i = 0; i < restrictions; i++)
    {
        for (int j = 0; j < base.n; j++)
        {
            Size offset = (Size) i * base.n + j;

            if (lower.data[offset] < base.lower.data[j] ||
                upper.data[offset] > base.upper.data[j] || lower.data[offset] > upper.data[offset])
                ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                                errmsg("PhyDB restriction %d exceeds the base box at variable %d", i + 1, j)));
        }
    }

    InitMaterializedSRF(fcinfo, MAT_SRF_USE_EXPECTED_DESC);
    result = (ReturnSetInfo *) fcinfo->resultinfo;
    packet = palloc(PHYDB_MAX_PACKET * sizeof(int64_t));
    for (int i = 0; i <= restrictions; i++)
    {
        p84_query query = base;
        Datum values[5];
        bool nulls[5] = {false};
        bool feasible;
        int used;
        ArrayType *proof;
        ArrayType *ranks = NULL;

        if (i != 0)
        {
            query.lower.data = lower.data + (Size) (i - 1) * base.n;
            query.upper.data = upper.data + (Size) (i - 1) * base.n;
        }
        used = solve_checked(&query, flags, packet, header);
        feasible = header[0] >= 0;
        proof = make_array(packet, used);
        if (feasible)
            ranks = make_array(header + 1, query.n);

        values[0] = Int32GetDatum(i);
        values[1] = BoolGetDatum(feasible);
        values[2] = feasible ? Int64GetDatum(header[0]) : (Datum) 0;
        values[3] = PointerGetDatum(ranks);
        values[4] = PointerGetDatum(proof);
        nulls[2] = nulls[3] = !feasible;
        tuplestore_putvalues(result->setResult, result->setDesc, values, nulls);
        if (ranks)
            pfree(ranks);
        pfree(proof);
    }
    pfree(packet);
    if (lower.data)
        pfree((void *) lower.data);
    if (upper.data)
        pfree((void *) upper.data);
    release_query(&base);
    PG_RETURN_NULL();
}

#ifdef PHYDB_R12
PG_FUNCTION_INFO_V1(phydb_dp_solve);
PG_FUNCTION_INFO_V1(phydb_dp_certified);
PG_FUNCTION_INFO_V1(phydb_dp_verify);
extern int phydb_r12_solve(const p84_query *query, int64_t *result);
extern int phydb_r12_check(const p84_query *query, p84_span result);

static void
check_dp_status(int status)
{
    if (status == -1)
        ereport(ERROR,
                (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                 errmsg("PhyDB R12 requires an indexed path or ring")));
    if (status == -2)
        ereport(ERROR,
                (errcode(ERRCODE_PROGRAM_LIMIT_EXCEEDED),
                 errmsg("PhyDB R12 could not complete within its exact verification budget")));
}

static Datum
dp_solve(FunctionCallInfo fcinfo, bool certify)
{
    p84_query query = read_query(fcinfo);
    int64_t result[PHYDB_MAX_N + 1];
    int status;

    CHECK_FOR_INTERRUPTS();
    status = phydb_r12_solve(&query, result);
    if (certify && status == 0)
    {
        p84_span witness = {result, result[0] < 0 ? 1 : (Size) query.n + 1};
        int checked = phydb_r12_check(&query, witness);

        if (checked == 0)
            elog(ERROR, "PhyDB R12 rejected its own exact result");
        if (checked < 0)
            status = checked;
    }
    release_query(&query);
    CHECK_FOR_INTERRUPTS();
    check_dp_status(status);
    PG_RETURN_ARRAYTYPE_P(make_array(result, result[0] < 0 ? 1 : query.n + 1));
}

Datum
phydb_dp_solve(PG_FUNCTION_ARGS)
{
    return dp_solve(fcinfo, false);
}

Datum
phydb_dp_certified(PG_FUNCTION_ARGS)
{
    return dp_solve(fcinfo, true);
}

Datum
phydb_dp_verify(PG_FUNCTION_ARGS)
{
    p84_query query = read_query(fcinfo);
    p84_span answer = read_array(fcinfo, 6, (Size) query.n + 1, "R12 witness");
    int status;

    CHECK_FOR_INTERRUPTS();
    status = phydb_r12_check(&query, answer);
    release_query(&query);
    if (answer.data)
        pfree((void *) answer.data);
    CHECK_FOR_INTERRUPTS();
    check_dp_status(status);
    PG_RETURN_BOOL(status == 1);
}
#endif
