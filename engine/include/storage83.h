#pragma once
#include "core83.h"
#ifdef __cplusplus
extern "C" {
#endif
/* Separate format from Stage82. Single model per database. Handles are not thread-safe.
 * All roots are 64 lowercase hex + NUL. Caller supplies trusted expected root.
 * Every publication atomically commits global result plus nq restricted queries.
 * Bounds arrays rl/rh are nq*n ranks, each box nested inside model l/h.
 * flags: 1 transfer, 2 small implicit, 4 experimental AI (requires 2); recommended default 1.
 * stats: total queries, transfer count, Stage79 self-contained, Stage81 self-contained,
 * infeasible count, total raw proof bytes (per-query, before dedup), anchor validation count.
 * crash 0 normal, 1/2/3 test-only process exit at defined commit stages. */
void* p83_open(const char*,int compress,int layout);
void p83_close(void*);
const char* p83_error(void);
int p83_head(void*,int64_t*,char*);
int p83_publish(void*,const char*,int,int,int,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,int,const int64_t*,const int64_t*,int,char*,int64_t*,int);
/* Read+audit the retained version's bundle, output normalized header [q,ranks...] or [-1]. */
int p83_result_at(void*,const char*,int,int64_t*,int,int*);
/* Read-only arbitrary nested query on authenticated historical snapshot; returns self-contained packet. */
int p83_query_at(void*,const char*,const int64_t*,const int64_t*,int n,int flags,int64_t*,int,int*);
/* Export authenticated canonical model+cost bytes: LE64 model length, LE64 cost
 * length, model (n,k,m,offsets,labels,edges,base lo,base hi), costs. NULL out sizes.
 * Historical root must be trusted by caller; this is not a standalone Merkle proof. */
int p83_export_model_cost(void*,const char*,unsigned char*,int,int*);
int p83_audit(void*,const char*,const unsigned char*,int64_t*);
/* Signed message ASCII PHYDB83-CKPT + LE64 version + 32 raw root + LE64 window. */
int p83_prune(void*,const char*,int,const unsigned char*,const unsigned char*,int);
int p83_cost_proof(void*,const char*,int,unsigned char*,int,int*);
int p83_stats(void*,int64_t*);
int p83_cow_stats(void*,int64_t*);
#ifdef __cplusplus
}
#endif
