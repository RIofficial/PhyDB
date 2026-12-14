#ifndef PHYDB77_H
#define PHYDB77_H
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
/* offsets length n+1, x/f length k, edges length 4*m (i,j,D,lambda), bounds n each (zero based).
 * Return 0 finite, 1 infeasible, -1 malformed, -2 resource/solver error.
 * solve output [q, witness indices (n), arc flows (A)], used=0 for infeasible.
 * A caller provides capacity; query bound is fixed by maximum supported arc count.
 */
#define P77_MAX_K 30000
#define P77_MAX_ARCS 500000
#define P77_MAX_N 16
#define P77_MAX_PROOF (P77_MAX_ARCS+P77_MAX_N+1)
int p77_solve(int n,int k,int m,const int64_t*off,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*lo,const int64_t*hi,int64_t*out,int cap,int*used);
int p77_verify(int n,int k,int m,const int64_t*off,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*lo,const int64_t*hi,const int64_t*proof,int len);
#ifdef __cplusplus
}
#endif
#endif
