#pragma once
#include "kernel77.h"
#ifdef __cplusplus
extern "C" {
#endif
/* Proof [q, n witness ranks, vertex-cover mask, preorder trace]. Empty proof
 * denotes infeasibility. rc=3 means budget exceeded, never a certificate.
 * stats: nodes, bound leaves, infeasible leaves, exact leaves, scans, mask.
 * mask=-1 selects minimum sum ceil(log2(domain sizes)) vertex cover. */
int p79_search(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,const int64_t*seed,int mask,int budget,int64_t*out,int cap,int*used,int64_t*stats);
int p79_verify(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,const int64_t*p,int len);
#ifdef __cplusplus
}
#endif
#ifdef __cplusplus
extern "C" {
#endif
/* Unified packet: [kind, payload...] kind 0 packed flow, 1 box tree,
 * 2 trusted anchor transfer, 3 infeasible (no payload). Anchor is a trusted
 * FULL-DOMAIN optimal header for the identical model. The caller must bind
 * it to the correct historical cost array and retain its validated proof.
 * No untrusted or restricted anchor is permitted. rc=0 packet, -1 invalid,
 * -2 resource failure; never returns unverified partial search result. */
int p79_execute(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,const int64_t*seed,int budget,int has_anchor,const int64_t*old,const int64_t*anchor,int64_t*out,int cap,int*used,int64_t*stats);
int p79_check(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,int has_anchor,const int64_t*old,const int64_t*anchor,const int64_t*p,int len);
#ifdef __cplusplus
}
#endif
