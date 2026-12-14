import ctypes as C
import test83 as t, numpy as np, tempfile, pathlib, sqlite3, shutil, threading, time, json, statistics
from collections import Counter

t.lib.p84_audit_retained.argtypes=[t.H,t.S,C.c_size_t,t.L,t.S,C.c_size_t,t.P,C.c_size_t]
def pinned(d,r,v):
 st=np.zeros(2,np.int64);return t.lib.p84_audit_retained(d.h,r,len(r),v,t.pub,len(t.pub),st,len(st))

def main():
 s=Counter();timing=[];rng=np.random.default_rng(84002)
 with tempfile.TemporaryDirectory() as tmp:
  tmp=pathlib.Path(tmp);path=tmp/'original.db';db=t.DB(path,0);a=t.args([np.arange(3)]*2,[np.array([2,0,5])]*2,[(0,1,2,1)]);roots=[]
  for v in range(12):
   ar=list(a);ar[5]=a[5]+v;roots.append(db.publish(ar,[],flags=1)[0]);db.audit()
  db.prune(6);assert db.audit()==[0,11];assert pinned(db,roots[-1],6)==0;db.close();s["pinned_boundary_accept"]+=1
  with sqlite3.connect(path) as c:c.execute('PRAGMA wal_checkpoint(TRUNCATE)')
  # Each malicious alteration is tested on its own cloned DB; external head stays trusted.
  def corrupt(label,sql,params=()):
   p=tmp/(label+'.db');shutil.copyfile(path,p)
   with sqlite3.connect(p) as c:c.execute(sql,params);c.commit()
   d=t.DB(p,0);d.audit(roots[-1],good=False);d.close();s['retained_corruption_reject']+=1
  corrupt('older_manifest','UPDATE obj SET b=? WHERE h=?',(b'bad',bytes.fromhex(roots[7].decode())))
  corrupt('older_catalog','UPDATE ver SET h=? WHERE v=7',(bytes.fromhex(roots[8].decode()),))
  corrupt('missing_middle','DELETE FROM ver WHERE v=8')
  corrupt('extra_version','INSERT INTO ver VALUES(?,?)',(13,bytes.fromhex(roots[11].decode())))
  corrupt('missing_head','DELETE FROM head')
  corrupt('negative_head','UPDATE head SET v=-1')
  corrupt('max_head','UPDATE head SET v=9223372036854775807')
  corrupt('signature','UPDATE floor SET sig=zeroblob(64)')
  corrupt('window','UPDATE floor SET w=1')
  corrupt('floor_version','UPDATE floor SET v=10')
  # Trust boundary: removing only old catalog prefix cannot be detected from signed head/window alone.
  p=tmp/'deleted_prefix.db';shutil.copyfile(path,p)
  with sqlite3.connect(p) as c:c.execute('DELETE FROM ver WHERE v=6')
  d=t.DB(p,0);assert d.audit(roots[-1])==[0,11];assert pinned(d,roots[-1],6)!=0;d.close();s['unauthenticated_earliest_limit']=1;s['pinned_prefix_deletion_reject']=1
  # 192 continuous versions, with intermittent 4-writer CAS races and old read snapshots.
  p=tmp/'stress.db';d=t.DB(p);n=12;xs=[np.arange(4)]*n;es=[((i-1)//2,i,3,1) for i in range(1,n)];a=t.args(xs,[np.array([4,1,0,5])]*n,es);boxes=[([2]*n,[2]*n),([0]*n,[1]*n)]
  for v in range(192):
   old=d.head()[1];ar=list(a);ar[5]=a[5]+v
   if v%7==0:ar[5]=a[5]+rng.integers(0,10,len(a[5]))
   if v%4==0:
    bar=threading.Barrier(4);results=[];errs=[];lock=threading.Lock()
    def writer():
     db=None
     try:
      db=t.DB(p);bar.wait(timeout=10)
      try:db.publish(ar,boxes,flags=1,expected=old);out='ok'
      except AssertionError as e:out=str(e)
      with lock:results.append(out)
     except Exception as e:
      with lock:errs.append(repr(e))
     finally:
      if db:db.close()
    threads=[threading.Thread(target=writer) for _ in range(4)];[th.start() for th in threads];[th.join() for th in threads]
    assert not errs and sorted(results)==['ok','stale head','stale head','stale head'],(errs,results);s['four_writer_races']+=1;s['concurrent_stale_reject']+=3
   else:d.publish(ar,boxes,flags=1,expected=old)
   vv,r=d.head();assert vv==v;s['long_commits']+=1
   for j,b in enumerate([([0]*n,[3]*n)]+boxes):
    q=t.ref(tuple(ar[:7])+ (t.arr(b[0]),t.arr(b[1])));assert d.result(r,j,n)[0]==q;s['long_verified']+=1
   if v%8==7:
    d.audit();reader=sqlite3.connect(p);reader.execute('BEGIN');before=reader.execute('SELECT v,h FROM ver ORDER BY v').fetchall();d.prune(4);assert d.stats()[0]==4 and d.audit()==[0,v];assert pinned(d,r,v-3)==0;s["pinned_boundary_accept"]+=1;assert reader.execute('SELECT v,h FROM ver ORDER BY v').fetchall()==before;reader.rollback();reader.close();s['reader_gc']+=1;d.close();d=t.DB(p);assert d.audit()==[0,v];s['restart']+=1
  d.close()
  # audit cost with signed historical windows; independently cloned identical 40-version history.
  p=tmp/'timing.db';d=t.DB(p);n=32;xs=[np.arange(32)]*n;a=t.args(xs,[np.arange(32)**2]*n,[((i-1)//2,i,31,1) for i in range(1,n)]);boxes=[([0]*n,[4]*n)]
  for v in range(40):
   ar=list(a);ar[5]=a[5]+v;d.publish(ar,boxes,flags=1)
  d.audit();d.close()
  with sqlite3.connect(p) as c:c.execute('PRAGMA wal_checkpoint(TRUNCATE)')
  for w in (1,4,16,32):
   dst=tmp/f'win{w}.db';shutil.copyfile(p,dst);db=t.DB(dst);db.prune(w);assert db.stats()[0]==w;times=[]
   for j in range(9):
    t0=time.perf_counter_ns();assert db.audit()==[0,39];times.append((time.perf_counter_ns()-t0)/1e6)
   timing.append({'window':w,'median_ms':statistics.median(times),'raw_ms':times});db.close()
 result={'tests':dict(s),'window_audit':timing};print(json.dumps(result,indent=2));pathlib.Path('stage84_system.json').write_text(json.dumps(result,indent=2))
if __name__=='__main__':main()
