#include "core83.h"
#include "kernel81.h"
#include "optimizer80.h"
#include <algorithm>
using I=int64_t;
extern "C" int p83_result_header(int n,const I*p,int len,I*out){if(n<1||n>P81_MAX_N||!p||!out||len<2)return -1;if(p[0]==0||p[0]==2){if(p[1]==-1&&len==2&&p[0]==0){out[0]=-1;return 0;}if(len<n+2||p[1]<0)return -1;std::copy_n(p+1,n+1,out);return 0;}if(p[0]==1){if(len<3)return -1;if(p[1]==0){if(len<n+4)return -1;std::copy_n(p+3,n+1,out);return 0;}if(p[1]==1){if(len<n+3)return -1;std::copy_n(p+2,n+1,out);return 0;}}return -1;}
extern "C" int p83_check(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,const I*p,int len){if(n<1||n>P81_MAX_N||k<n||k>P81_MAX_K||m<0||m>n*(n-1)/2||!o||!x||!f||(!e&&m)||!l||!h||!p||len<2||len>4194304)return 0;if(p[0]==0)return p81_check(n,k,m,o,x,f,e,l,h,2,p+1,len-1);if(p[0]==1&&len>=3&&(p[1]==0||p[1]==1))return p79_check(n,k,m,o,x,f,e,l,h,0,nullptr,nullptr,p+1,len-1);return 0;}
extern "C" int p83_solve(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,int flags,I*out,int cap,int*used){if(used)*used=0;if(n<1||n>P81_MAX_N||k<n||k>P81_MAX_K||m<0||m>n*(n-1)/2||!o||!x||!f||(!e&&m)||!l||!h||!out||!used||cap<2||flags<0||flags>7||(flags&4&&!(flags&2)))return -1;I seed[16];std::fill_n(seed,16,-1);I st[8]{};int u=0;if((flags&2)&&n<=P77_MAX_N&&k<=P77_MAX_K){int action=4;int rc=(flags&4)?p80_execute(n,k,m,o,x,f,e,l,h,seed,0,nullptr,nullptr,n,1,0.00002,out+1,cap-1,&u,st,&action):p79_execute(n,k,m,o,x,f,e,l,h,seed,4096,0,nullptr,nullptr,out+1,cap-1,&u,st);if(!rc&&u>0){if(out[1]==3){out[0]=0;out[1]=-1;*used=2;if(p83_check(n,k,m,o,x,f,e,l,h,out,*used))return 0;}else{out[0]=1;*used=u+1;if(p83_check(n,k,m,o,x,f,e,l,h,out,*used))return 0;}}}*used=0;int rc=p81_solve(n,k,m,o,x,f,e,l,h,2,out+1,cap-1,&u,st);if(rc)return rc;out[0]=0;if(!p83_check(n,k,m,o,x,f,e,l,h,out,u+1))return -2;*used=u+1;return 0;}
#include "core84.h"
#include "shape.h"
extern "C" int p84_solve(const p84_query*q,int flags,I*out,size_t cap,int*used){if(used)*used=0;if(!p84_shape_internal(q)||!out||!used||cap<2||cap>4194304)return -1;return p83_solve(q->n,q->k,q->m,q->offsets.data,q->labels.data,q->costs.data,q->edges.data,q->lower.data,q->upper.data,flags,out,int(cap),used);}
extern "C" int p84_check(const p84_query*q,p84_span p){if(!p84_shape_internal(q)||!p.data||p.count<2||p.count>4194304)return 0;return p83_check(q->n,q->k,q->m,q->offsets.data,q->labels.data,q->costs.data,q->edges.data,q->lower.data,q->upper.data,p.data,int(p.count));}

