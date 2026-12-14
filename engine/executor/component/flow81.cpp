#include "kernel81.h"
#include <vector>
#include <algorithm>
#include <set>
#include <stdexcept>
#include <cstdlib>
#include <limits>
using I=int64_t; using W=__int128_t;
extern "C" int cut81(int,int,const int32_t*,const int32_t*,const I*,I*,uint8_t*,I*);
namespace {
struct Invalid{}; struct Limit{};
struct Graph {
 int n,N=2; I offset=0,inf=0; std::vector<int> l,h,start; std::vector<int32_t> u,v; std::vector<I> c; std::vector<std::pair<int,int>> hard;
 Graph(int n):n(n),l(n),h(n),start(n){}
 int node(int i,int j) const {return j<=l[i]?0:j>h[i]?1:start[i]+j-l[i]-1;}
 void add(int a,int b,I w){if(w&&a!=b&&a!=1&&b!=0){if(u.size()>=P81_MAX_ARCS)throw Limit{};u.push_back(a);v.push_back(b);c.push_back(w);}}
 void imp(int a,int b){if(a!=b&&a!=1&&b!=0){if(hard.size()>=P81_MAX_ARCS)throw Limit{};hard.emplace_back(a,b);}}
};
static bool build(Graph&g,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*lo,const I*hi){
 int n=g.n; if(k<n||k>P81_MAX_K||m<0||m>n*(n-1)/2||o[0]!=0||o[n]!=k)throw Invalid{};
 for(int i=0;i<n;i++){
  if(o[i]<0||o[i+1]>k||o[i]>=o[i+1]||lo[i]<0||hi[i]<lo[i]||hi[i]>=o[i+1]-o[i])throw Invalid{};
  for(int j=o[i];j<o[i+1];j++)if(x[j]<-4000000000LL||x[j]>4000000000LL||f[j]<0||f[j]>100000000000LL||(j>o[i]&&x[j]<=x[j-1]))throw Invalid{};
  g.l[i]=lo[i];g.h[i]=hi[i];
 }
 std::set<std::pair<int,int>> seen;
 for(int z=0;z<m;z++){const I*p=e+4*z;if(p[0]<0||p[0]>=p[1]||p[1]>=n||p[2]<0||p[2]>8000000000LL||p[3]<0||p[3]>1000000||!seen.emplace(p[0],p[1]).second)throw Invalid{};}
 // Finite nonuniform domains: bounds consistency is feasibility-complete.
 bool changed=true; while(changed){changed=false;for(int z=0;z<m;z++)for(int rev=0;rev<2;rev++){
  const I*p=e+4*z;int i=p[rev],j=p[1-rev];const I*a=x+o[i],*b=x+o[j];
  int l=std::lower_bound(a+g.l[i],a+g.h[i]+1,b[g.l[j]]-p[2])-a;
  int h=std::upper_bound(a+g.l[i],a+g.h[i]+1,b[g.h[j]]+p[2])-a-1;
  if(l>h)return false;changed|=(l!=g.l[i]||h!=g.h[i]);g.l[i]=l;g.h[i]=h;
 }}
 for(int i=0;i<n;i++){g.start[i]=g.N;g.N+=g.h[i]-g.l[i];}
 for(int i=0;i<n;i++){
  const I*y=f+o[i];g.offset+=y[g.l[i]];
  for(int j=g.l[i]+1;j<=g.h[i];j++){I d=y[j]-y[j-1];int a=g.node(i,j);if(d>=0)g.add(a,1,d);else{g.add(0,a,-d);g.offset+=d;}g.imp(a,g.node(i,j-1));}
 }
 for(int z=0;z<m;z++){
  const I*p=e+4*z;int i=p[0],j=p[1];const I*a=x+o[i],*b=x+o[j];std::vector<I> merge;
  std::set_union(a+g.l[i],a+g.h[i]+1,b+g.l[j],b+g.h[j]+1,std::back_inserter(merge));
  int s=g.l[i],t=g.l[j];for(size_t k=1;k<merge.size();k++){while(s<=g.h[i]&&a[s]<merge[k])s++;while(t<=g.h[j]&&b[t]<merge[k])t++;I c=p[3]*(merge[k]-merge[k-1]);g.add(g.node(i,s),g.node(j,t),c);g.add(g.node(j,t),g.node(i,s),c);}
  for(int rev=0;rev<2;rev++){int r=p[rev],s=p[1-rev];const I*a=x+o[r],*b=x+o[s];int t=g.l[s];for(int k=g.l[r];k<=g.h[r];k++){while(t<=g.h[s]&&b[t]<a[k]-p[2])t++;g.imp(g.node(r,k),g.node(s,t));}}
 }
 W sum=1;for(I c:g.c)sum+=c; if(sum>(I(1)<<50))throw Limit{};g.inf=(I)sum;
 for(auto p:g.hard)g.add(p.first,p.second,g.inf);
 return true;
}
static bool verify_finite(const Graph&g,const I*o,const I*x,const I*f,const I*e,int m,const I*p,int len){
 if(len!=1+g.n+(int)g.c.size())return false;std::vector<uint8_t>s(g.N,0);s[0]=1;W raw=0;
 for(int i=0;i<g.n;i++){I z=p[1+i];if(z<g.l[i]||z>g.h[i])return false;raw+=f[o[i]+z];for(int j=g.l[i]+1;j<=z;j++)s[g.node(i,j)]=1;}
 for(int j=0;j<m;j++){const I*a=e+4*j;I d=std::llabs(x[o[a[0]]+p[1+a[0]]]-x[o[a[1]]+p[1+a[1]]]);if(d>a[2])return false;raw+=W(d)*a[3];}
 if(raw!=p[0])return false;
 std::vector<W> bal(g.N);W cut=0;for(size_t i=0;i<g.c.size();i++){I f=p[1+g.n+i];if(f<0||f>g.c[i])return false;bal[g.u[i]]-=f;bal[g.v[i]]+=f;if(s[g.u[i]]&&!s[g.v[i]]){if(g.c[i]==g.inf)return false;cut+=g.c[i];}}
 for(int i=2;i<g.N;i++)if(bal[i])return false;
 return cut==bal[1]&&cut==-bal[0]&&cut+g.offset==p[0];
}
}
extern "C" int p81_flow_solve(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*lo,const I*hi,I*out,int cap,int*used){
 *used=0;try{if(n<1||n>P81_MAX_N)throw Invalid{};Graph g(n);if(!build(g,k,m,o,x,f,e,lo,hi))return 1;int len=1+n+g.c.size();if(len>cap)throw Limit{};std::vector<uint8_t>s(g.N);I q;if(cut81(g.N,g.c.size(),g.u.data(),g.v.data(),g.c.data(),out+1+n,s.data(),&q)||q>=g.inf)throw Limit{};out[0]=q+g.offset;for(int i=0;i<n;i++){out[1+i]=g.l[i];for(int j=g.l[i]+1;j<=g.h[i];j++)out[1+i]+=s[g.node(i,j)];}if(!verify_finite(g,o,x,f,e,m,out,len))throw Limit{};*used=len;return 0;}catch(Invalid&){return -1;}catch(...){return -2;}}
extern "C" int p81_flow_verify(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*lo,const I*hi,const I*p,int len){
 try{if(n<1||n>P81_MAX_N)return 0;Graph g(n);if(!build(g,k,m,o,x,f,e,lo,hi))return len==0;return verify_finite(g,o,x,f,e,m,p,len);}catch(...){return 0;}}
