#pragma once
#include "kernel79.h"
#ifdef __cplusplus
extern "C" {
#endif
#define P80_NFEATURES 12
/* Model selector only. changed is a performance hint, not a correctness premise. */
int p80_features(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*e,const int64_t*l,const int64_t*h,int has_anchor,int changed,double*out);
int p80_choose(const double*features,double alpha,double beta);
int p80_execute(int n,int k,int m,const int64_t*o,const int64_t*x,const int64_t*f,const int64_t*e,const int64_t*l,const int64_t*h,const int64_t*seed,int has_anchor,const int64_t*old,const int64_t*anchor,int changed,double alpha,double beta,int64_t*out,int cap,int*used,int64_t*stats,int*action);
#ifdef __cplusplus
}
#endif
