#include "postgres.h"

#include "catalog/pg_type_d.h"
#include "common/sha2.h"
#include "miscadmin.h"
#include "native_history.h"

extern Datum phydb_get_cached_object(PG_FUNCTION_ARGS);
extern Datum phydb_pack83(PG_FUNCTION_ARGS);
extern Datum phydb_unpack83(PG_FUNCTION_ARGS);
extern Datum phydb_transfer83(PG_FUNCTION_ARGS);
extern Datum phydb_r16_nested(PG_FUNCTION_ARGS);

#define HASH_BYTES PG_SHA256_DIGEST_LENGTH
#define MAX_QUERIES 65
#define BUNDLE_CACHE_BYTES 16384

typedef struct
{
    int variables;
    ArrayType *offsets;
    ArrayType *labels;
    ArrayType *edges;
    ArrayType *lower;
    ArrayType *upper;
} EvidenceModel;

static void
invalid_bundle(const char *message)
{
    ereport(ERROR, (errcode(ERRCODE_DATA_CORRUPTED), errmsg_internal("%s", message)));
}

static bytea *
copy_bytes(const void *input, Size length)
{
    bytea *result = palloc(VARHDRSZ + length);

    SET_VARSIZE(result, VARHDRSZ + length);
    memcpy(VARDATA(result), input, length);
    return result;
}

static uint64
unsigned_le64(const unsigned char *input)
{
    uint64 word = 0;

    for (int i = 0; i < 8; i++)
        word |= (uint64) input[i] << (8 * i);
    return word;
}

static ArrayType *
wire_vector(const unsigned char *input, int count)
{
    bytea *copy = copy_bytes(input, 8 * count);
    ArrayType *result = DatumGetArrayTypeP(DirectFunctionCall1(phydb_unpack83,
                                                               PointerGetDatum(copy)));

    pfree(copy);
    return result;
}

static bytea *
read_object(Datum model, bytea *hash, const char *tag)
{
    bytea *type = copy_bytes(tag, 1);
    bytea *raw = DatumGetByteaP(DirectFunctionCall3(phydb_get_cached_object,
        model, PointerGetDatum(hash), PointerGetDatum(type)));

    pfree(type);
    return raw;
}

static EvidenceModel
read_model(Datum id, bytea *hash, int expected_labels)
{
    bytea *raw = read_object(id, hash, "M");
    Size size = VARSIZE_ANY_EXHDR(raw);
    const unsigned char *body = (const unsigned char *) VARDATA_ANY(raw);
    uint64 n;
    uint64 k;
    uint64 m;
    EvidenceModel model;

    if (size < 24)
        invalid_bundle("truncated format-83 model");
    n = unsigned_le64(body);
    k = unsigned_le64(body + 8);
    m = unsigned_le64(body + 16);
    if (n < 1 || n > 1024 || k < n || k > 60000 || k != expected_labels ||
        m > n * (n - 1) / 2 || size != 8 * (4 + 3 * n + k + 4 * m))
        invalid_bundle("invalid format-83 model dimensions");
    model.variables = (int) n;
    body += 24;
    model.offsets = wire_vector(body, n + 1);
    body += 8 * (n + 1);
    model.labels = wire_vector(body, k);
    body += 8 * k;
    model.edges = wire_vector(body, 4 * m);
    body += 32 * m;
    model.lower = wire_vector(body, n);
    model.upper = wire_vector(body + 8 * n, n);
    pfree(raw);
    return model;
}

static ArrayType *
checked_header(const EvidenceModel *model, ArrayType *costs, ArrayType *lower,
               ArrayType *upper, ArrayType *packet)
{
    static PGFunction verify;

    if (verify == NULL)
        verify = load_external_function("$libdir/phydb", "phydb_result_memo", true, NULL);
    return DatumGetArrayTypeP(DirectFunctionCall7(verify,
        PointerGetDatum(model->offsets), PointerGetDatum(model->labels),
        PointerGetDatum(costs), PointerGetDatum(model->edges), PointerGetDatum(lower),
        PointerGetDatum(upper), PointerGetDatum(packet)));
}

static bool
equal_vector(ArrayType *left, ArrayType *right)
{
    return VARSIZE(left) == VARSIZE(right) && memcmp(left, right, VARSIZE(left)) == 0;
}

static int64
objective(ArrayType *header)
{
    return ((int64 *) ARR_DATA_PTR(header))[0];
}

static ArrayType *
read_proof(Datum model, bytea *address)
{
    bytea *raw = read_object(model, address, "P");
    Size size = VARSIZE_ANY_EXHDR(raw);
    ArrayType *result;

    if (size < 16 || size % 8 != 0)
        invalid_bundle("invalid format-83 proof length");
    result = DatumGetArrayTypeP(DirectFunctionCall1(phydb_unpack83, PointerGetDatum(raw)));
    pfree(raw);
    return result;
}

static ArrayType *
check_transfer(const EvidenceModel *model, ArrayType *costs, ArrayType *anchor_costs,
               ArrayType *anchor_header, ArrayType *lo, ArrayType *hi, ArrayType *packet)
{
    LOCAL_FCINFO(call, 6);
    ArrayType *checked;
    Datum expected;
    Datum fields[] = {PointerGetDatum(model->offsets), PointerGetDatum(costs),
                      PointerGetDatum(anchor_costs), PointerGetDatum(anchor_header),
                      PointerGetDatum(lo), PointerGetDatum(hi)};

    if (anchor_header == NULL)
        invalid_bundle("format-83 transfer has no checked anchor");
    InitFunctionCallInfoData(*call, NULL, 6, InvalidOid, NULL, NULL);
    for (int i = 0; i < 6; i++)
    {
        call->args[i].value = fields[i];
        call->args[i].isnull = false;
    }
    expected = phydb_transfer83(call);
    if (call->isnull || !equal_vector(packet, DatumGetArrayTypeP(expected)))
        invalid_bundle("format-83 transfer proof disagrees with checked anchor");
    checked = DatumGetArrayTypeP(expected);
    memmove(ARR_DATA_PTR(checked), ARR_DATA_PTR(checked) + sizeof(int64),
            (model->variables + 1) * sizeof(int64));
    ARR_DIMS(checked)[0]--;
    SET_VARSIZE(checked, VARSIZE(checked) - sizeof(int64));
    return checked;
}

static void
add_address(Datum *addresses, int *count, bytea *hash)
{
    for (int i = 0; i < *count; i++)
        if (memcmp(VARDATA(hash), VARDATA(DatumGetByteaP(addresses[i])), HASH_BYTES) == 0)
            return;
    addresses[(*count)++] = PointerGetDatum(hash);
}

/* A NULL result selects the existing verifier for a legacy cost tree. */
ArrayType *
phydb_check_compact_bundle(Datum id, const unsigned char *roots, int labels, int query,
                           ArrayType **dependencies, ArrayType **answers)
{
    Datum addresses[MAX_QUERIES + 6];
    Datum headers[MAX_QUERIES];
    int address_count = 0;
    bytea *model_hash = copy_bytes(roots, HASH_BYTES);
    bytea *cost_hash = copy_bytes(roots + HASH_BYTES, HASH_BYTES);
    bytea *bundle_hash = copy_bytes(roots + 2 * HASH_BYTES, HASH_BYTES);
    bytea *raw_costs = phydb_read_compact_cost(id, cost_hash, labels);
    ArrayType *costs;
    EvidenceModel model;
    bytea *raw_bundle;
    const unsigned char *bundle;
    const unsigned char zero[HASH_BYTES] = {0};
    Size size;
    uint64 count;
    int variables;
    Size stride;
    bytea *anchor_proof_hash = NULL;
    ArrayType *anchor_packet = NULL;
    ArrayType *anchor_costs = NULL;
    ArrayType *anchor_header = NULL;
    ArrayType *answer = NULL;
    bool anchor_has_current_costs = false;
    bool save_bundle;

    if (raw_costs == NULL)
        return NULL;
    costs = DatumGetArrayTypeP(DirectFunctionCall1(phydb_unpack83, PointerGetDatum(raw_costs)));
    pfree(raw_costs);
    model = read_model(id, model_hash, labels);
    variables = model.variables;
    stride = 16 * variables + HASH_BYTES;
    raw_bundle = read_object(id, bundle_hash, "Q");
    size = VARSIZE_ANY_EXHDR(raw_bundle);
    bundle = (const unsigned char *) VARDATA_ANY(raw_bundle);
    if (size < HASH_BYTES + 8)
        invalid_bundle("truncated format-83 query bundle");
    count = unsigned_le64(bundle + HASH_BYTES);
    if (count < 1 || count > MAX_QUERIES || size != HASH_BYTES + 8 + count * stride)
        invalid_bundle("invalid format-83 query bundle length");
    if (query < 0 || query >= (int) count)
        ereport(ERROR, (errcode(ERRCODE_INVALID_PARAMETER_VALUE),
                        errmsg("PhyDB query index is outside the bundle")));
    save_bundle = count * ((variables + 1) * 8 + 8) + 64 <= BUNDLE_CACHE_BYTES;
    add_address(addresses, &address_count, model_hash);
    add_address(addresses, &address_count, cost_hash);
    add_address(addresses, &address_count, bundle_hash);
    if (memcmp(bundle, zero, HASH_BYTES) != 0)
    {
        bytea *address = copy_bytes(bundle, HASH_BYTES);
        bytea *raw_anchor = read_object(id, address, "A");
        const unsigned char *anchor = (const unsigned char *) VARDATA_ANY(raw_anchor);
        bytea *previous_costs;

        if (VARSIZE_ANY_EXHDR(raw_anchor) != 3 * HASH_BYTES ||
            memcmp(anchor, roots, HASH_BYTES) != 0)
            invalid_bundle("invalid detached format-83 anchor model");
        add_address(addresses, &address_count, address);
        address = copy_bytes(anchor + HASH_BYTES, HASH_BYTES);
        add_address(addresses, &address_count, address);
        anchor_has_current_costs = memcmp(anchor + HASH_BYTES, roots + HASH_BYTES, HASH_BYTES) == 0;
        if (anchor_has_current_costs)
            anchor_costs = costs;
        else
        {
            previous_costs = phydb_read_compact_cost(id, address, labels);
            if (previous_costs == NULL)
                return NULL;
            anchor_costs = DatumGetArrayTypeP(DirectFunctionCall1(phydb_unpack83,
                                                    PointerGetDatum(previous_costs)));
            pfree(previous_costs);
        }
        anchor_proof_hash = copy_bytes(anchor + 2 * HASH_BYTES, HASH_BYTES);
        pfree(raw_anchor);
        add_address(addresses, &address_count, anchor_proof_hash);
        anchor_packet = read_proof(id, anchor_proof_hash);
        anchor_header = checked_header(&model, anchor_costs, model.lower, model.upper, anchor_packet);
        if (objective(anchor_header) < 0)
            invalid_bundle("detached anchor lacks a feasible global proof");
    }
    for (int i = 0; i < (int) count; i++)
    {
        const unsigned char *entry = bundle + HASH_BYTES + 8 + i * stride;
        ArrayType *lo = wire_vector(entry, variables);
        ArrayType *hi = wire_vector(entry + 8 * variables, variables);
        bytea *hash = copy_bytes(entry + 16 * variables, HASH_BYTES);
        bool anchor_proof = anchor_proof_hash != NULL &&
            memcmp(VARDATA(hash), VARDATA(anchor_proof_hash), HASH_BYTES) == 0;
        bool base_box = equal_vector(lo, model.lower) && equal_vector(hi, model.upper);
        ArrayType *packet;
        ArrayType *header;
        bool transfer;

        CHECK_FOR_INTERRUPTS();
        if (!DatumGetBool(DirectFunctionCall5(phydb_r16_nested,
                PointerGetDatum(lo), PointerGetDatum(hi), PointerGetDatum(model.lower),
                PointerGetDatum(model.upper), Int32GetDatum(variables))) || (i == 0 && !base_box))
            invalid_bundle("invalid bounds in format-83 bundle");
        add_address(addresses, &address_count, hash);
        packet = anchor_proof ? anchor_packet : read_proof(id, hash);
        transfer = objective(packet) == 2;
        if (transfer)
            header = check_transfer(&model, costs, anchor_costs, anchor_header, lo, hi, packet);
        else if (anchor_proof && anchor_has_current_costs && base_box)
            header = anchor_header;
        else
            header = checked_header(&model, costs, lo, hi, packet);
        if (i == 0 && ((objective(header) < 0 && anchor_header != NULL) ||
                       (objective(header) >= 0 && !transfer && !(anchor_has_current_costs && anchor_proof))))
            invalid_bundle("invalid binding of the global result to its format-83 anchor");
        if (save_bundle)
            headers[i] = DirectFunctionCall1(phydb_pack83, PointerGetDatum(header));
        if (i == query)
            answer = header;
        else if (header != anchor_header)
            pfree(header);
        if (packet != anchor_packet)
            pfree(packet);
        pfree(lo);
        pfree(hi);
    }
    pfree(raw_bundle);
    if (anchor_packet != NULL)
        pfree(anchor_packet);
    if (anchor_header != NULL && anchor_header != answer)
        pfree(anchor_header);
    *answers = save_bundle ? construct_array(headers, count, BYTEAOID, -1, false, TYPALIGN_INT) : NULL;
    *dependencies = construct_array(addresses, address_count, BYTEAOID, -1, false, TYPALIGN_INT);
    return answer;
}
