#include "kernel78.h"
#include <algorithm>
#include <set>
#include <vector>
#include <cstdlib>
using I=int64_t; using W=__int128_t;
extern "C" int p78_transfer(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,const I*old,const I*a,I*out){
 try {
 if(n<1||n>P77_MAX_N||k<n||k>P77_MAX_K||m<0||m>n*(n-1)/2||o[0]!=0||o[n]!=k)return -1;
 W anchor=0,now=0,lower=0;bool inside=true;
 for(int i=0;i<n;i++){
 if(o[i]<0||o[i+1]>k||o[i]>=o[i+1]||l[i]<0||h[i]<l[i]||h[i]>=o[i+1]-o[i]||a[i+1]<0||a[i+1]>=o[i+1]-o[i])return -1;
 I z=a[i+1], mn=INT64_MAX;
 for(I j=o[i];j<o[i+1];j++){
 if(x[j]<-4000000000LL||x[j]>4000000000LL||(j>o[i]&&x[j]<=x[j-1])||f[j]<0||f[j]>100000000000LL||old[j]<0||old[j]>100000000000LL)return -1;
 if(j>=o[i]+l[i]&&j<=o[i]+h[i])mn=std::min(mn,f[j]-old[j]);}
 anchor+=old[o[i]+z];now+=f[o[i]+z];lower+=mn;inside &= z>=l[i]&&z<=h[i];
 }
 std::set<std::pair<int,int>> seen;
 for(int j=0;j<m;j++){const I*p=e+4*j;if(p[0]<0||p[0]>=p[1]||p[1]>=n||p[2]<0||p[2]>8000000000LL||p[3]<0||p[3]>1000000||!seen.emplace(p[0],p[1]).second)return -1;
 I d=std::llabs(x[o[p[0]]+a[1+p[0]]]-x[o[p[1]]+a[1+p[1]]]);if(d>p[2])return -1;anchor+=W(d)*p[3];now+=W(d)*p[3];}
 if(anchor!=a[0])return -1;
 if(!inside||now!=anchor+lower)return 1;
 if(now>INT64_MAX||now<0)return -1;out[0]=(I)now;std::copy(a+1,a+1+n,out+1);return 0;
 }catch(...){return -1;}
}
extern "C" int p78_pack(int n,const I*p,int len,I*out,int cap,int*used){
 *used=0;if(n<1||n>P77_MAX_N||len<1+n||len>P77_MAX_PROOF||len-1-n>P77_MAX_ARCS)return -1;
 int A=len-1-n,runs=0;for(int j=0;j<A;){I v=p[1+n+j];if(v<0)return -1;int t=j+1;while(t<A&&p[1+n+t]==v)t++;runs++;j=t;}
 bool rle=2*runs<A;int sz=n+3+(rle?2*runs:A);if(sz>cap)return -2;out[0]=rle?1:0;std::copy(p,p+n+1,out+1);out[n+2]=A;int k=n+3;
 if(rle){for(int j=0;j<A;){I v=p[1+n+j];int t=j+1;while(t<A&&p[1+n+t]==v)t++;out[k++]=t-j;out[k++]=v;j=t;}}
 else std::copy(p+n+1,p+len,out+k);*used=sz;return 0;
}
extern "C" int p78_unpack(int n,const I*p,int len,I*out,int cap,int*used){
 *used=0;if(n<1||n>P77_MAX_N||len<n+3||len>P78_MAX_PROOF||(p[0]!=0&&p[0]!=1))return -1;
 I A=p[n+2];if(A<0||A>P77_MAX_ARCS||A+n+1>cap)return -1;int base=n+3,N=0;std::copy(p+1,p+n+2,out);
 if(p[0]==0){if(len-base!=A)return -1;for(int j=base;j<len;j++){if(p[j]<0)return -1;out[n+1+N++]=p[j];}}
 else {if((len-base)%2||len-base>=A)return -1;I prev=-1;for(int j=base;j<len;j+=2){I run=p[j],v=p[j+1];if(run<=0||run>A-N||v<0||v==prev)return -1;std::fill(out+n+1+N,out+n+1+N+run,v);N+=run;prev=v;}}
 if(N!=A)return -1;*used=n+1+N;return 0;
}
