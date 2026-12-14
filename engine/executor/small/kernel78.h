#pragma once
#include "kernel77.h"
#ifdef __cplusplus
extern "C" {
#endif
#define P78_MAX_PROOF (P77_MAX_PROOF+4)
/* anchor = [q,z...] certified independently for full domain. Returns 0 success,
 * 1 not closed, -1 malformed; no graph construction. Restriction b is nested. */
int p78_transfer(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,const int64_t*old,const int64_t*anchor,int64_t*out);
/* Self-contained packed full proof: [tag=0 or 1, q,z..., arc_count, payload].
 * tag 0 raw flows, tag 1 (positive run length, value) pairs. */
int p78_pack(int n,const int64_t*p,int len,int64_t*out,int cap,int*used);
int p78_unpack(int n,const int64_t*p,int len,int64_t*out,int cap,int*used);
#ifdef __cplusplus
}
#endif
