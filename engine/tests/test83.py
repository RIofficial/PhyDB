import ctypes as C, numpy as np, pathlib, tempfile, itertools, json, time, sqlite3, os, sys, struct, random
from collections import Counter
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding,PublicFormat
# One shared library exports all engines; avoid separately rebuilding previous test libraries.
I=C.c_int; L=C.c_int64; H=C.c_void_p; S=C.c_char_p; P=np.ctypeslib.ndpointer(dtype=np.int64,flags='C_CONTIGUOUS'); lib=C.CDLL(str(pathlib.Path(os.environ['PHYDB_STORAGE_LIB']).resolve()))
lib.p83_open.argtypes=[S,I,I];lib.p83_open.restype=H;lib.p83_close.argtypes=[H];lib.p83_error.restype=S
lib.p83_head.argtypes=[H,C.POINTER(L),H];lib.p83_publish.argtypes=[H,S,I,I,I]+[P]*6+[I,P,P,I,H,P,I];lib.p83_result_at.argtypes=[H,S,I,P,I,C.POINTER(I)];lib.p83_query_at.argtypes=[H,S,P,P,I,I,P,I,C.POINTER(I)];lib.p83_audit.argtypes=[H,S,S,P];lib.p83_prune.argtypes=[H,S,I,S,S,I];lib.p83_stats.argtypes=[H,P];lib.p83_cost_proof.argtypes=[H,S,I,H,I,C.POINTER(I)]
lib.p83_solve.argtypes=[I,I,I]+[P]*6+[I,P,I,C.POINTER(I)];lib.p83_check.argtypes=[I,I,I]+[P]*7+[I];lib.p83_result_header.argtypes=[I,P,I,P]
lib.p81_solve.argtypes=[I,I,I]+[P]*6+[I,P,I,C.POINTER(I),P];lib.p81_check.argtypes=[I,I,I]+[P]*6+[I,P,I]
zero=b'0'*64; key=Ed25519PrivateKey.from_private_bytes(bytes(range(32)));pub=key.public_key().public_bytes(Encoding.Raw,PublicFormat.Raw)
def sig(v,r,w):return key.sign(b'PHYDB83-CKPT'+struct.pack('<q',v)+bytes.fromhex(r.decode())+struct.pack('<q',w))
def arr(v):return np.ascontiguousarray(v,dtype=np.int64)
def args(xs,fs,es,b=None):
 n=len(xs);o=arr([0]+list(np.cumsum([len(x) for x in xs])));l,h=b or ([0]*n,[len(x)-1 for x in xs]);return n,int(o[-1]),len(es),o,arr(np.concatenate(xs)),arr(np.concatenate(fs)),arr(es).reshape(-1),arr(l),arr(h)
def raw(xs,fs,es,z):
 q=sum(int(f[r]) for f,r in zip(fs,z))
 for i,j,d,w in es:
  v=abs(int(xs[i][z[i]])-int(xs[j][z[j]]));
  if v>d:return -1
  q+=v*w
 return q
def brute(xs,fs,es,b):return min((v for z in itertools.product(*(range(l,h+1) for l,h in zip(*b))) if (v:=raw(xs,fs,es,z))>=0),default=-1)
def header(n,p):
 h=np.zeros(n+1,np.int64);assert lib.p83_result_header(n,p,len(p),h)==0;return h[:1] if h[0]<0 else h
buf=np.empty(2100000,np.int64)
def solve(a,flags):
 u=I();assert lib.p83_solve(*a,flags,buf,len(buf),C.byref(u))==0;return buf[:u.value].copy()
def ref(a):
 u=I();st=np.zeros(8,np.int64);assert lib.p81_solve(*a,2,buf,len(buf),C.byref(u),st)==0; p=buf[:u.value].copy();assert lib.p81_check(*a,2,p,len(p));return p[0]
def ok(rc):assert rc==0,lib.p83_error().decode()
class DB:
 def __init__(self,p,c=1,l=1):self.path=str(p);self.h=lib.p83_open(self.path.encode(),c,l);assert self.h,lib.p83_error()
 def close(self):lib.p83_close(self.h);self.h=None
 def head(self):v=L();r=C.create_string_buffer(65);ok(lib.p83_head(self.h,C.byref(v),r));return v.value,r.value
 def publish(self,a,boxes,flags=3,expected=None,crash=0,good=True):
  r=C.create_string_buffer(65);s=np.zeros(7,np.int64);l=arr([b[0] for b in boxes]).reshape(-1);h=arr([b[1] for b in boxes]).reshape(-1);rc=lib.p83_publish(self.h,self.head()[1] if expected is None else expected,*a,len(boxes),l,h,flags,r,s,crash)
  if not good:assert rc!=0;return
  ok(rc);return r.value,s.tolist()
 def result(self,r,j,n,good=True):
  h=np.empty(n+1,np.int64);u=I();rc=lib.p83_result_at(self.h,r,j,h,len(h),C.byref(u));
  if not good:assert rc!=0;return
  ok(rc);return h[:u.value].copy()
 def query(self,r,b,n,flags=3):
  u=I();ok(lib.p83_query_at(self.h,r,arr(b[0]),arr(b[1]),n,flags,buf,len(buf),C.byref(u)));return buf[:u.value].copy()
 def audit(self,r=None,good=True):
  s=np.zeros(2,np.int64);rc=lib.p83_audit(self.h,r or self.head()[1],pub,s)
  if not good:assert rc!=0;return
  ok(rc);return s.tolist()
 def prune(self,w,crash=0):v,r=self.head();ok(lib.p83_prune(self.h,r,w,pub,sig(v,r,w),crash))
 def stats(self):s=np.zeros(6,np.int64);ok(lib.p83_stats(self.h,s));return s.tolist()
 def size(self):
  with sqlite3.connect(self.path) as c:c.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchall()
  return os.path.getsize(self.path)
def random_box(xs,rng):return tuple(zip(*(sorted(rng.integers(0,len(x),2).tolist()) for x in xs)))
def safety():
 rng=np.random.default_rng(8300);s=Counter()
 for it in range(180):
  n=int(rng.integers(1,7));xs=[np.sort(rng.choice(np.arange(-6,7),int(rng.integers(1,5)),replace=False)) for _ in range(n)];fs=[rng.integers(0,20,len(x),dtype=np.int64) for x in xs];es=[(i,j,int(rng.integers(0,12)),int(rng.integers(0,5))) for i in range(n) for j in range(i+1,n) if rng.random()<.4];b=random_box(xs,rng);a=args(xs,fs,es,b);q=brute(xs,fs,es,b)
  for flags in (0,2,6):
   p=solve(a,flags);assert header(n,p)[0]==q and lib.p83_check(*a,p,len(p));s['pure_checks']+=1;s['pure_infeasible']+=q<0;s['pure_small']+=p[0]==1
   for bad in (np.r_[p,123],np.r_[99,p[1:]]):assert not lib.p83_check(*a,arr(bad),len(bad));s['pure_reject']+=1
 with tempfile.TemporaryDirectory() as tmp:
  for n in (4,17):
   path=pathlib.Path(tmp)/f'{n}.db';d=DB(path);xs=[np.arange(3,dtype=np.int64)]*n;es=[(i-1,i,2,1) for i in range(1,n)];base=([0]*n,[2]*n);roots=[]
   for v in range(32):
    # constant shift preserves full anchor; alternating random nonuniform changes for n=4.
    fs=[np.array([5,0,8],np.int64)+v for _ in xs]
    if n==4 and v%8==7:fs=[rng.integers(0,20,3,dtype=np.int64) for _ in xs]
    a=args(xs,fs,es);boxes=[([1]*n,[1]*n),([0]*n,[0]*n),random_box(xs,rng)];old=d.head()[1]
    # Invalid final box must not partially publish valid preceding queries.
    d.publish(a,boxes+[([0]*n,[3]*n)],good=False);assert d.head()[1]==old;s['atomic_reject']+=1
    if v:d.publish(a,boxes,expected=zero,good=False);assert d.head()[1]==old;s['stale_reject']+=1
    r,st=d.publish(a,boxes,flags=3);roots.append(r);s['batch_queries']+=st[0];s['transfer']+=st[1];s['small']+=st[2];s['large']+=st[3];s['infeasible']+=st[4]
    for j,b in enumerate([base]+boxes):
     q=brute(xs,fs,es,b) if n==4 else ref(args(xs,fs,es,b));h=d.result(r,j,n);assert h[0]==q;s['batch_verified']+=1
    b=boxes[-1];p=d.query(r,b,n);assert lib.p83_check(*args(xs,fs,es,b),p,len(p));s['historical_query']+=1
    if v%4==3:
     d.audit();d.prune(2);assert d.stats()[0]==2;assert d.audit()==[0,v];d.result(roots[0],0,n,good=False);s['prune']+=1;d.close();d=DB(path);assert d.audit()==[0,v];s['reopen']+=1
   d.close()
  # Explicit corruption of old retained anchor cost: fresh root trust does not permit bad anchor.
  path=pathlib.Path(tmp)/'corrupt.db';d=DB(path,0);xs=[np.arange(4)]*2;es=[(0,1,3,1)];a=args(xs,[np.array([0,2,3,4])]*2,es);r,_=d.publish(a,[],3);a=list(a);a[5]=a[5]+7;r2,st=d.publish(a,[],3);assert st[1]==1;d.prune(1);assert d.audit()==[0,1];d.close()
  with sqlite3.connect(path) as c:
   b=c.execute('SELECT b FROM obj WHERE t=65').fetchone()[0];oldcost=b[32:64];c.execute('UPDATE obj SET b=? WHERE h=?',(b'bad',oldcost));c.commit()
  d=DB(path,0);d.audit(good=False);d.result(r2,0,2,good=False);d.publish(a,[],good=False);s['corrupt_anchor_reject']+=3;d.close()
 print('SAFETY',dict(s),flush=True);return dict(s)
def crash_tests():
 import subprocess
 s=Counter();xs=[np.arange(3)]*2;es=[(0,1,2,1)];a=args(xs,[np.array([1,0,3])]*2,es);boxes=[([0,0],[0,0])]
 with tempfile.TemporaryDirectory() as tmp:
  for op in ('publish','prune'):
   for c in (1,2,3):
    p=pathlib.Path(tmp)/f'{op}{c}.db';d=DB(p);d.publish(a,boxes);d.publish(a,boxes);v,r=d.head();d.close()
    cp=subprocess.run([sys.executable,__file__,'child',str(p),op,str(c)],capture_output=True);assert cp.returncode==77,(cp.returncode,cp.stderr.decode());d=DB(p);vv,rr=d.head();assert vv==v+(op=='publish' and c==3);assert (rr==r)==(vv==v);d.audit();assert d.stats()[0]==(1 if op=='prune' and c==3 else vv+1);d.close();s['crash']+=1
 print('CRASH',dict(s),flush=True);return dict(s)
def child(path,op,c):
 d=DB(path);a=args([np.arange(3)]*2,[np.array([1,0,3])]*2,[(0,1,2,1)]);boxes=[([0,0],[0,0])]
 if op=='publish':d.publish(a,boxes,crash=c)
 else:d.prune(1,crash=c)
if __name__=='__main__':
 if len(sys.argv)>1 and sys.argv[1]=='child':child(sys.argv[2],sys.argv[3],int(sys.argv[4]))
 else:
  z={'safety':safety(),'crash':crash_tests()};pathlib.Path('stage83_safety.json').write_text(json.dumps(z,indent=2,default=int))
