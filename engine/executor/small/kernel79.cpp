#include "kernel79.h"
#include <algorithm>
#include <array>
#include <vector>
#include <set>
#include <functional>
#include <cstdlib>
using I=int64_t; using W=__int128_t;
constexpr I INF=INT64_MAX;
struct Bad{}; struct Stop{};
struct Box {std::array<int,16> l,h;};
struct Edge {int i,j;I d,w;};
struct RM {int size=1;std::vector<I> a;RM(const I*f,int n){while(size<n)size*=2;a.assign(2*size,INF);std::copy(f,f+n,a.begin()+size);for(int i=size-1;i;i--)a[i]=std::min(a[2*i],a[2*i+1]);}I get(int l,int h)const{I v=INF;for(l+=size,h+=size+1;l<h;l/=2,h/=2){if(l&1)v=std::min(v,a[l++]);if(h&1)v=std::min(v,a[--h]);}return v;}};
struct Model{
 int n;const I*o,*x,*f;std::vector<Edge> es;std::vector<RM> rm;Box root{};
 Model(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h):n(n),o(o),x(x),f(f){
 if(n<1||n>P77_MAX_N||k<n||k>P77_MAX_K||m<0||m>n*(n-1)/2||o[0]!=0||o[n]!=k)throw Bad{};
 for(int i=0;i<n;i++){if(o[i]<0||o[i+1]>k||o[i]>=o[i+1]||l[i]<0||h[i]<l[i]||h[i]>=o[i+1]-o[i])throw Bad{};for(int j=o[i];j<o[i+1];j++)if(x[j]<-4000000000LL||x[j]>4000000000LL||f[j]<0||f[j]>100000000000LL||(j>o[i]&&x[j]<=x[j-1]))throw Bad{};root.l[i]=l[i];root.h[i]=h[i];rm.emplace_back(f+o[i],o[i+1]-o[i]);}
 std::set<std::pair<int,int>> seen;for(int j=0;j<m;j++){auto p=e+4*j;if(p[0]<0||p[0]>=p[1]||p[1]>=n||p[2]<0||p[2]>8000000000LL||p[3]<0||p[3]>1000000||!seen.emplace(p[0],p[1]).second)throw Bad{};es.push_back({int(p[0]),int(p[1]),p[2],p[3]});}}
 I v(int i,int j)const{return x[o[i]+j];} I c(int i,int j)const{return f[o[i]+j];}
 bool tighten(Box&b)const{bool ch=true;while(ch){ch=false;for(auto e:es)for(int rev=0;rev<2;rev++){int i=rev?e.j:e.i,j=rev?e.i:e.j;auto a=x+o[i];int l=std::lower_bound(a+b.l[i],a+b.h[i]+1,v(j,b.l[j])-e.d)-a;int h=std::upper_bound(a+b.l[i],a+b.h[i]+1,v(j,b.h[j])+e.d)-a-1;if(l>h)return false;ch|=l!=b.l[i]||h!=b.h[i];b.l[i]=l;b.h[i]=h;}}return true;}
 bool cover(int mask)const{if(mask<0||mask>=(1<<n))return false;for(auto e:es)if(!(mask&((1<<e.i)|(1<<e.j))))return false;return true;}
 int choose(const Box&b)const{int w[16]={};for(int i=0;i<n;i++){int k=b.h[i]-b.l[i]+1;while(k>1){w[i]++;k=(k+1)/2;}}int best=(1<<n)-1,score=INT32_MAX;for(int mask=0;mask<(1<<n);mask++){int s=0;for(int i=0;i<n;i++)if(mask&(1<<i))s+=w[i];if(s>=score||!cover(mask))continue;score=s;best=mask;}return best;}
 I raw(const I*z)const{I q=0;for(int i=0;i<n;i++){if(z[i]<root.l[i]||z[i]>root.h[i])return INF;q+=c(i,z[i]);}for(auto e:es){I d=std::llabs(v(e.i,z[e.i])-v(e.j,z[e.j]));if(d>e.d)return INF;q+=d*e.w;}return q;}
 I lower(const Box&b)const{I q=0;for(int i=0;i<n;i++)q+=rm[i].get(b.l[i],b.h[i]);for(auto e:es)q+=e.w*std::max({I(0),v(e.i,b.l[e.i])-v(e.j,b.h[e.j]),v(e.j,b.l[e.j])-v(e.i,b.h[e.i])});return q;}
 // Fixed cover labels leave an independent set. Local exact elimination.
 I leaf(const Box&b,int mask,I*z,I*scans=nullptr)const{for(int i=0;i<n;i++)if(mask&(1<<i)){if(b.l[i]!=b.h[i])throw Bad{};z[i]=b.l[i];}
 for(int i=0;i<n;i++)if(!(mask&(1<<i))){I best=INF;int rank=-1;for(int t=b.l[i];t<=b.h[i];t++){if(scans)++*scans;I q=c(i,t);for(auto e:es)if(e.i==i||e.j==i){int j=e.i==i?e.j:e.i;I d=std::llabs(v(i,t)-v(j,z[j]));if(d>e.d){q=INF;break;}q+=d*e.w;}if(q<best){best=q;rank=t;}}if(rank<0)return INF;z[i]=rank;}return raw(z);}
};
extern "C" int p79_search(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,const I*seed,int mask,int budget,I*out,int cap,int*used,I*st){
 *used=0;std::fill(st,st+6,0);try{Model a(n,k,m,o,x,f,e,l,h);if(budget<1||budget>1000000||cap<n+2|| (mask!=-1&&!a.cover(mask)))return -1;Box b=a.root;if(!a.tighten(b))return 1;if(mask==-1)mask=a.choose(b);st[5]=mask;I best=INF,wit[16],z[16];auto accept=[&](const I*v){I q=a.raw(v);if(q<best){best=q;std::copy(v,v+n,wit);}};accept(seed);for(int i=0;i<n;i++)z[i]=b.l[i];accept(z);for(int i=0;i<n;i++)z[i]=b.h[i];accept(z);
 // Two coordinate passes improve a feasible incumbent without affecting proof.
 std::copy(wit,wit+n,z);for(int pass=0;pass<2;pass++)for(int i=0;i<n;i++){I bv=INF;int rank=z[i];for(int t=b.l[i];t<=b.h[i];t++){I q=a.c(i,t);for(auto ed:a.es)if(ed.i==i||ed.j==i){int j=ed.i==i?ed.j:ed.i;I d=std::llabs(a.v(i,t)-a.v(j,z[j]));if(d>ed.d){q=INF;break;}q+=ed.w*d;}if(q<bv){bv=q;rank=t;}}z[i]=rank;}accept(z);
 int pos=n+2;auto emit=[&](I v){if(pos>=cap)throw Stop{};out[pos++]=v;};std::function<void(Box)> walk=[&](Box b){if(st[0]>=budget)throw Stop{};st[0]++;if(!a.tighten(b)){st[2]++;emit(-1);return;}if(a.lower(b)>=best){st[1]++;emit(-2);return;}int i=-1;for(int j=0;j<n;j++)if((mask&(1<<j))&&b.h[j]>b.l[j]&&(i<0||b.h[j]-b.l[j]>b.h[i]-b.l[i]))i=j;if(i<0){st[3]++;I zz[16];if(a.leaf(b,mask,zz,&st[4])<best)accept(zz);emit(-3);return;}int mid=(b.l[i]+b.h[i]+1)/2;Box left=b,right=b;left.h[i]=mid-1;right.l[i]=mid;I L=a.rm[i].get(left.l[i],left.h[i]),R=a.rm[i].get(right.l[i],right.h[i]);bool rev=R<L||(R==L&&wit[i]>=mid);emit(i);emit(mid);emit(rev);if(rev){walk(right);walk(left);}else{walk(left);walk(right);}};walk(b);out[0]=best;std::copy(wit,wit+n,out+1);out[n+1]=mask;*used=pos;return 0;
 }catch(Bad&){return -1;}catch(Stop&){return 3;}catch(...){return -2;}}
extern "C" int p79_verify(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,const I*p,int len){try{Model a(n,k,m,o,x,f,e,l,h);Box b=a.root;if(!a.tighten(b))return len==0;if(len<n+3||len>3000020||p[0]==INF||a.raw(p+1)!=p[0]||p[n+1]<0||p[n+1]>=(1<<n)||!a.cover(p[n+1]))return 0;int mask=p[n+1],pos=n+2;I q=p[0];auto read=[&](){if(pos>=len)throw Bad{};return p[pos++];};std::function<bool(Box)> walk=[&](Box b){I t=read();if(!a.tighten(b))return t==-1;if(t==-2)return a.lower(b)>=q;if(t==-3){I z[16];return a.leaf(b,mask,z)>=q;}if(t<0||t>=n||!(mask&(1<<t)))return false;I mid=read(),rev=read();if(mid!=(b.l[t]+b.h[t]+1)/2||mid<=b.l[t]||mid>b.h[t]||(rev!=0&&rev!=1))return false;Box left=b,right=b;left.h[t]=mid-1;right.l[t]=mid;return rev?walk(right)&&walk(left):walk(left)&&walk(right);};return walk(b)&&pos==len;}catch(...){return 0;}}
#include "kernel78.h"
extern "C" int p79_execute(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,const I*seed,int budget,int has_anchor,const I*old,const I*anchor,I*out,int cap,int*used,I*st){
 *used=0;std::fill(st,st+6,0);try{if(n<1||n>P77_MAX_N||cap<n+2||budget<0||budget>1000000||(has_anchor!=0&&has_anchor!=1))return -1;
 if(has_anchor){int rc=p78_transfer(n,k,m,o,x,f,e,l,h,old,anchor,out+1);if(rc<0)return rc;if(rc==0){out[0]=2;*used=n+2;return 0;}}
 if(budget){int u=0;int rc=p79_search(n,k,m,o,x,f,e,l,h,seed,-1,budget,out+1,cap-1,&u,st);if(rc<0)return rc;if(rc==0){out[0]=1;*used=u+1;return 0;}if(rc==1){out[0]=3;*used=1;return 0;}}
 std::vector<I> raw(P77_MAX_PROOF);int u=0,packed=0;int rc=p77_solve(n,k,m,o,x,f,e,l,h,raw.data(),raw.size(),&u);if(rc<0)return rc;if(rc==1){out[0]=3;*used=1;return 0;}if(p78_pack(n,raw.data(),u,out+1,cap-1,&packed))return -2;out[0]=0;*used=packed+1;return 0;
 }catch(...){return -2;}}
extern "C" int p79_check(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,int has_anchor,const I*old,const I*anchor,const I*p,int len){try{if(n<1||n>P77_MAX_N||len<1||len>3000021||(has_anchor!=0&&has_anchor!=1))return 0;switch(p[0]){case 0:{std::vector<I> raw(P77_MAX_PROOF);int u=0;return p78_unpack(n,p+1,len-1,raw.data(),raw.size(),&u)==0&&p77_verify(n,k,m,o,x,f,e,l,h,raw.data(),u);}case 1:return len>1&&p79_verify(n,k,m,o,x,f,e,l,h,p+1,len-1);case 2:{I head[17];return has_anchor&&len==n+2&&p78_transfer(n,k,m,o,x,f,e,l,h,old,anchor,head)==0&&std::equal(head,head+n+1,p+1);}case 3:return len==1&&p79_verify(n,k,m,o,x,f,e,l,h,p+1,0);default:return 0;}}catch(...){return 0;}}
