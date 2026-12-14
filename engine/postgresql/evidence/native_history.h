#ifndef PHYDB_NATIVE_HISTORY_H
#define PHYDB_NATIVE_HISTORY_H

#include "fmgr.h"
#include "utils/array.h"

extern bytea *phydb_read_compact_cost(Datum model, bytea *hash, int labels);
extern ArrayType *phydb_check_compact_bundle(Datum model, const unsigned char *roots,
                                           int labels, int query, ArrayType **dependencies,
                                           ArrayType **answers);

#endif
