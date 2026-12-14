#include <vector>
#include <queue>
#include <algorithm>
#include <cstdint>
#include <limits>
#include <cstddef>
namespace {
struct Edge{int v, rev; int64_t cap;};
struct Dinic{
 std::vector<std::vector<Edge>> g;std::vector<int> level,it,nodes,arcs;std::vector<int64_t> bottleneck;
 explicit Dinic(int n):g(n),level(n),it(n){}
 int add(int a,int b,int64_t c){int k=g[a].size();g[a].push_back({b,(int)g[b].size(),c});g[b].push_back({a,k,0});return k;}
 bool bfs(){std::fill(level.begin(),level.end(),-1);std::queue<int> q;q.push(0);level[0]=0;while(!q.empty()){int a=q.front();q.pop();for(auto &e:g[a])if(e.cap&&level[e.v]<0){level[e.v]=level[a]+1;q.push(e.v);}}return level[1]>=0;}
 // Explicit path stack instead of recursive DFS (deep threshold chains).
 int64_t dfs(int root,int64_t cap){
  nodes.clear();arcs.clear();bottleneck.clear();
  nodes.push_back(root);bottleneck.push_back(cap);
  while(!nodes.empty()){
   int a=nodes.back();if(a==1){int64_t d=bottleneck.back();for(size_t j=0;j<arcs.size();j++){auto &e=g[nodes[j]][arcs[j]];e.cap-=d;g[e.v][e.rev].cap+=d;}return d;}
   int &i=it[a];while(i<(int)g[a].size()&&(!g[a][i].cap||level[g[a][i].v]!=level[a]+1))++i;
   if(i==(int)g[a].size()){nodes.pop_back();bottleneck.pop_back();if(!arcs.empty()){arcs.pop_back();if(!nodes.empty())++it[nodes.back()];}continue;}
   auto &e=g[a][i];arcs.push_back(i);nodes.push_back(e.v);bottleneck.push_back(std::min(bottleneck.back(),e.cap));
  }return 0;
 }
};
}
extern "C" int cut81(int n,int m,const int32_t *u,const int32_t *v,const int64_t *cap,int64_t *flow,uint8_t *side,int64_t *value){
 try{if(n<2||n>100000||m<0||m>2000000)return -1;Dinic d(n);std::vector<int> pos(m);int64_t sum=0;
 for(int i=0;i<m;i++){if(u[i]<0||u[i]>=n||v[i]<0||v[i]>=n||u[i]==v[i]||cap[i]<0||cap[i]>(INT64_MAX/4))return -2;if(u[i]==0){if(cap[i]>INT64_MAX/4-sum)return -2;sum+=cap[i];}pos[i]=d.add(u[i],v[i],cap[i]);}
 int64_t f=0;while(d.bfs()){std::fill(d.it.begin(),d.it.end(),0);while(auto z=d.dfs(0,INT64_MAX/4))f+=z;}
 for(int i=0;i<m;i++)flow[i]=cap[i]-d.g[u[i]][pos[i]].cap;
 for(int i=0;i<n;i++)side[i]=d.level[i]>=0;*value=f;return 0;
 }catch(...){return -3;}
}
