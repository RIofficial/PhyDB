const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFile}=require('node:fs/promises');
const {Session}=require('../desktop/db.cjs');
const tables=require('../desktop/relations.cjs');
const {parseCsv,writeCsv}=require('../desktop/table-csv.cjs');

async function main(){
  const db=new Session();
  const schema='studio_check_'+randomUUID().replaceAll('-','');
  const ref={profileId:'tables-acceptance',schema,name:'order "items"',kind:'r'};
  const password=(await readFile(process.env.STUDIO_DB_CREDENTIAL,'utf8')).trim();
  await db.open({id:ref.profileId,host:process.env.STUDIO_DB_HOST||'127.0.0.1',port:Number(process.env.STUDIO_DB_PORT||55629),
    database:process.env.STUDIO_DB_NAME||'studio_acceptance',user:process.env.STUDIO_DB_USER,ssl:'disable'},password);
  let created=false;
  try{
    await tables.applyDesign(db,{...ref,action:'schema'});
    created=true;
    await tables.applyDesign(db,{...ref,action:'table',columns:[
      {name:'id',type:'bigint',primary:true},{name:'note',type:'text'},{name:'nullable',type:'text'}
    ]});
    let meta=await tables.metadata(db,ref);
    assert.deepEqual(meta.primaryKey,['id']);
    assert.equal(meta.indexes[0].primary,true);
    assert.ok(meta.constraints.some(item=>item.definition.startsWith('PRIMARY KEY')));
    await tables.applyDesign(db,{...ref,action:'column',oid:meta.oid,columns:[{name:'amount',type:'numeric'}]});
    meta=await tables.metadata(db,ref);
    assert.equal(meta.columns.at(-1).name,'amount');
    const rowRef={...ref,oid:meta.oid};
    const row=await tables.changeRow(db,{...rowRef,mode:'insert',fields:[
      {name:'id',value:'9007199254740993'},{name:'note',value:"a,b\nline \"quoted\""}, {name:'nullable',value:null}
    ]});
    assert.equal(row.count,1);
    let page=await tables.page(db,{...ref,offset:0,limit:1,filter:{column:'note',operator:'contains',value:'a,b'}});
    assert.equal(page.rows[0].values[0],'9007199254740993');
    assert.equal(page.rows[0].values[2],null);
    const old=page.rows[0].token;
    await tables.changeRow(db,{...rowRef,mode:'update',token:old,fields:[{name:'amount',value:'12345.000000000001'}]});
    await assert.rejects(tables.changeRow(db,{...rowRef,mode:'update',token:old,fields:[{name:'amount',value:'2'}]}),/row changed/);
    await db.execute({sql:'BEGIN'});
    await assert.rejects(tables.importTable(db,{...rowRef,source:'id,note\n2,a\n2,b'}),{code:'23505'});
    assert.equal(db.state,'T');
    assert.equal((await tables.page(db,{...ref,offset:0,limit:1,filter:{column:'id',operator:'equals',value:'2'}})).rows.length,0);
    await tables.importTable(db,{...rowRef,source:'id,note\n2,""\n3,'});
    assert.equal((await tables.page(db,{...ref,offset:0,limit:1})).more,true);
    await db.execute({sql:'ROLLBACK'});
    assert.equal((await tables.page(db,{...ref,offset:0,limit:5})).rows.length,1);
    const source='id,note\n2,""\n3,';
    assert.deepEqual(await tables.previewImport(db,{...rowRef,source}),{columns:['id','note'],rows:[['2',''],['3',null]],count:2});
    assert.equal((await tables.importTable(db,{...rowRef,source})).count,2);
    const exported=await tables.exportTable(db,{...ref,sort:{column:'id',direction:'asc'}});
    assert.equal(parseCsv(exported).data[0][1],'');
    assert.equal(parseCsv(exported).data[1][1],null);
    assert.equal(parseCsv(exported).data[2][3],'12345.000000000001');
    assert.equal(parseCsv(writeCsv([['a','b'],['x\r\n""',null]])).data[0][0],'x\r\n""');
    page=await tables.page(db,{...ref,offset:0,limit:2,filter:{column:'id',operator:'equals',value:'2'}});
    await tables.changeRow(db,{...rowRef,mode:'delete',token:page.rows[0].token});
    assert.equal((await tables.page(db,{...ref,offset:0,limit:10})).rows.length,2);
    assert.throws(()=>tables.page(db,{...ref,profileId:'other',offset:0,limit:10}),/profile/);
    console.log('Table acceptance passed: design, metadata, exact numerics, filtering, paging, CRUD, stale-row rejection, CSV and atomic rollback.');
  }finally{
    if(created)await db.execute({sql:'DROP SCHEMA "'+schema+'" CASCADE'});
    await db.close();
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
