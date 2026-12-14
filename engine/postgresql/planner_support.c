#include "postgres.h"

#include "access/detoast.h"
#include "catalog/pg_type_d.h"
#include "fmgr.h"
#include "nodes/nodeFuncs.h"
#include "nodes/supportnodes.h"
#include "optimizer/optimizer.h"
#include "utils/array.h"

PG_FUNCTION_INFO_V1(phydb_batch_support);

typedef struct BatchEstimate
{
    int variables;
    int labels;
    int edges;
    int rows;
    bool historical;
} BatchEstimate;

static int
constant_count(Node *arg, int limit)
{
    Const *constant;
    ArrayType *array;
    ArrayType *header = NULL;
    int count = -1;

    if (!IsA(arg, Const))
        return -1;
    constant = castNode(Const, arg);
    if (constant->constisnull || constant->consttype != INT8ARRAYOID ||
        toast_raw_datum_size(constant->constvalue) > ARR_OVERHEAD_NONULLS(1) + limit * sizeof(int64))
        return -1;

    array = (ArrayType *) DatumGetPointer(constant->constvalue);
    if (VARATT_IS_EXTENDED(array))
    {
        /* Only ndim, dataoffset, elemtype, first dimension and lower bound. */
        header = (ArrayType *) PG_DETOAST_DATUM_SLICE(constant->constvalue, 0,
                    sizeof(ArrayType) - VARHDRSZ + 2 * sizeof(int));
        array = header;
    }
    if (ARR_NDIM(array) == 0)
        count = 0;
    else if (ARR_NDIM(array) == 1 && ARR_LBOUND(array)[0] == 1 && !ARR_HASNULL(array))
        count = ARR_DIMS(array)[0];
    if (header)
        pfree(header);
    return count <= limit ? count : -1;
}

static BatchEstimate
estimate_batch(Node *node)
{
    BatchEstimate estimate = {16, 256, 24, 9, false};
    List *args = castNode(FuncExpr, node)->args;
    int variables = -1;
    int lower;
    int upper;

    if (list_length(args) == 9)
    {
        int labels = constant_count(list_nth(args, 1), 60000);
        int edges = constant_count(list_nth(args, 3), 4 * (1024 * 1023 / 2));

        variables = constant_count(list_nth(args, 4), 1024);
        if (variables > 0)
            estimate.variables = variables;
        if (labels > 0)
            estimate.labels = labels;
        estimate.variables = Min(estimate.variables, estimate.labels);
        if (edges >= 0 && edges % 4 == 0)
            estimate.edges = edges / 4;
        lower = constant_count(list_nth(args, 6), 65536);
        upper = constant_count(list_nth(args, 7), 65536);
    }
    else
    {
        estimate.historical = true;
        lower = constant_count(list_nth(args, 2), 65536);
        upper = constant_count(list_nth(args, 3), 65536);
    }

    if (lower == 0 && upper == 0)
        estimate.rows = 1;
    else if (variables > 0 && lower >= 0 && lower == upper &&
             lower % variables == 0 && lower / variables <= 64)
        estimate.rows = 1 + lower / variables;
    return estimate;
}

Datum
phydb_batch_support(PG_FUNCTION_ARGS)
{
    Node *request = (Node *) PG_GETARG_POINTER(0);
    Node *invocation;
    BatchEstimate estimate;

    if (IsA(request, SupportRequestRows))
        invocation = castNode(SupportRequestRows, request)->node;
    else if (IsA(request, SupportRequestCost))
        invocation = castNode(SupportRequestCost, request)->node;
    else
        PG_RETURN_POINTER(NULL);

    if (invocation == NULL || !IsA(invocation, FuncExpr) ||
        (list_length(castNode(FuncExpr, invocation)->args) != 9 &&
         list_length(castNode(FuncExpr, invocation)->args) != 5))
        PG_RETURN_POINTER(NULL);

    estimate = estimate_batch(invocation);
    if (IsA(request, SupportRequestRows))
    {
        castNode(SupportRequestRows, request)->rows = estimate.rows;
    }
    else
    {
        SupportRequestCost *cost = castNode(SupportRequestCost, request);
        double labels_per_variable = Max(1.0, (double) estimate.labels / estimate.variables);
        double model_work = 32 + 3 * estimate.labels + 4 * estimate.edges;
        double per_box = 64 + 8 * estimate.variables + 3 * estimate.labels +
            estimate.edges * (16 + 8 * labels_per_variable);

        if (estimate.historical)
            model_work += 4 * estimate.labels;

        /* Function Scan materializes all rows before returning the first. */
        cost->startup = cpu_operator_cost * (model_work + estimate.rows * per_box);
        cost->per_tuple = 0;
    }
    PG_RETURN_POINTER(request);
}
