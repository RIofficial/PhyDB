const { DatabaseSync }=require('node:sqlite');
const endpointKeys=['host','port','database','user','ssl','ca'];
const endpoint=(profile,key)=>String(profile[key]??'').trim();

class Store {
  constructor(path,safe) {
    this.safe=safe;
    this.db=new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS kv(name TEXT PRIMARY KEY,data TEXT NOT NULL); CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY,data TEXT NOT NULL,credential BLOB,last_used TEXT); CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, ts TEXT NOT NULL, profile TEXT, statement TEXT, elapsed REAL, status TEXT)");
  }
  get(k,fallback=null){const v=this.db.prepare('SELECT data FROM kv WHERE name=?').get(k);return v?JSON.parse(v.data):fallback;}
  set(k,v){this.db.prepare('INSERT INTO kv VALUES (?,?) ON CONFLICT(name) DO UPDATE SET data=excluded.data').run(k,JSON.stringify(v));}
  entries(){
    return this.db.prepare('SELECT id,data,credential IS NOT NULL AS remembered,last_used FROM profiles ORDER BY last_used DESC,id')
      .all().map(r=>({...JSON.parse(r.data),id:r.id,remembered:Boolean(r.remembered),lastUsed:r.last_used}));
  }
  profiles(){return this.entries().filter(p=>p.verifiedPhyDB===true);}
  findConnection(profile){
    const stored=this.entries();
    const matches=stored.filter(p=>endpointKeys.every(key=>endpoint(p,key)===endpoint(profile,key)));
    return {match:matches.find(p=>p.id===profile.id)??matches[0],idUsed:stored.some(p=>p.id===profile.id)};
  }
  password(id){const r=this.db.prepare('SELECT credential FROM profiles WHERE id=?').get(id);return r?.credential?this.safe.decryptString(Buffer.from(r.credential)):undefined;}
  profile(profile,password,remember){
    const {id,name,host,port,database,user,ssl,ca}=profile;
    const previous=this.db.prepare('SELECT credential FROM profiles WHERE id=?').get(id);
    if(remember&&password&&!this.safe.isEncryptionAvailable())throw Error('The system credential store is unavailable');
    const encrypted=remember===null?previous?.credential??null:
      remember?(password?this.safe.encryptString(password):previous?.credential??null):null;
    this.db.prepare('INSERT INTO profiles VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,credential=excluded.credential,last_used=excluded.last_used').run(id,JSON.stringify({id,name,host,port,database,user,ssl,ca,verifiedPhyDB:true}),encrypted,new Date().toISOString());
  }
  erase(id){this.db.prepare('DELETE FROM profiles WHERE id=?').run(id);}
  record(profile,text,elapsed,status){
    this.db.prepare('INSERT INTO history(ts,profile,statement,elapsed,status) VALUES (?,?,?,?,?)').run(new Date().toISOString(),profile??null,text.slice(0,16000),elapsed,status);
    this.db.exec('DELETE FROM history WHERE id <= (SELECT coalesce(max(id),0)-500 FROM history)');
  }
  recent(){return this.db.prepare('SELECT * FROM history ORDER BY id DESC LIMIT 200').all();}
}
module.exports={Store};
