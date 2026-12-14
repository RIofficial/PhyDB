#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
/* Caller supplies exact array lengths per Stage81. flags bit0 transfer (store only),
 * bit1 small implicit, bit2 experimental learned plan (requires bit1).
 * Output [kind, native packet...]; kind 0 Stage81 mode 2, kind 1 Stage79.
 * Infeasible: [0,-1]. Kind 2 is reserved for stored transfer packets.
 * Use p83_result_header only after verification.
 * Return 0 success, -1 malformed, -2 resource failure. */
int p83_solve(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,int flags,int64_t*out,int cap,int*used);
int p83_check(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,const int64_t*p,int len);
/* normalized header [q,ranks...] or [-1]; caller provides n+1 slots */
int p83_result_header(int n,const int64_t*p,int len,int64_t*out);
#ifdef __cplusplus
}
#endif
