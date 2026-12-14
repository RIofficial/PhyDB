#pragma once
#include <stdint.h>
#define P81_MAX_N 1024
#define P81_MAX_K 60000
#define P81_MAX_ARCS 2000000
#define P81_MAX_PROOF (P81_MAX_ARCS+P81_MAX_N+1)
#ifdef __cplusplus
extern "C" {
#endif
int p81_flow_solve(int,int,int,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,int64_t*,int,int*);
int p81_flow_verify(int,int,int,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,int);
/* mode 0: monolithic cut; 1: component cuts; 2: component tree DP/cut.
 packet [q, n ranks, component count, (kind,len,payload)...]; [-1] infeasible.
 kind=0 raw local flow; kind=1 implicit tree DP (zero payload); kind=2 RLE flow.
 stats: components, tree components, flow components, sum flow arcs,
 max flow arcs, tree sweep work proxy, total candidate labels, largest component.
 return 0 complete packet, -1 malformed, -2 resource failure. */
int p81_solve(int,int,int,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,int,int64_t*,int,int*,int64_t*);
int p81_check(int,int,int,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,int,const int64_t*,int);
/* Weighted vertex cover planner: weights ceil(log2 restricted label count),
 returns cover flags and feasible dual weights, validates input. Planning only. */
int p81_cover(int,int,int,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,const int64_t*,int64_t*,int64_t*);
#ifdef __cplusplus
}
#endif
