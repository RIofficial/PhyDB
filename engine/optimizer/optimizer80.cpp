#include "optimizer80.h"
#include <algorithm>
#include <cmath>
#include <limits>
#include "model80.h"
using I=int64_t;
extern "C" int p80_features(int n,int k,int m,const I*o,const I*x,const I*e,const I*l,const I*h,int a,int changed,double*v){
 if(n<1||n>P77_MAX_N||k<n||k>P77_MAX_K||m<0||m>n*(n-1)/2||o[0]!=0||o[n]!=k||(a!=0&&a!=1))return -1;
 double width=0,maxw=0,logsum=0,span=0,drift=0;int degree[16]={};
 for(int i=0;i<n;i++){if(o[i]<0||o[i+1]>k||o[i]>=o[i+1]||l[i]<0||h[i]<l[i]||h[i]>=o[i+1]-o[i])return -1;double w=h[i]-l[i]+1; width+=w;maxw=std::max(maxw,w);logsum+=std::log2(w);span+=std::max(0.,double(x[o[i]+h[i]])-double(x[o[i]+l[i]]));}
 for(int j=0;j<m;j++){const I*p=e+4*j;if(p[0]<0||p[0]>=p[1]||p[1]>=n||p[2]<0)return -1;degree[p[0]]++;degree[p[1]]++;double s=std::max(1.,std::max(double(x[o[p[0]]+h[p[0]]])-double(x[o[p[0]]+l[p[0]]]),double(x[o[p[1]]+h[p[1]]])-double(x[o[p[1]]+l[p[1]]])));drift+=std::min(2.,double(p[2])/s);}
 double mxdeg=*std::max_element(degree,degree+n);
 double z[]={double(n),std::log2(double(k)),double(m),std::log2(width),std::log2(maxw),logsum,double(m)/std::max(1.,n*(n-1)/2.),mxdeg,std::log2(1+span/n),drift/std::max(1,m),double(a),double(changed<0?n:std::min(changed,n))/n};std::copy(z,z+12,v);return 0;
}
extern "C" int p80_choose(const double*v,double alpha,double beta){
 if(!std::isfinite(alpha)||!std::isfinite(beta)||alpha<0||beta<0)return 4;
 for(int j=0;j<12;j++)if(!std::isfinite(v[j]))return 4;
 double pred[5][3];predict80(v,pred);int best=4;double cost=std::numeric_limits<double>::infinity();
 for(int a=0;a<5;a++){if(a==3&&!v[10])continue;double s=pred[a][0]+alpha*pred[a][1]+beta*pred[a][2];if(s<cost){cost=s;best=a;}}return best;
}
extern "C" int p80_execute(int n,int k,int m,const I*o,const I*x,const I*f,const I*e,const I*l,const I*h,const I*seed,int has,const I*old,const I*anchor,int changed,double alpha,double beta,I*out,int cap,int*used,I*stats,int*action){
 *used=0;double v[12];if(p80_features(n,k,m,o,x,e,l,h,has,changed,v))return -1;int a=p80_choose(v,alpha,beta);*action=a;const int budgets[]={0,128,4096,4096,20000};return p79_execute(n,k,m,o,x,f,e,l,h,seed,budgets[a],(a==3||a==4)?has:0,old,anchor,out,cap,used,stats);
}
