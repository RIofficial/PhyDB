#include "shape.h"
#include "core84.h"
#include "storage83.h"
using I=int64_t;
#include <cstring>
extern "C" int p84_publish(void*db,const char*expected,size_t expected_len,const p84_query*q,int nq,p84_span rl,p84_span rh,int flags,char*root,size_t root_cap,I*stats,size_t stats_count){if(!db||!expected||expected_len!=64||!p84_shape_internal(q)||nq<0||nq>64||!p84_span_internal(rl,size_t(nq)*q->n)||!p84_span_internal(rh,size_t(nq)*q->n)||!root||root_cap<65||!stats||stats_count<7)return -1;char exp[65];std::memcpy(exp,expected,64);exp[64]=0;return p83_publish(db,exp,q->n,q->k,q->m,q->offsets.data,q->labels.data,q->costs.data,q->edges.data,q->lower.data,q->upper.data,nq,rl.data,rh.data,flags,root,stats,0);}
