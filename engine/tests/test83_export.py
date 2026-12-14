import test83 as t, ctypes as C, numpy as np, pathlib, tempfile, struct,json

t.lib.p83_export_model_cost.argtypes=[t.H,t.S,t.H,t.I,C.POINTER(t.I)]
def export(d,r):
 u=t.I();t.ok(t.lib.p83_export_model_cost(d.h,r,None,0,C.byref(u)));b=C.create_string_buffer(u.value);t.ok(t.lib.p83_export_model_cost(d.h,r,b,len(b),C.byref(u)));return b.raw[:u.value]
def main():
 out={}
 with tempfile.TemporaryDirectory() as tmp:
  p=pathlib.Path(tmp)/'large.db';n=1024;xs=[np.arange(8,dtype=np.int64)]*n;fs=[np.array([5,4,0,7,8,9,10,11],np.int64)]*n;es=[((i-1)//2,i,7,1) for i in range(1,n)];a=t.args(xs,fs,es);boxes=[([2]*n,[2]*n),([0]*n,[0]*n)];d=t.DB(p)
  for v in range(3):
   ar=list(a);ar[5]=a[5]+v;r,st=d.publish(ar,boxes,flags=1);assert d.result(r,0,n)[0]==n*v;assert d.result(r,1,n)[0]==n*v;assert d.result(r,2,n)[0]==n*(5+v);assert st[1]==(2 if v else 1);b=export(d,r);m,c=struct.unpack_from('<qq',b);assert len(b)==16+m+c;model=np.frombuffer(b[16:16+m],'<i8');f=np.frombuffer(b[16+m:],'<i8');assert np.array_equal(model,np.concatenate([t.arr(ar[:3]),ar[3],ar[4],ar[6],ar[7],ar[8]]));assert np.array_equal(f,ar[5]);pr=d.query(r,boxes[1],n,flags=1);assert t.lib.p83_check(*ar[:7],t.arr(boxes[1][0]),t.arr(boxes[1][1]),pr,len(pr));u=t.I();sm=C.create_string_buffer(1);assert t.lib.p83_export_model_cost(d.h,r,sm,1,C.byref(u))!=0;d.audit();d.prune(1)
  d.close();d=t.DB(p);assert d.audit()==[0,2];d.close();out['large_variables']=n;out['large_labels']=n*8;out['large_batch_queries']=9;out['export_roundtrips']=3;out['export_short_buffer_reject']=3
  p=pathlib.Path(tmp)/'maxbatch.db';d=t.DB(p);a=t.args([np.arange(3)]*4,[np.array([1,0,3])]*4,[]);boxes=[([1]*4,[1]*4)]*64;r,st=d.publish(a,boxes,flags=1);assert st[0]==65 and st[1]==64;forbidden=boxes+[boxes[0]];d.publish(a,forbidden,good=False);assert d.head()[1]==r;assert d.result(r,64,4)[0]==0;d.result(r,65,4,good=False);d.audit();d.close();out['max_batch_queries']=65;out['batch_cap_reject']=1;out['query_index_reject']=1
 print('EXPORT',out);pathlib.Path('stage83_export.json').write_text(json.dumps(out,indent=2))
if __name__=='__main__':main()
