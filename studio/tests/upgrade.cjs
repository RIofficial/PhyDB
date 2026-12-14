const {_electron}=require('playwright');
const fs=require('node:fs/promises');
const path=require('node:path');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
(async()=>{
 const root=path.resolve(__dirname,'..');
 const out=path.join(root,'test-output');
 await fs.mkdir(out,{recursive:true});
 const data=await fs.mkdtemp(path.join(out,'upgrade-test-'));
 const db=new DatabaseSync(path.join(data,'studio.sqlite'));
 const workspace={active:'legacy',dark:true,locale:'zh-CN',fold:[false,false,false],coords:[226,244,225],pins:{},
 tabs:[{kind:'sql',id:'legacy',text:'SELECT 246;',title:'legacy.sql'},{kind:'model',id:'legacy-model',modelId:'legacy-model-1',pane:'Costs',title:'beam_indoor',model:require('../sample/beam-model.json')}]};
 db.exec('CREATE TABLE kv(name TEXT PRIMARY KEY,data TEXT NOT NULL)');
 db.prepare("INSERT INTO kv VALUES('workspace',?)").run(JSON.stringify(workspace));
 db.close();
 const env={...process.env,PHYDB_STUDIO_TEST_DATA:data};
 delete env.ELECTRON_RUN_AS_NODE;delete env.STUDIO_PG_TOOLS;
 for(let round=0;round<2;round++){
 const app=await _electron.launch({executablePath:env.STUDIO_EXE||require('electron'),args:env.STUDIO_PACKAGED==='1'?[]:[root],env});
 try{
 const page=await app.firstWindow();page.setDefaultTimeout(6000);
 await page.locator('html[lang=zh-CN][data-theme=dark]').waitFor();
 assert.equal(await app.evaluate(({app})=>app.getVersion()),require('../package.json').version);
 if(env.STUDIO_CHECK_BUNDLED_TOOLS){
  const r=await page.evaluate(()=>window.studio.archiveToolsStatus());
  assert.ok(r.data.available&&r.data.directory.endsWith('Backup-Tools'));
 }
 if(!round){
  await page.locator('.guide').waitFor();
  assert.equal(await page.locator('.guide-heading p').textContent(), 'PhyDB Studio '+require('../package.json').version.replace(/^(\d+\.\d+)\.0$/, '$1'));
  await page.getByRole('tab',{name:'legacy.sql'}).click();
  await page.locator('.cm-content').filter({hasText:'SELECT 246;'}).waitFor();
  assert.equal(await page.locator('.draft-row').count(),1);
  await page.waitForTimeout(300);
 }else{
  await page.locator('.cm-content').filter({hasText:'SELECT 246;'}).waitFor();
 }
 }finally{await app.close();}
 }
 console.log('Migration passed: legacy tabs, dark, Chinese, help on first upgrade only.');
})().catch(e=>{console.error(e);process.exitCode=1;});
