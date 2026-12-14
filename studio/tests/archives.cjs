const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {Session}=require('../desktop/db.cjs');
const {ArchiveTools}=require('../desktop/archives.cjs');

async function main(){
  const password=(await fs.readFile(process.env.STUDIO_DB_CREDENTIAL,'utf8')).trim();
  const base={host:process.env.STUDIO_DB_HOST||'127.0.0.1',port:Number(process.env.STUDIO_DB_PORT||55629),
    user:process.env.STUDIO_DB_USER,database:process.env.STUDIO_DB_NAME||'studio_acceptance'};
  const suffix=randomUUID().replaceAll('-','').slice(0,16);
  const source='studio_src_'+suffix,target='studio_dest_'+suffix;
  const control=new Client({...base,ssl:false,password});
  const active=new Session();
  const archiver=new ArchiveTools();
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'studio-archive-test-'));
  const file=path.join(temp,'test.dump'), structure=path.join(temp,'structure.dump'), data=path.join(temp,'data.dump'), plain=path.join(temp,'structure.sql');
  const created=[];
  async function init(database){
    await control.query('CREATE DATABASE "'+database+'"');
    created.push(database);
    const client=new Client({...base,database,ssl:false,password});
    await client.connect();
    try{await client.query("CREATE EXTENSION phydb; CREATE EXTENSION phydb_evidence VERSION '1.15'");}
    finally{await client.end();}
  }
  try{
    await control.connect();
    await init(source);
    await init(target);
    const profile={...base,id:'archive-test',ssl:'disable',database:source};
    await active.open(profile,password);
    await active.execute({sql:"CREATE TABLE public.archive_row (id integer PRIMARY KEY, payload text); INSERT INTO public.archive_row VALUES (1,'round trip'); CREATE TABLE public.other_row (n integer)"});
    assert.equal((await archiver.tools()).available,true);
    await archiver.backup(active,profile.id,file);
    const table={scope:'table',schema:'public',table:'archive_row'};
    await archiver.backup(active,profile.id,structure,{...table,mode:'structure'});
    await archiver.backup(active,profile.id,data,{...table,mode:'data'});
    await archiver.backup(active,profile.id,plain,{scope:'schema',schema:'public',format:'plain',mode:'structure'});
    const sql=await fs.readFile(plain,'utf8');
    assert.match(sql,/CREATE TABLE public.archive_row/);
    assert.doesNotMatch(sql,/INSERT INTO|COPY public.archive_row|phydb_evidence/);
    const preview=await archiver.inspect(file);
    assert.match(preview.toc,/archive_row/);
    assert.doesNotMatch(preview.toc,/phydb_evidence/);
    await archiver.verify(preview);
    await assert.rejects(archiver.verify({...preview,bytes:0}),/changed/);
    const scoped=await archiver.inspect(structure);
    assert.match(scoped.toc,/archive_row/);
    assert.doesNotMatch(scoped.toc,/other_row|TABLE DATA/);
    const contents=await archiver.inspect(data);
    assert.match(contents.toc,/TABLE DATA/);
    await archiver.verify(contents);
    const signature=(await fs.readFile(file)).subarray(0,5);
    assert.equal(signature.toString(),'PGDMP');
    await active.open({...profile,database:target},password);
    await archiver.restore(active,profile.id,scoped,'structure');
    assert.deepEqual((await active.execute({sql:'SELECT * FROM public.archive_row'})).sets[0].rows,[]);
    await archiver.restore(active,profile.id,contents,'data');
    assert.equal((await active.execute({sql:"SELECT to_regclass('public.other_row')"})).sets[0].rows[0][0],null);
    assert.deepEqual((await active.execute({sql:'SELECT * FROM public.archive_row'})).sets[0].rows,[[1,'round trip']]);
    await assert.rejects(archiver.restore(active,profile.id,file),/already exists/);
    assert.deepEqual((await active.execute({sql:'SELECT * FROM public.archive_row'})).sets[0].rows,[[1,'round trip']]);
    await active.execute({sql:'DROP TABLE public.archive_row'});
    await archiver.restore(active,profile.id,preview);
    assert.deepEqual((await active.execute({sql:'SELECT * FROM public.archive_row'})).sets[0].rows,[[1,'round trip']]);
    assert.equal((await active.execute({sql:"SELECT to_regclass('public.other_row')"})).sets[0].rows[0][0],'other_row');
    console.log('Native archive acceptance passed: database/schema/table scopes, SQL and custom exports, inspected and decoded archives, structure-only and data-only restores, and rollback on conflict.');
  }finally{
    await active.close();
    for(const db of created)await control.query('DROP DATABASE "'+db+'"');
    await control.end();
    for(const archive of [file,structure,data,plain])await fs.rm(archive,{force:true});
    await fs.rmdir(temp);
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
