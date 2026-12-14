const { _electron: electron } = require('playwright');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const {exerciseTables}=require('./desktop-tables.cjs');
const {DatabaseSync}=require('node:sqlite');
const {mkdir,readFile}=require('node:fs/promises');
const path=require('node:path');
const root=path.resolve(__dirname,'..');
const out=process.env.STUDIO_TEST_OUTPUT||path.join(root,'test-output');
const tag='ui-'+Date.now();
const actual=process.env.STUDIO_EXE;
const data=path.join(out,tag);
async function launch(){
  await mkdir(data,{recursive:true});
  const env={...process.env,PHYDB_STUDIO_TEST_DATA:data};
  delete env.ELECTRON_RUN_AS_NODE;
  return electron.launch({executablePath:actual||require('electron'),args:[...(actual&&process.env.STUDIO_PACKAGED==='1'?[]:[root]),...(process.env.STUDIO_WSL_TEST==='1'?['--disable-gpu']:[])],env,timeout:35000});
}
async function run(){
 const password=(await readFile(process.env.STUDIO_DB_CREDENTIAL,'utf8')).trim();
 await mkdir(data,{recursive:true});
 const legacy=new DatabaseSync(path.join(data,'studio.sqlite'));
 legacy.exec('CREATE TABLE profiles(id TEXT PRIMARY KEY,data TEXT NOT NULL,credential BLOB,last_used TEXT)');
 const endpoint={host:process.env.STUDIO_DB_HOST||'127.0.0.1',port:Number(process.env.STUDIO_DB_PORT||55629),database:process.env.STUDIO_DB_NAME||'studio_acceptance',user:process.env.STUDIO_DB_USER,ssl:'disable'};
 legacy.prepare('INSERT INTO profiles VALUES (?,?,NULL,NULL)').run('legacy-phydb',JSON.stringify({...endpoint,name:'Earlier PhyDB configuration'}));
 if(process.env.STUDIO_PLAIN_DB){
   legacy.prepare('INSERT INTO profiles VALUES (?,?,NULL,NULL)').run('legacy-foreign',JSON.stringify({...endpoint,database:process.env.STUDIO_PLAIN_DB,name:'Earlier external configuration'}));
 }
 legacy.close();
 let app=await launch();
 try{
  let page=await app.firstWindow();page.setDefaultTimeout(12000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const selectLanguage=async locale=>{
    await page.locator('#studio-language').selectOption(locale);
    await page.waitForFunction(value=>document.documentElement.lang===value,locale);
  };
  await selectLanguage('en');
  const guide=page.locator('.guide');
  await guide.getByRole('heading',{name:'Quick start'}).waitFor();
  await page.screenshot({path:path.join(out,'10-quick-start.png')});
  await guide.getByRole('button',{name:'Open Sample Workspace'}).click();
  await page.getByRole('heading',{name:'Physical cost matrix'}).waitFor();
  const textStyle=await page.getByRole('heading',{name:'Physical cost matrix'}).evaluate(el=>({font:getComputedStyle(el).fontFamily,color:getComputedStyle(el).color}));
  assert.match(textStyle.font,/Times New Roman/);
  assert.equal(textStyle.color,'rgb(0, 0, 0)');
  const explorer=()=>page.locator('.explorer');
  const sample=()=>explorer().getByRole('button',{name:'beam_indoor',exact:true});
  const drafts=()=>explorer().locator('.draft-row').filter({hasText:'New physical model'});
  const createDraft=explorer().getByRole('button',{name:'New physical model',exact:true}).last();
  await createDraft.click();
  await createDraft.click();
  await drafts().nth(1).waitFor();
  const modelFile=path.join(data,'saved-model.json');
  await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},modelFile);
  await sample().click({button:'right'});
  await page.getByRole('menuitem',{name:'Save model file'}).waitFor();
  await page.screenshot({path:path.join(out,'11-model-actions.png')});
  await page.getByRole('menuitem',{name:'Save model file'}).click();
  await page.waitForFunction(()=>!document.querySelector('.busy'));
  assert.equal(JSON.parse(await readFile(modelFile,'utf8')).name,'beam_indoor');
  await drafts().nth(1).press('Shift+F10');
  await page.getByRole('menuitem',{name:'Delete local draft'}).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('menu',{name:'Model draft actions'}).waitFor({state:'hidden'});
  await drafts().nth(1).click({button:'right'});
  await page.getByRole('menuitem',{name:'Delete local draft'}).click();
  let deletion=page.getByRole('dialog',{name:'Delete model draft?'});
  await deletion.getByRole('button',{name:'Cancel',exact:true}).click();
  assert.equal(await drafts().count(),2);
  const deleteDraft=async row=>{
    await row.click({button:'right'});
    await page.getByRole('menuitem',{name:'Delete local draft'}).click();
    deletion=page.getByRole('dialog',{name:'Delete model draft?'});
    await deletion.getByRole('button',{name:'Delete draft',exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector('.busy'));
  };
  await deleteDraft(drafts().nth(1));
  await drafts().nth(1).waitFor({state:'hidden'});
  assert.equal(await drafts().count(),1);
  await sample().click();
  await page.getByRole('button',{name:'Connect PhyDB',exact:true}).click();
  let form=page.getByRole('dialog',{name:'Connection Manager'});
  await form.getByLabel('Connection name').fill('Local PhyDB');
  await form.getByLabel('Host',{exact:true}).fill(process.env.STUDIO_DB_HOST||'127.0.0.1');
  await form.getByLabel('Port').fill(process.env.STUDIO_DB_PORT||'55629');
  await form.getByLabel('Database',{exact:true}).fill(process.env.STUDIO_DB_NAME||'studio_acceptance');
  await form.getByLabel('User',{exact:true}).fill(process.env.STUDIO_DB_USER);
  await form.getByLabel('Password',{exact:true}).fill(password);
  const remember=form.getByLabel('Remember password with system protection');
  const remembered=await remember.isEnabled();
  if(remembered)await remember.check();
  if(process.env.STUDIO_PLAIN_DB){
    const field=form.getByLabel('Database',{exact:true});
    assert.equal(await form.getByText('Earlier external configuration',{exact:true}).count(),0);
    await field.fill(process.env.STUDIO_PLAIN_DB);
    await form.getByRole('button',{name:'Test connection'}).click();
    await form.getByText(/PHYDB_REQUIRED/).waitFor();
    await form.getByRole('button',{name:'Connect',exact:true}).click();
    await form.getByText(/PHYDB_REQUIRED/).waitFor();
    await page.locator('.status').getByText('Disconnected',{exact:true}).waitFor();
    await field.fill(endpoint.database);
  }
  await form.getByRole('button',{name:'Test connection'}).click();
  await form.getByText(/Connected to PhyDB 1\.0/).waitFor();
  await form.getByRole('button',{name:'Connect',exact:true}).click();
  await page.locator('.status-server').getByText('PhyDB 1.0',{exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('.app').innerText(),/PostgreSQL|Other databases|Earlier external configuration/);
  await page.getByRole('button',{name:'Execute',exact:true}).click();
  await page.locator('.output').getByText('Selected rank',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Verify',exact:true}).click();
  await page.locator('.output').getByText('Accepted',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Results',exact:true}).click();
  await page.screenshot({path:path.join(out,'01-physical-workbench.png')});
  const toggleTheme=()=>app.evaluate(({Menu})=>{
    const view=Menu.getApplicationMenu().items.find(x=>x.label==='View');
    view.submenu.items.find(x=>x.label==='Switch Theme').click();
  });
  await toggleTheme();
  await page.locator('html[data-theme=dark]').waitFor();
  await page.screenshot({path:path.join(out,'04-dark-workbench.png')});
  await toggleTheme();
  await page.locator('html[data-theme=light]').waitFor();
  await selectLanguage('zh-CN');
  await page.getByRole('heading',{name:'\u7269\u7406\u4ee3\u4ef7\u77e9\u9635'}).waitFor();
  assert.equal(await page.locator('.matrix input').first().evaluate(el=>getComputedStyle(el).color),'rgb(0, 0, 0)');
  await page.screenshot({path:path.join(out,'05-zh-workbench.png')});
  await sample().click({button:'right'});
  await page.getByRole('menuitem',{name:'\u5220\u9664\u672c\u5730\u8349\u7a3f'}).waitFor();
  await page.screenshot({path:path.join(out,'08-delete-draft-menu.png')});
  await page.keyboard.press('Escape');
  await page.locator('#studio-theme').click();
  await page.locator('html[data-theme=dark]').waitFor();
  await page.screenshot({path:path.join(out,'06-zh-night.png')});
  await page.locator('#studio-theme').click();
  await selectLanguage('ja-JP');
  await page.getByRole('heading',{name:'\u7269\u7406\u30b3\u30b9\u30c8\u884c\u5217'}).waitFor();
  await page.screenshot({path:path.join(out,'07-ja-workbench.png')});
  await page.waitForTimeout(300);
  const menuLabels=await app.evaluate(({Menu})=>Menu.getApplicationMenu().items.map(x=>x.label));
  assert.ok(menuLabels.includes('\u30d5\u30a1\u30a4\u30eb'));
  await selectLanguage('en');
  const publish=async()=>{
    await page.getByRole('button',{name:'Publish version',exact:true}).click();
    await page.getByRole('dialog',{name:'Publish evidence version?'}).getByRole('button',{name:'Publish',exact:true}).click();
    await page.locator('.inspector-trust code').waitFor();
    await page.waitForFunction(()=>!document.querySelector('.busy'));
    return page.locator('.inspector-trust code').getAttribute('title');
  };
  const first=await publish();
  const cost=page.getByLabel('Cost v1 label -20',{exact:true});
  await cost.fill('9');
  const second=await publish();assert.notEqual(first,second);
  await page.locator('.explorer').getByRole('button',{name:'Version History',exact:true}).click();
  await page.getByText('Version 1',{exact:true}).waitFor();
  await page.getByText('Version 0',{exact:true}).waitFor();
  await page.getByText('Compare two verified versions',{exact:true}).click();
  await page.getByText('Version 0',{exact:true}).click();
  await page.getByRole('button',{name:'Use selected as first'}).click();
  await page.getByText('Version 1',{exact:true}).click();
  await page.getByRole('button',{name:'Compare verified versions'}).click();
  await page.getByText('model address',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Verify selected version'}).click();
  await page.locator('.output').getByText('Selected version',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Audit retained history'}).click();
  await page.locator('.output').getByText('Retained history',{exact:true}).waitFor();
  await page.screenshot({path:path.join(out,'02-version-verification.png')});
  await page.getByLabel('Trusted head',{exact:true}).fill('ab'.repeat(32));
  await page.getByRole('button',{name:'Audit retained history'}).click();
  await page.locator('.output').getByText(/\[22023\]/).waitFor();
  await page.getByLabel('Trusted head',{exact:true}).fill(second);
  await deleteDraft(sample());
  await sample().waitFor({state:'hidden'});
  await page.getByText('Version 0',{exact:true}).waitFor();
  await page.getByText('Version 1',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Audit retained history'}).click();
  await page.locator('.output').getByText('Retained history',{exact:true}).waitFor();
  await page.locator('.explorer').getByRole('button',{name:'Evidence Objects',exact:true}).click();
  await page.locator('.evidence-content .data-grid tbody tr.selectable').first().click();
  await page.getByText('Content address accepted',{exact:true}).waitFor();
  await page.getByRole('button',{name:'New Query',exact:true}).click();
  const editor=page.locator('.cm-content');
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText("SELECT $1::int * 2 AS answer");
  await page.getByLabel('SQL parameters').fill('[21]');
  await page.getByRole('button',{name:'Execute',exact:true}).click();
  await page.locator('.output').getByText('42',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Explain',exact:true}).click();
  await page.locator('.output pre.plan').getByText(/Result/).waitFor();
  await page.getByRole('button',{name:'Results',exact:true}).click();
  await page.screenshot({path:path.join(out,'03-sql-workbench.png')});
  const exported=path.join(data,'sql-export.csv');
  await app.evaluate(({dialog},destination)=>{
    dialog.showSaveDialog=async()=>({canceled:false,filePath:destination});
  },exported);
  await page.locator('.output').getByRole('button',{name:'CSV',exact:true}).click();
  let csv;
  for(let attempt=0;attempt<20&&csv===undefined;attempt++){
    try{csv=await readFile(exported,'utf8');}
    catch(e){if(e.code!=='ENOENT')throw e;await new Promise(resolve=>setTimeout(resolve,50));}
  }
  assert.equal(csv,'"answer"\r\n"42"');
  const savedSql=path.join(data,'saved-query.sql');
  await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},savedSql);
  await page.locator('.cm-content').click({button:'right'});
  await page.getByRole('menuitem',{name:'Save SQL file'}).click();
  await page.waitForFunction(()=>!document.querySelector('.busy'));
  assert.match(await readFile(savedSql,'utf8'),/SELECT \$1::int \* 2/);
  await exerciseTables(page,app,out,data,endpoint,password);
  if(process.env.STUDIO_PG_TOOLS){
    const archive=path.join(data,'desktop-backup.dump');
    await app.evaluate(({dialog},file)=>{dialog.showSaveDialog=async()=>({canceled:false,filePath:file});},archive);
    await explorer().getByRole('button',{name:'Backup and restore',exact:true}).click();
    const workbench=page.locator('.archive-view');
    await workbench.getByRole('heading',{name:'Create backup'}).waitFor();
    await workbench.getByRole('button',{name:'Save backup…'}).click();
    await workbench.getByRole('status').getByText(/Backup saved to/).waitFor();
    await selectLanguage('zh-CN');
    await page.screenshot({path:path.join(out,'12-backup-workbench-zh.png')});
    await selectLanguage('en');
    await workbench.getByRole('button',{name:'Recent backups'}).click();
    await workbench.getByRole('button',{name:'Inspect backup'}).click();
    await workbench.getByRole('button',{name:'Verify archive readability'}).click();
    await workbench.getByText('The archive was read successfully.').waitFor();
    await page.screenshot({path:path.join(out,'13-restore-preview.png')});
    await page.getByRole('button',{name:'Close Backup and restore'}).click();
    await page.getByRole('tab',{name:'saved-query.sql'}).click();
    assert.equal((await readFile(archive)).subarray(0,5).toString(),'PGDMP');
  }
  await page.waitForTimeout(400);
  await page.getByRole('button',{name:'Disconnect',exact:true}).click();
  await page.locator('.status').getByText('Disconnected',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  await selectLanguage('ja-JP');
  await page.locator('#studio-theme').click();
  await page.waitForTimeout(400);
  await app.close();
  const migrated=new DatabaseSync(path.join(data,'studio.sqlite'),{readOnly:true});
  try{
    const stored=migrated.prepare("SELECT data FROM profiles WHERE id='legacy-phydb'").get();
    assert.equal(JSON.parse(stored.data).verifiedPhyDB,true);
    assert.equal(migrated.prepare('SELECT count(*) AS count FROM profiles').get().count,process.env.STUDIO_PLAIN_DB?2:1);
  }finally{migrated.close();}
  app=await launch();page=await app.firstWindow();
  await page.locator('html[lang=ja-JP][data-theme=dark]').waitFor();
  await page.locator('#studio-theme').click();
  await selectLanguage('en');
  assert.equal(await sample().count(),0);
  assert.equal(await drafts().count(),1);
  await page.getByRole('tab',{name:'saved-query.sql'}).waitFor();
  await page.locator('.cm-content').getByText(/SELECT \$1::int \* 2/).waitFor();
  await page.getByRole('button',{name:'Connect PhyDB',exact:true}).click();
  form=page.getByRole('dialog',{name:'Connection Manager'});
  if(!remembered)await form.getByLabel('Password',{exact:true}).fill(password);
  await form.getByRole('button',{name:'Test connection'}).click();
  await form.getByText(/Connected to PhyDB 1\.0/).waitFor();
  await form.getByRole('button',{name:'Connect',exact:true}).click();
  await page.locator('.status-server').getByText(/PhyDB 1\.0/).waitFor({timeout:6500}).catch(async error=>{
    console.error('Reconnect state:',await page.locator('.connection-note,.status').allTextContents());
    throw error;
  });
  await page.waitForFunction(()=>!document.querySelector('.busy'));
  const reopenedEditor=page.locator('.cm-content');
  await reopenedEditor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.insertText('SELECT pg_backend_pid() AS studio_pid');
  await page.getByLabel('SQL parameters').fill('[]');
  await page.getByRole('button',{name:'Execute',exact:true}).click();
  await page.locator('.output').getByText('studio_pid',{exact:true}).waitFor();
  const pid=Number(await page.locator('.output .data-grid tbody td').last().innerText());
  assert.ok(Number.isInteger(pid)&&pid>0);
  const backend=new Client({host:process.env.STUDIO_DB_HOST||'127.0.0.1',
    port:Number(process.env.STUDIO_DB_PORT||55629),database:process.env.STUDIO_DB_NAME||'studio_acceptance',
    user:process.env.STUDIO_DB_USER,password});
  try{
    await backend.connect();
    const stopped=await backend.query("SELECT pg_terminate_backend(pid) AS stopped FROM pg_stat_activity WHERE pid=$1 AND application_name='PhyDB Studio' AND datname=current_database() AND usename=current_user",[pid]);
    assert.equal(stopped.rows[0]?.stopped,true);
  }finally{await backend.end();}
  await page.locator('.status').getByText('Disconnected',{exact:true}).waitFor();
  console.log('Desktop acceptance passed: PostgreSQL + PhyDB connection, real SQL, certificate, two published versions, retained-history audit, invalid root, evidence comparison and object inspection, CSV export, manual and forced disconnect, profile/workspace restore, draft deletion with published history retained, three locales, and light/night modes.');
 }finally{await app.close().catch(()=>{});}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
