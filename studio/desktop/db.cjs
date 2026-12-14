const { Client, Query, escapeIdentifier } = require('pg');
const Cursor = require('pg-cursor');
const { performance } = require('node:perf_hooks');

const arrays = (start, count) => Array.from({length: count}, (_, i) => '$'+(start+i)+'::bigint[]').join(',');
const hex = (input, bytes = 32) => {
  if (typeof input !== 'string' || input.length !== bytes*2 || !/^[a-f0-9]+$/i.test(input)) throw Error('Expected a '+bytes+'-byte hexadecimal value');
  return Buffer.from(input,'hex');
};
const uuid = (x) => {
  if (typeof x !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(x)) throw Error('Enter a valid model UUID');
  return x;
};
const number = (x,min,max) => {
  if (typeof x === 'string' && /^\d+$/.test(x)) x=Number(x);
  if (!Number.isSafeInteger(x)||x<min||x>max) throw Error('Expected an integer between '+min+' and '+max);
  return x;
};
function validate(m) {
  if (!m || !Array.isArray(m.offsets) || !Array.isArray(m.labels) || !Array.isArray(m.costs) || !Array.isArray(m.edges) ||
      !Array.isArray(m.lower) || !Array.isArray(m.upper)) throw Error('Model requires offsets, labels, costs, edges, lower and upper arrays');
  const n=number(m.lower.length,1,1024), k=number(m.labels.length,n,60000);
  if (m.offsets.length!==n+1 || m.offsets[0]!==0 || m.offsets[n]!==k || m.costs.length!==k || m.upper.length!==n) throw Error('Model vector sizes disagree');
  const keys=new Set();
  for(let i=0;i<n;i++) {
    const a=number(m.offsets[i],0,k-1), b=number(m.offsets[i+1],a+1,k);
    for(let j=a;j<b;j++) {
      number(m.labels[j],-4e9,4e9);number(m.costs[j],0,1e11);
      if(j>a&&m.labels[j]<=m.labels[j-1]) throw Error('Candidate labels must strictly increase within each variable');
    }
    number(m.lower[i],0,b-a-1);number(m.upper[i],m.lower[i],b-a-1);
  }
  if(m.edges.length>n*(n-1)/2) throw Error('Too many relationships');
  for(const edge of m.edges) {
    if(!Array.isArray(edge)||edge.length!==4) throw Error('Each edge needs two indices, maximum difference and weight');
    const [a,b,d,w]=edge;
    number(a,0,n-1);number(b,a+1,n-1);number(d,0,8e9);number(w,0,1e6);
    const key=a+':'+b;if(keys.has(key)) throw Error('Duplicate edge '+key);keys.add(key);
  }
  const rl=m.restrictedLower??[], rh=m.restrictedUpper??[];
  if(!Array.isArray(rl)||!Array.isArray(rh)||rl.length!==rh.length||rl.length%n||rl.length>64*n) throw Error('Restrictions must contain complete nested boxes (maximum 64)');
  for(let i=0;i<rl.length;i++){number(rl[i],m.lower[i%n],m.upper[i%n]);number(rh[i],rl[i],m.upper[i%n]);}
  return [m.offsets,m.labels,m.costs,m.edges.flat(),m.lower,m.upper,rl,rh];
}
function dependencies(tag, buffer, n) {
  const hash=(at)=>buffer.subarray(at,at+32).toString('hex');
  const item=(type,at)=>({type,hash:hash(at)});
  if(tag==='V'&&buffer.length===144) return {version:buffer.readBigInt64LE().toString(),labels:buffer.readBigInt64LE(8).toString(),links:[item('Parent',16),item('M',48),item('Cost',80),item('Q',112)]};
  if(tag==='A'&&buffer.length===96) return {links:[item('M',0),item('Cost',32),item('P',64)]};
  if(tag==='N'&&buffer.length===64) return {links:[item('Cost',0),item('Cost',32)]};
  if(tag==='Q'&&buffer.length>=40&&Number.isInteger(n)&&n>0){
    const count=Number(buffer.readBigInt64LE(32)), stride=16*n+32;
    if(count>0&&count<=65&&buffer.length===40+count*stride)
      return {queries:count,links:[item('A',0),...Array.from({length:count},(_,i)=>item('P',40+i*stride+16*n))]};
  }
  if(tag==='P'&&buffer.length>=16) return {packetKind:buffer.readBigInt64LE().toString(),words:buffer.length/8};
  if(tag==='M'&&buffer.length>=24) return {variables:buffer.readBigInt64LE().toString(),labels:buffer.readBigInt64LE(8).toString(),edges:buffer.readBigInt64LE(16).toString()};
  return {};
}
function config(p,password) {
  const host=String(p.host??'').trim(), user=String(p.user??'').trim(), database=String(p.database??'').trim();
  if(!host||!user||!database||p.host?.length>250||user.length>250||database.length>250) throw Error('Host, database and user are required');
  if(!['disable','verify-full','require'].includes(p.ssl)) throw Error('Unknown SSL mode');
  const ssl=p.ssl==='disable'?false:{rejectUnauthorized:p.ssl==='verify-full',...(p.ca?{ca:p.ca}:{})};
  return {host,user,database,password,port:number(p.port,1,65535),ssl,application_name:'PhyDB Studio',
    connectionTimeoutMillis:6000,statement_timeout:60000,keepAlive:true};
}
function cell(v){if(Buffer.isBuffer(v))return '\\x'+v.toString('hex'); if(v instanceof Date)return v.toISOString(); return v;}
function result(r,rows) {
  return {columns:r.fields.map(f=>({name:f.name,oid:f.dataTypeID})),rows:rows.map(row=>row.map(cell)),command:r.command??'',rowCount:r.rowCount??rows.length};
}
class Session {
  constructor(onState=()=>{}) { this.state='I';this.onState=onState;this.client=null;this.cursor=null;this.running=false; }
  async open(p,password) {
    if(this.connecting)throw Error('A PhyDB connection is already being tested');
    const c=new Client(config(p,password));
    this.connecting=true;
    c.connection.on('readyForQuery',m=>{if(this.client===c){this.state=m.status;this.onState({connected:true,transaction:this.state});}});
    const ended=(err)=>{
      if(this.client===c){
        this.client=null;this.cursor=null;this.info=null;this.password=null;this.state='I';
        this.onState({connected:false,transaction:'I',error:err?.message});
      }
    };
    c.on('error',ended);c.on('end',ended);
    try{
      await c.connect();
      const info=(await c.query("SELECT current_database() AS database, current_user AS username, current_setting('server_version') AS server, pg_backend_pid() AS pid")).rows[0];
      const ext=(await c.query("SELECT e.extname,e.extversion,n.nspname FROM pg_extension e JOIN pg_namespace n ON n.oid=e.extnamespace ORDER BY 1")).rows;
      const physical=ext.find(x=>x.extname==='phydb')?.nspname;
      const evidence=ext.find(x=>x.extname==='phydb_evidence')?.extversion;
      if(!physical||evidence!=='1.15'){
        const error=new Error('A compatible PhyDB Server 1.0 database is required.');
        error.code='PHYDB_REQUIRED';
        throw error;
      }
      await this.close();
      this.client=c;this.profile=p;this.password=password;
      this.info={...info,extensions:ext,physical,evidence};
      this.onState({connected:true,transaction:this.state});
      return this.info;
    }catch(error){
      await c.end().catch(()=>{});
      throw error;
    }finally{this.connecting=false;}
  }
  async closeCursor(){const cursor=this.cursor;this.cursor=null;if(cursor)await cursor.close();}
  async close(){
    if(this.running) throw Error('Cancel the active query before disconnecting');
    const c=this.client;this.cursor=null;this.client=null;this.state='I';this.info=null;this.password=null;
    if(c) await c.end();
    this.onState({connected:false,transaction:'I'});
  }
  need(){if(!this.client)throw Error('Connect to PhyDB first');return this.client;}
  async run(action,keepCursor=false){
    this.need();
    if(this.running)throw Error('A query is already running on this session');
    this.running=true;
    try{if(!keepCursor)await this.closeCursor();return await action(this.need());}
    finally{this.running=false;}
  }
  async cancel(){
    const active=this.need();
    if(!this.running)return false;
    const c=new Client(config(this.profile,this.password));c.on('error',()=>{});
    try{await c.connect();return (await c.query('SELECT pg_cancel_backend($1) AS sent',[active.processID])).rows[0].sent;}
    finally{await c.end();}
  }
  async execute({sql,params=[],stream=false}){
    if(typeof sql!=='string'||!sql.trim()||sql.length>2e6||!Array.isArray(params)||params.length>1000)throw Error('Invalid SQL or parameters');
    return this.run(async c=>{
      const t=performance.now();
      if(stream){
        const cursor=c.query(new Cursor(sql,params,{rowMode:'array'}));
        this.cursor=cursor;
        try{return await this.page(cursor,t);}catch(e){this.cursor=null;throw e;}
      }
      const q=new Query({text:sql, ...(params.length?{values:params}:{}),rowMode:'array'});
      const data=new Map();let collected=0;
      const records=await new Promise((resolve,reject)=>{
        q.on('row',(row,r)=>{if(collected<10000){if(!data.has(r))data.set(r,[]);data.get(r).push(row);collected++;}});
        q.once('error',reject);q.once('end',resolve);c.query(q);
      });
      const sets=(Array.isArray(records)?records:[records]).map(r=>result(r,data.get(r)??[]));
      return {sets,elapsed:performance.now()-t,more:false,transaction:this.state};
    });
  }
  async page(cursor,t=performance.now()){
    const rows=await cursor.read(250);
    const more=rows.length===250;
    const r=cursor._result;
    if(!more)await this.closeCursor();
    return {sets:[result(r,rows)],elapsed:performance.now()-t,more,transaction:this.state};
  }
  next(){if(!this.cursor)throw Error('The result cursor is closed');return this.run(()=>this.page(this.cursor),true);}
  query(text,params=[]){return this.run(async c=>(await c.query(text,params)).rows);}
  catalog(){
    return this.run(async c=>{
      const [schemas,relations,functions,extensions]=[
        await c.query("SELECT nspname AS name FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname <> 'information_schema' AND has_schema_privilege(oid,'USAGE') ORDER BY 1"),
        await c.query("SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND has_schema_privilege(n.oid,'USAGE') ORDER BY 1,2 LIMIT 3000"),
        await c.query("SELECT n.nspname AS schema,p.proname AS name,pg_get_function_identity_arguments(p.oid) AS signature FROM pg_proc p JOIN pg_namespace n ON p.pronamespace=n.oid WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' AND left(p.proname,1)<>'_' AND has_function_privilege(p.oid,'EXECUTE') ORDER BY 1,2 LIMIT 2000"),
        await c.query('SELECT extname AS name,extversion AS version FROM pg_extension ORDER BY 1')
       ];
      return {schemas:schemas.rows,relations:relations.rows,functions:functions.rows,extensions:extensions.rows};
    });
  }
  physical(){if(!this.info?.physical)throw Error('The phydb computation extension is unavailable on this connection');return escapeIdentifier(this.info.physical);}
  evidence(){if(this.info?.evidence!=='1.15')throw Error('A compatible PhyDB Server 1.0 database is required.');}
  async solve(m){
    const schema=this.physical(), a=validate(m);
    return this.run(async c=>{
      const t=performance.now();
      const v=await c.query('SELECT query_index,objective,ranks,packet FROM '+schema+'.phydb_solve_batch('+arrays(1,8)+') ORDER BY query_index',a);
      return {items:v.rows,elapsed:performance.now()-t};
    });
  }
  async verify({model,packet,index}){
    const schema=this.physical(),a=validate(model), n=a[4].length;
    const i=number(index,0,a[6].length/n);
    if(!Array.isArray(packet)||packet.length>4194304||packet.some(x=>! /^-?\d+$/.test(String(x))))throw Error('Invalid certificate packet');
    const box=i?[a[6].slice((i-1)*n,i*n),a[7].slice((i-1)*n,i*n)]:a.slice(4,6);
    return this.run(async c=>{const t=performance.now();const r=await c.query('SELECT '+schema+'.phydb_verify('+arrays(1,7)+') AS verified',[...a.slice(0,4),...box,packet]);return {...r.rows[0],elapsed:performance.now()-t};});
  }
  async publish({model,id,root}){
    this.evidence();const a=validate(model);
    return this.run(async c=>{
      if(this.state!=='I')throw Error('End the manual transaction before publishing a committed evidence version');
      const t=performance.now(), r=await c.query('SELECT encode(phydb_evidence.publish($1::uuid,$2::bytea,'+arrays(3,8)+",true),'hex') AS root",[uuid(id),hex(root),...a]);
      return {...r.rows[0],elapsed:performance.now()-t};
    });
  }
  listModels(){
    this.evidence();
    return this.query("SELECT m.id::text AS id,h.version::text AS version,encode(h.root,'hex') AS root,encode(m.model_hash,'hex') AS model_hash FROM phydb_evidence._models m JOIN phydb_evidence._heads h USING(id) WHERE m.owner_oid=session_user::regrole::oid ORDER BY m.id LIMIT 1000");
  }
  history({id,offset=0,search='' }){
    this.evidence();
    return this.query("SELECT v.version::text AS version,encode(v.root,'hex') AS root,encode(substring(v.payload,17,32),'hex') AS parent,encode(v.cost_hash,'hex') AS cost,encode(v.bundle_hash,'hex') AS bundle FROM phydb_evidence._manifest_rows v JOIN phydb_evidence._models m USING(id) WHERE v.id=$1 AND m.owner_oid=session_user::regrole::oid AND (v.version::text LIKE $3 OR encode(v.root,'hex') LIKE $3) ORDER BY v.version DESC LIMIT 100 OFFSET $2",[uuid(id),number(offset,0,10000000),String(search).slice(0,64)+'%']);
  }
  floor(id){
    this.evidence();
    return this.query("SELECT f.version::text AS version,f.earliest::text AS earliest, f.requested_window,encode(f.signer,'hex') AS signer, encode(f.signature,'hex') AS signature,encode(f.root,'hex') AS root FROM phydb_evidence._floor f JOIN phydb_evidence._models m USING(id) WHERE f.id=$1 AND m.owner_oid=session_user::regrole::oid",[uuid(id)]);
  }
  objects({id,offset=0,tag=''}){
    this.evidence();
    return this.query("SELECT encode(o.hash,'hex') AS hash,o.tag,o.codec,o.raw_length,octet_length(o.payload) AS stored FROM phydb_evidence._objects o JOIN phydb_evidence._models m USING(id) WHERE o.id=$1 AND m.owner_oid=session_user::regrole::oid AND ($3='' OR o.tag=$3) ORDER BY o.hash LIMIT 100 OFFSET $2",[uuid(id),number(offset,0,10000000),String(tag).slice(0,1)]);
  }
  object({id,hash,tag}){
    this.evidence();
    return this.run(async c=>{
      const input=[uuid(id),hex(hash)];
      const found=(await c.query("SELECT tag,codec,raw_length,octet_length(payload) AS stored FROM phydb_evidence._objects o JOIN phydb_evidence._models m USING(id) WHERE o.id=$1 AND o.hash=$2 AND m.owner_oid=session_user::regrole::oid UNION ALL SELECT 'V',0,144,144 FROM phydb_evidence._manifest_rows v JOIN phydb_evidence._models m USING(id) WHERE v.id=$1 AND v.root=$2 AND m.owner_oid=session_user::regrole::oid LIMIT 1",input)).rows[0];
      if(!found)throw Error('Object not visible or absent. Internal evidence inspection requires database grants.');
      if(tag&&found.tag!==tag)throw Error('Object type differs from its reference');
      const r=await c.query("SELECT phydb_evidence._get($1,$2,$3) AS bytes,(phydb_evidence._read_model(m.id,m.model_hash)).n AS n FROM phydb_evidence._models m WHERE id=$1 AND owner_oid=session_user::regrole::oid",[...input,found.tag]);
      const data=r.rows[0]?.bytes;
      if(!Buffer.isBuffer(data))throw Error('Canonical payload is unavailable');
      const contentHash=require('node:crypto').createHash('sha256').update(found.tag,'ascii').update(data).digest('hex');
      if(contentHash!==hash.toLowerCase())throw Error('Canonical content address differs');
      return {...found,hash,raw:data.subarray(0,65536).toString('hex'),previewBytes:Math.min(65536,data.length),verified:true,...dependencies(found.tag,data,r.rows[0].n)};
    });
  }
  historical({id,root,index=0}){
    this.evidence();
    return this.run(async c=>{const t=performance.now();const r=await c.query('SELECT phydb_evidence.result_at($1::uuid,$2::bytea,$3::int) AS result',[uuid(id),hex(root),number(index,0,64)]);return {result:r.rows[0].result,elapsed:performance.now()-t};});
  }
  audit({id,root,earliest,signer}){
    this.evidence();
    return this.run(async c=>{const t=performance.now();const r=await c.query('SELECT phydb_evidence.audit($1::uuid,$2::bytea,$3::bigint,$4::bytea)::text AS versions',[uuid(id),hex(root),number(earliest,0,Number.MAX_SAFE_INTEGER),signer?hex(signer):null]);return {...r.rows[0],elapsed:performance.now()-t,signed:Boolean(signer)};});
  }
  compare({id,first,second,index=0}){
    this.evidence();
    return this.run(async c=>{
      const t=performance.now(), items=[];
      for(const root of [first,second]){
        const p=[uuid(id),hex(root),number(index,0,64)];
        const header=(await c.query('SELECT phydb_evidence.result_at($1::uuid,$2::bytea,$3::int) AS result',p)).rows[0].result;
        const details=(await c.query(`
          SELECT phydb_evidence._costs(v.id,v.cost_hash,(phydb_evidence._read_model(m.id,m.model_hash)).k) AS costs,
                 encode(m.model_hash,'hex') AS model, encode(v.cost_hash,'hex') AS cost,
                 encode(v.bundle_hash,'hex') AS bundle,
                 phydb_evidence._get(v.id,v.bundle_hash,'Q') AS payload,
                 (phydb_evidence._read_model(m.id,m.model_hash)).n AS n
          FROM phydb_evidence._manifest_rows v JOIN phydb_evidence._models m USING(id)
          WHERE v.id=$1 AND v.root=$2 AND m.owner_oid=session_user::regrole::oid
        `,p.slice(0,2))).rows[0];
        if(!details)throw Error('Version manifest is unavailable');
        const {costs,model,cost,bundle,payload,n}=details;
        const references=dependencies('Q',payload,n);
        const addresses={model,cost,bundle,anchor:references.links?.[0]?.hash};
        items.push({root,header,costs,addresses});
      }
      return {items,elapsed:performance.now()-t};
    });
  }
  monitor(){
    return this.run(async c=>{
      const requests=[
        ['activity',"SELECT pid,usename,application_name,state,wait_event_type,wait_event,query_start::text,left(query,250) AS query FROM pg_stat_activity WHERE datname=current_database() ORDER BY pid LIMIT 500"],
        ['relations',"SELECT schemaname,relname,pg_total_relation_size(relid)::text AS bytes FROM pg_stat_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 200"],
        ['wal',"SELECT wal_records::text,wal_fpi::text,wal_bytes::text FROM pg_stat_wal"],
        ['database',"SELECT numbackends,xact_commit::text,xact_rollback::text,deadlocks::text FROM pg_stat_database WHERE datname=current_database()"]
      ];
      const output={};
      for(const [name,statement] of requests){
        try{output[name]={rows:(await c.query(statement)).rows};}catch(e){output[name]={rows:[],error:e.message};}
      }
      return output;
    });
  }
}
module.exports={Session,validate,dependencies,hex,config};
