import test83 as t, tempfile, pathlib, threading, sqlite3, json, numpy as np
from collections import Counter

def main():
 s=Counter();xs=[np.arange(3)]*2;es=[(0,1,2,1)];a=t.args(xs,[np.array([1,0,3])]*2,es);boxes=[([0,0],[0,0])]
 with tempfile.TemporaryDirectory() as tmp:
  p=pathlib.Path(tmp)/'race.db';d=t.DB(p);d.publish(a,boxes)
  for v in range(12):
   expected=d.head()[1];bar=threading.Barrier(2);out=[];errors=[]
   def writer(j):
    try:
     db=t.DB(p);ar=list(a);ar[5]=a[5]+(v+1)*2+j;bar.wait(timeout=10)
     try:db.publish(ar,boxes,expected=expected);out.append('ok')
     except AssertionError as e:out.append(str(e))
     db.close()
    except Exception as e:errors.append(str(e))
   threads=[threading.Thread(target=writer,args=(j,)) for j in range(2)]
   for th in threads:th.start()
   for th in threads:th.join()
   assert not errors and sorted(out)==['ok','stale head'],(out,errors);assert d.head()[0]==v+1;d.audit();s['writer_races']+=1
  # reader has acquired old WAL snapshot prior to GC
  reader=sqlite3.connect(p);reader.execute('BEGIN');before=reader.execute('SELECT v,h FROM ver ORDER BY v').fetchall();assert len(before)==13;d.prune(1);assert d.stats()[0]==1;assert reader.execute('SELECT v,h FROM ver ORDER BY v').fetchall()==before;reader.rollback();reader.close();s['reader_gc_snapshot']+=1
  d.close()
  # Infeasible global + restriction; reject changed model and invalid costs.
  p=pathlib.Path(tmp)/'infeasible.db';d=t.DB(p);ar=t.args([np.array([0]),np.array([10])],[np.array([0]),np.array([1])],[(0,1,0,1)]);r,st=d.publish(ar,[([0,0],[0,0])]);assert st[4]==2;assert d.result(r,0,2)[0]==-1 and d.result(r,1,2)[0]==-1;d.audit();s['infeasible_batch']+=2
  d.publish(a,boxes,good=False);assert d.head()[1]==r;s['changed_model_reject']+=1;ar=list(ar);ar[5]=t.arr([-1,0]);d.publish(ar,[],good=False);assert d.head()[1]==r;s['negative_cost_reject']+=1;d.close()
  # Prove old anchor data remains without old version rows, even after repeated GC.
  p=pathlib.Path(tmp)/'anchor.db';d=t.DB(p,0);roots=[];base=a[5].copy();
  for v in range(20):
   ar=list(a);ar[5]=base+v;rr,st=d.publish(ar,boxes);roots.append(rr);assert (st[1]>=1)==(v>0);d.audit();d.prune(1);assert d.stats()[0]==1;d.result(rr,0,2);s['one_window']+=1
  with sqlite3.connect(p) as con:
   assert con.execute('SELECT count(*) FROM obj WHERE t=65').fetchone()[0]==1
   anchor=con.execute('SELECT b FROM obj WHERE t=65').fetchone()[0];assert con.execute('SELECT count(*) FROM obj WHERE h=?',(anchor[32:64],)).fetchone()[0]==1
  d.result(roots[0],0,2,good=False);d.close();s['old_anchor_preserved']+=1
 print('EDGES',dict(s));pathlib.Path('stage83_edges.json').write_text(json.dumps(dict(s),indent=2))
if __name__=='__main__':main()
