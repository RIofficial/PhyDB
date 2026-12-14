#pragma once
#include "core84.h"
#include "kernel81.h"
inline bool p84_span_internal(p84_span s,size_t n){return s.count==n&&(s.data||n==0);}
inline bool p84_shape_internal(const p84_query*q){return q&&q->n>=1&&q->n<=P81_MAX_N&&q->k>=q->n&&q->k<=P81_MAX_K&&q->m>=0&&q->m<=q->n*(q->n-1)/2&&p84_span_internal(q->offsets,size_t(q->n)+1)&&p84_span_internal(q->labels,q->k)&&p84_span_internal(q->costs,q->k)&&p84_span_internal(q->edges,size_t(q->m)*4)&&p84_span_internal(q->lower,q->n)&&p84_span_internal(q->upper,q->n);}
