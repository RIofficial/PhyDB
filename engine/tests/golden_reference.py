"""Deterministic format-83 vector, generated once from the frozen reference.
Use --generate only to create a new versioned fixture, not in acceptance tests.
The deterministic signing key in test83 is for tests only.
"""
import json, hashlib, sqlite3, pathlib, tempfile, sys, zlib
import numpy as np
import test83 as t

FIXTURE=pathlib.Path(__file__).resolve().parent/'fixtures'/'format83.json'

def run(compress):
    with tempfile.TemporaryDirectory() as tmp:
        path=pathlib.Path(tmp)/'golden.db'; d=t.DB(path,compress,1)
        xs=[np.arange(3)]*2; es=[(0,1,1,1)]
        costs=[[4,0,8,4,0,8],[5,1,9,5,1,9],[0,9,10,0,9,10]]
        boxes=[([1,1],[1,1]),([0,2],[0,2])]
        result={'format':83,'layout':'merkle','offsets':[0,3,6],'labels':[0,1,2,0,1,2],'edges':[[0,1,1,1]],'base_lower':[0,0],'base_upper':[2,2],'restrictions':[[l,h] for l,h in boxes],'versions':[]}
        for v,f in enumerate(costs):
            a=t.args(xs,[np.array(f[:3]),np.array(f[3:])],es)
            r,st=d.publish(a,boxes,flags=1)
            hs=[d.result(r,j,2).tolist() for j in range(3)]
            expected=[t.brute(xs,[np.array(f[:3]),np.array(f[3:])],es,b) for b in [([0,0],[2,2])]+boxes]
            assert [h[0] for h in hs]==expected
            d.audit()
            result['versions'].append({'version':v,'costs':f,'root':r.decode(),'headers':hs,'stats':st})
            if v==1:
                d.prune(1); assert d.stats()[0]==1; assert d.audit()==[0,1]
                with sqlite3.connect(path) as c:
                    result['after_v1_prune']={'retained_versions':[v for v, in c.execute('SELECT v FROM ver ORDER BY v')], 'anchor_hashes':[h.hex() for h, in c.execute('SELECT h FROM obj WHERE t=65 ORDER BY h')]}
                assert len(result['after_v1_prune']['anchor_hashes'])==1
        with sqlite3.connect(path) as c:
            objects=[]
            for h,tag,encoding,n,p in c.execute('SELECT h,t,z,n,b FROM obj ORDER BY h'):
                raw=zlib.decompress(p) if encoding else p
                assert len(raw)==n and hashlib.sha256(bytes([tag])+raw).digest()==h
                objects.append({'hash':h.hex(),'tag':chr(tag),'raw_hex':raw.hex()})
            result['final_objects']=objects
        d.close();return result

if __name__=='__main__':
    raw=run(0); assert raw==run(1),'compression changed canonical state'
    if '--generate' in sys.argv: FIXTURE.write_text(json.dumps(raw,indent=2)+'\n')
    else: assert raw==json.loads(FIXTURE.read_text()),'golden format mismatch'
    print('golden format-83 PASS: 3 versions x 2 layouts of encoding, 9 results per encoding, 1 anchor-retention check per encoding')
