const {validate}=require('./db.cjs');
// Independent teaching aid for small base boxes. Never produces a certificate.
function preview(model){
  validate(model);
  const {offsets,labels,costs,lower,upper,edges}=model;
  const size=lower.reduce((p,l,i)=>p*(upper[i]-l+1),1);
  if(lower.length>32||size>500000||size*Math.max(1,edges.length)>4000000)
    throw Error('Preview limit exceeded. Connect to PhyDB for larger models.');
  const incoming=lower.map(()=>[]);
  for(const [a,b,d,w] of edges)incoming[b].push([a,d,BigInt(w)]);
  const chosen=[],ranks=[];
  let feasible=0,best=null,result=null;
  function visit(i,unary,coupling){
    if(i===lower.length){
      feasible++;
      const total=unary+coupling;
      if(best===null||total<best){
        best=total;
        result={objective:String(total),unary:String(unary),coupling:String(coupling),labels:[...chosen],ranks:[...ranks]};
      }
      return;
    }
    next:for(let r=lower[i];r<=upper[i];r++){
      const k=offsets[i]+r;
      let penalty=coupling;
      for(const [a,d,w] of incoming[i]){
        const distance=Math.abs(chosen[a]-labels[k]);
        if(distance>d)continue next;
        penalty+=w*BigInt(distance);
      }
      chosen[i]=labels[k];ranks[i]=r;
      visit(i+1,unary+BigInt(costs[k]),penalty);
    }
  }
  visit(0,0n,0n);
  return {size,feasible,result};
}
module.exports={preview};
