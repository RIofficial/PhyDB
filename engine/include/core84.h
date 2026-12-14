#pragma once
#include "core83.h"
#include <stddef.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Sized ABI for database adapters. Lengths are int64 element counts, NOT bytes.
 * Non-null pointers must refer to valid, disjoint buffers of the specified sizes.
 * C cannot validate arbitrary pointers. All output parameters remain caller-owned.
 * Return codes same as p83_solve; p84_check returns 1 iff accepted. */
typedef struct {const int64_t* data; size_t count;} p84_span;
typedef struct {int n,k,m; p84_span offsets, labels, costs, edges, lower, upper;} p84_query;
int p84_solve(const p84_query*,int flags,int64_t*out,size_t cap,int*used);
int p84_check(const p84_query*,p84_span proof);
/* Sized publication bridge. expected is exactly 64 ASCII hex bytes (no NUL required).
 * rl/rh counts must both be nq*n. root_cap >=65, stats_count >=7.
 * No fault-injection argument in the adapter API. */
int p84_publish(void* db,const char*expected,size_t expected_len,const p84_query*,int nq,p84_span rl,p84_span rh,int flags,char*root,size_t root_cap,int64_t*stats,size_t stats_count);
/* Pinned retention audit: earliest must come from trusted external metadata;
 * -1 for an empty database. Same read transaction as content audit. */
int p84_audit_retained(void* db,const char*expected,size_t root_len,int64_t expected_earliest,const unsigned char*pub,size_t pub_len,int64_t*stats,size_t stats_count);
#ifdef __cplusplus
}
#endif
