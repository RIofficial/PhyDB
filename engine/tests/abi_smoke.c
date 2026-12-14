#include "core84.h"
#include <assert.h>
#include <stdio.h>
#include <stdint.h>
int main(void){
 int64_t o[]={0,3,6},x[]={0,1,2,0,1,2},f[]={4,0,8,4,0,8},e[]={0,1,2,1},l[]={0,0},h[]={2,2};
 p84_query q={2,6,1,{o,3},{x,6},{f,6},{e,4},{l,2},{h,2}};
 int64_t p[512],head[3];int used=0;
 assert(p84_solve(&q,0,p,512,&used)==0);
 assert(p84_check(&q,(p84_span){p,(size_t)used})==1);
 assert(p83_result_header(2,p,used,head)==0 && head[0]==0 && head[1]==1 && head[2]==1);
 l[0]=h[0]=0;l[1]=h[1]=2;e[2]=0;
 assert(p84_solve(&q,0,p,512,&used)==0 && used==2 && p[0]==0 && p[1]==-1);
 assert(p84_check(&q,(p84_span){p,(size_t)used})==1);
 q.costs.count=5;assert(p84_solve(&q,0,p,512,&used)==-1 && used==0);
 puts("pure C ABI: feasible, infeasible, malformed span PASS");return 0;
}
