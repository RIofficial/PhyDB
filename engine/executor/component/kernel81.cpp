#include "kernel81.h"
#include <algorithm>
#include <vector>
#include <deque>
#include <set>
#include <numeric>
#include <cstdlib>
#include <limits>
namespace {
using I=int64_t;using W=__int128_t;
constexpr I INF=INT64_MAX;constexpr W WINF=W(1)<<100;
struct Bad{};struct Limit{};
struct E{int a,b;I d,w;};
struct Model{
 int n,k;const I *o,*x,*f,*l,*h;std::vector<E> es;std::vector<std::vector<int>> adj;
 Model(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h):n(n),k(k),o(o),x(x),f(f),l(l),h(h){
 if(n<1||n>P81_MAX_N||k<n||k>P81_MAX_K||m<0||m>n*(n-1)/2||o[0]!=0||o[n]!=k)throw Bad{};adj.resize(n);
 for(int i=0;i<n;i++){if(o[i]<0||o[i]>=o[i+1]||o[i+1]>k||l[i]<0||h[i]<l[i]||h[i]>=o[i+1]-o[i])throw Bad{};for(int j=o[i];j<o[i+1];j++)if(x[j]<-4000000000LL||x[j]>4000000000LL||f[j]<0||f[j]>100000000000LL||(j>o[i]&&x[j]<=x[j-1]))throw Bad{};}
 std::set<std::pair<int,int>> seen;for(int j=0;j<m;j++){auto p=e+4*j;if(p[0]<0||p[0]>=p[1]||p[1]>=n||p[2]<0||p[2]>8000000000LL||p[3]<0||p[3]>1000000||!seen.emplace(p[0],p[1]).second)throw Bad{};es.push_back({int(p[0]),int(p[1]),p[2],p[3]});adj[p[0]].push_back(j);adj[p[1]].push_back(j);}}
 I val(int i,int z)const{return x[o[i]+z];}
 int other(int id,int i)const{return es[id].a==i?es[id].b:es[id].a;}
 bool feasible()const{std::vector<I> lo(l,l+n),hi(h,h+n);bool changed=true;while(changed){changed=false;for(auto e:es)for(int r=0;r<2;r++){int i=r?e.b:e.a,j=r?e.a:e.b;auto a=x+o[i];I L=std::lower_bound(a+lo[i],a+hi[i]+1,val(j,lo[j])-e.d)-a,H=std::upper_bound(a+lo[i],a+hi[i]+1,val(j,hi[j])+e.d)-a-1;if(L>H)return false;changed|=L!=lo[i]||H!=hi[i];lo[i]=L;hi[i]=H;}}return true;}
 W raw(const I*z)const{W q=0;for(int i=0;i<n;i++){if(z[i]<l[i]||z[i]>h[i])return WINF;q+=f[o[i]+z[i]];}for(auto e:es){I d=std::llabs(val(e.a,z[e.a])-val(e.b,z[e.b]));if(d>e.d)return WINF;q+=W(d)*e.w;}return q;}
 std::vector<std::vector<int>> components(int mode)const{std::vector<std::vector<int>> cs;if(mode==0){cs.emplace_back(n);std::iota(cs[0].begin(),cs[0].end(),0);return cs;}std::vector<char> seen(n);for(int i=0;i<n;i++)if(!seen[i]){cs.push_back({i});seen[i]=1;auto &c=cs.back();for(size_t j=0;j<c.size();j++)for(int id:adj[c[j]]){int v=other(id,c[j]);if(!seen[v]){seen[v]=1;c.push_back(v);}}std::sort(c.begin(),c.end());}return cs;}
 bool tree(const std::vector<int>&c)const{size_t d=0;for(int i:c)d+=adj[i].size();return d==2*(c.size()-1);}
};
struct Local{
 std::vector<I> o{0},x,f,e,l,h;int n;Local(const Model&a,const std::vector<int>&c):n(c.size()){
 std::vector<int> map(a.n,-1);for(int j=0;j<n;j++){int i=c[j];map[i]=j;x.insert(x.end(),a.x+a.o[i],a.x+a.o[i+1]);f.insert(f.end(),a.f+a.o[i],a.f+a.o[i+1]);o.push_back(x.size());l.push_back(a.l[i]);h.push_back(a.h[i]);}
 for(int i:c)for(int id:a.adj[i]){auto ed=a.es[id];if(ed.a!=i)continue;if(map[ed.b]<0)throw Bad{};e.insert(e.end(),{map[ed.a],map[ed.b],ed.d,ed.w});}}
 int bound()const{I arcs=0;for(int i=0;i<n;i++)arcs+=2*(h[i]-l[i]);for(size_t j=0;j<e.size();j+=4)arcs+=3*(h[e[j]]-l[e[j]]+1+h[e[j+1]]-l[e[j+1]]+1);return n+1+std::min<I>(P81_MAX_ARCS,arcs);}
 int solve(I*p,int cap,int*u){return p81_flow_solve(n,x.size(),e.size()/4,o.data(),x.data(),f.data(),e.data(),l.data(),h.data(),p,cap,u);}
 int verify(const I*p,int len){return p81_flow_verify(n,x.size(),e.size()/4,o.data(),x.data(),f.data(),e.data(),l.data(),h.data(),p,len);}
};
// Exact bounded L1 transform. Two forward sweeps; each candidate enters/leaves once.
static void sweep(const I*x,const std::vector<W>&g,const I*y,int ny,I d,I w,std::vector<W>&msg,std::vector<int>&arg){
 int nx=g.size();msg.assign(ny,WINF);arg.assign(ny,-1);
 for(int side=0;side<2;side++){std::deque<int> dq;int j=0;auto key=[&](int t){return g[t]+(side?W(w)*x[t]:-W(w)*x[t]);};
 for(int i=0;i<ny;i++){I lo=side?y[i]:y[i]-d,hi=side?y[i]+d:y[i];while(j<nx&&x[j]<=hi){if(g[j]!=WINF){while(!dq.empty()&&key(dq.back())>key(j))dq.pop_back();dq.push_back(j);}j++;}while(!dq.empty()&&x[dq.front()]<lo)dq.pop_front();if(!dq.empty()){int a=dq.front();W q=key(a)+(side?-W(w)*y[i]:W(w)*y[i]);if(q<msg[i]||(q==msg[i]&&a<arg[i])){msg[i]=q;arg[i]=a;}}}}
}
// Independent transform for the checker: binary searches + segment tree minima.
static void rangecheck(const I*x,const std::vector<W>&g,const I*y,int ny,I d,I w,std::vector<W>&msg){
 int nx=g.size(),s=1;while(s<nx)s*=2;msg.assign(ny,WINF);
 for(int side=0;side<2;side++){std::vector<W> tr(2*s,WINF);for(int i=0;i<nx;i++)if(g[i]!=WINF)tr[s+i]=g[i]+(side?W(w)*x[i]:-W(w)*x[i]);for(int i=s-1;i;i--)tr[i]=std::min(tr[2*i],tr[2*i+1]);
 for(int i=0;i<ny;i++){I lo=side?y[i]:y[i]-d,hi=side?y[i]+d:y[i];int a=std::lower_bound(x,x+nx,lo)-x+s,b=std::upper_bound(x,x+nx,hi)-x+s;W best=WINF;while(a<b){if(a&1)best=std::min(best,tr[a++]);if(b&1)best=std::min(best,tr[--b]);a/=2;b/=2;}if(best!=WINF)msg[i]=std::min(msg[i],best+(side?-W(w)*y[i]:W(w)*y[i]));}}
}
static W tree(const Model&a,const std::vector<int>&c,I*z,bool check,I*work){
 if(c.size()==1){int i=c[0];auto f=a.f+a.o[i];auto it=std::min_element(f+a.l[i],f+a.h[i]+1);if(!check)z[i]=it-f;return *it;}
 std::vector<int> parent(a.n,-2),edge(a.n,-1),order{c[0]};parent[c[0]]=-1;for(size_t i=0;i<order.size();i++){int u=order[i];for(int id:a.adj[u]){int v=a.other(id,u);if(v==parent[u])continue;if(parent[v]!=-2)throw Bad{};parent[v]=u;edge[v]=id;order.push_back(v);}}
 std::vector<std::vector<W>> dp(a.n);std::vector<std::vector<int>> back(a.n);
 for(int i:c){dp[i].assign(a.f+a.o[i]+a.l[i],a.f+a.o[i]+a.h[i]+1);}
 for(int t=(int)order.size()-1;t>0;t--){int u=order[t],v=parent[u];auto e=a.es[edge[u]];std::vector<W> msg;auto x=a.x+a.o[u]+a.l[u],y=a.x+a.o[v]+a.l[v];if(check)rangecheck(x,dp[u],y,dp[v].size(),e.d,e.w,msg);else sweep(x,dp[u],y,dp[v].size(),e.d,e.w,msg,back[u]);if(work)*work+=dp[u].size()+dp[v].size();for(size_t j=0;j<msg.size();j++)dp[v][j]=(dp[v][j]==WINF||msg[j]==WINF)?WINF:dp[v][j]+msg[j];std::vector<W>().swap(dp[u]);}
 int r=c[0];auto it=std::min_element(dp[r].begin(),dp[r].end());W q=*it;if(q==WINF||check)return q;z[r]=a.l[r]+(it-dp[r].begin());for(size_t j=1;j<order.size();j++){int u=order[j],v=parent[u];int k=back[u][z[v]-a.l[v]];if(k<0)throw Limit{};z[u]=a.l[u]+k;}return q;
}
// Lossless adaptive run coding; preserve the same graph and flow audit.
static std::vector<I> packed(const I*p,int len,int n){int start=n+1,A=len-start,r=0;for(int j=start;j<len;){int t=j+1;while(t<len&&p[t]==p[j])++t;++r;j=t;}if(1+2*r>=A)return {};std::vector<I> v(p,p+start);v.push_back(A);for(int j=start;j<len;){int t=j+1;while(t<len&&p[t]==p[j])++t;v.push_back(t-j);v.push_back(p[j]);j=t;}return v;}
static bool unpacked(const I*p,int len,int n,std::vector<I>&v){int start=n+1;if(len<start+1||(len-start-1)%2)return false;I A=p[start];if(A<0||A>P81_MAX_ARCS||len-start>=A)return false;v.assign(p,p+start);I prev=-1,got=0;for(int j=start+1;j<len;j+=2){I r=p[j],f=p[j+1];if(r<=0||r>A-got||f<0||f==prev)return false;v.insert(v.end(),r,f);got+=r;prev=f;}return got==A;}
}
extern "C" int p81_solve(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,int mode,I*out,int cap,int*used,I*st){
 *used=0;std::fill(st,st+8,0);try{Model a(n,k,m,o,x,f,e,l,h);if(mode<0||mode>2||cap<1)return -1;if(!a.feasible()){out[0]=-1;*used=1;return 0;}if(cap<n+2)throw Limit{};auto cs=a.components(mode);st[0]=cs.size();st[6]=k;out[n+1]=cs.size();int pos=n+2;W q=0;std::vector<I> flow;for(auto &c:cs){st[7]=std::max(st[7],I(c.size()));if(cap-pos<2)throw Limit{};if(mode==2&&a.tree(c)){W v=tree(a,c,out+1,false,st+5);if(v==WINF)throw Limit{};q+=v;out[pos++]=1;out[pos++]=0;st[1]++;}else{Local b(a,c);if((int)flow.size()<b.bound())flow.resize(b.bound());int u=0;int rc=b.solve(flow.data(),flow.size(),&u);if(rc||u<1+b.n)throw Limit{};q+=flow[0];for(int j=0;j<b.n;j++)out[1+c[j]]=flow[j+1];auto enc=packed(flow.data(),u,b.n);int sz=enc.empty()?u:enc.size();if(sz>cap-pos-2)throw Limit{};out[pos++]=enc.empty()?0:2;out[pos++]=sz;if(enc.empty())std::copy(flow.begin(),flow.begin()+u,out+pos);else std::copy(enc.begin(),enc.end(),out+pos);pos+=sz;st[2]++;st[3]+=u-1-b.n;st[4]=std::max(st[4],I(u-1-b.n));}}
 if(q<0||q>=INF||a.raw(out+1)!=q)throw Limit{};out[0]=I(q);*used=pos;return 0;
 }catch(Bad&){return -1;}catch(...){return -2;}}
extern "C" int p81_check(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,int mode,const I*p,int len){try{Model a(n,k,m,o,x,f,e,l,h);if(mode<0||mode>2||len<1)return 0;if(p[0]==-1)return len==1&&!a.feasible();if(len<n+2||p[0]<0||a.raw(p+1)!=p[0])return 0;auto cs=a.components(mode);if(p[n+1]!=(I)cs.size())return 0;int pos=n+2;W q=0;for(auto &c:cs){if(len-pos<2)return 0;I kind=p[pos++],u=p[pos++];if(u<0||u>len-pos)return 0;if(kind==1){if(mode!=2||u||!a.tree(c))return 0;W v=tree(a,c,nullptr,true,nullptr);if(v==WINF)return 0;q+=v;}else if(kind==0||kind==2){Local b(a,c);if(u<b.n+1)return 0;if(kind==0){if(!b.verify(p+pos,u))return 0;}else{std::vector<I> v;if(!unpacked(p+pos,u,b.n,v)||!b.verify(v.data(),v.size()))return 0;}q+=p[pos];}else return 0;pos+=u;}return pos==len&&q==p[0];}catch(...){return 0;}}
extern "C" int p81_cover(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,I*cover,I*dual){try{Model a(n,k,m,o,x,f,e,l,h);std::vector<I> rem(n);for(int i=0;i<n;i++){int z=h[i]-l[i]+1;while(z>1){rem[i]++;z=(z+1)/2;}cover[i]=rem[i]==0;}for(int j=0;j<m;j++){auto ed=a.es[j];dual[j]=0;if(cover[ed.a]||cover[ed.b])continue;I d=std::min(rem[ed.a],rem[ed.b]);dual[j]=d;rem[ed.a]-=d;rem[ed.b]-=d;if(!rem[ed.a])cover[ed.a]=1;if(!rem[ed.b])cover[ed.b]=1;}for(int i=n-1;i>=0;i--)if(cover[i]){bool drop=true;for(int j:a.adj[i])if(!cover[a.other(j,i)]){drop=false;break;}if(drop)cover[i]=0;}return 0;}catch(...){return -1;}}
