const { app,BrowserWindow,ipcMain,Menu,dialog,shell,clipboard,safeStorage,nativeTheme }=require('electron');
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
const {Session,validate,config}=require('./db.cjs');
const {Store}=require('./store.cjs');
const tables=require('./relations.cjs');
const {ArchiveTools}=require('./archives.cjs');
const local=require('./local-server.cjs');
const bundledTools=path.join(process.resourcesPath,'Backup-Tools');
const archives=new ArchiveTools(()=>store?.get('archiveTools')||
  (app.isPackaged&&require('node:fs').existsSync(path.join(bundledTools,process.platform==='win32'?'pg_dump.exe':'pg_dump'))?bundledTools:''));
const strings=require('../locales/strings.json');
const {Documents}=require('./documents.cjs');
const {preview}=require('./preview.cjs');
let win, store, menuLanguage, documents;
const localeOf=value=>typeof value==='string'&&value.toLowerCase().startsWith('zh')?'zh-CN':
  typeof value==='string'&&value.toLowerCase().startsWith('ja')?'ja-JP':'en';
const uiLocale=()=>localeOf(store?.get('workspace')?.locale??app.getLocale());
const tr=(text,locale=uiLocale())=>locale==='en'?text:strings[text]?.[locale==='zh-CN'?0:1]??text;
const canRemember=()=>safeStorage.isEncryptionAvailable()&&
  (process.platform!=='linux'||!['basic_text','unknown'].includes(safeStorage.getSelectedStorageBackend()));

const profileKeys=['id','name','host','port','database','user','ssl','ca'];
const profileOf=(item)=>{
  const p=Object.fromEntries(profileKeys.map(k=>[k,item[k]]));
  p.id=p.id||crypto.randomUUID();
  if(!/^[a-zA-Z0-9_-]{1,100}$/.test(p.id))throw Error('Invalid profile identifier');
  p.name=String(p.name||p.database||'PhyDB').slice(0,128);
  if(p.name==='Local PostgreSQL')p.name='Local PhyDB';
  return p;
};
const session=new Session(m=>{if(win&&!win.isDestroyed())win.webContents.send('studio:state',m);});
function menuSetup(locale=uiLocale()){
  if(locale===menuLanguage)return;
  menuLanguage=locale;
  const label=text=>tr(text,locale);
  const action=(name,id,accelerator)=>({label:label(name),...(accelerator?{accelerator}:{}),click:()=>win?.webContents.send('studio:menu',id)});
  const command=(role,name)=>({role,label:label(name)});
  const separator={type:'separator'};
  const group=(name,submenu)=>({label:label(name),submenu});
  const locales=[['en','English'],['zh-CN','\u7b80\u4f53\u4e2d\u6587'],['ja-JP','\u65e5\u672c\u8a9e']];
  const languages=locales.map(([id,name])=>({
    label:name,type:'radio',checked:locale===id,click:()=>win?.webContents.send('studio:menu','language:'+id)
  }));
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    group('File',[action('New Query','new','CmdOrCtrl+N'),action('New Model','model-new'),action('Open SQL / Model','open','CmdOrCtrl+O'),
      action('Recent files','recent'),separator,action('Save Active','save','CmdOrCtrl+S'),action('Save As…','save-as','CmdOrCtrl+Shift+S'),
      action('Show in folder','reveal'),separator,action('Close tab','close','CmdOrCtrl+W'),action('Reopen closed tab','reopen','CmdOrCtrl+Shift+T'),separator,command('quit','Exit')]),
    group('Edit',[command('undo','Undo'),command('redo','Redo'),separator,command('cut','Cut'),command('copy','Copy'),command('paste','Paste'),command('selectAll','Select All'),action('Format SQL','format','CmdOrCtrl+Shift+F')]),
    group('View',[action('Toggle Explorer','explorer'),action('Toggle Inspector','inspector'),action('Toggle Output','output'),separator,action('Switch Theme','theme'),group('Language',languages),separator,command('resetZoom','Actual Size'),command('zoomIn','Zoom In'),command('zoomOut','Zoom Out')]),
    group('Connection',[action('Connection Manager','connect','CmdOrCtrl+Shift+C'),action('Disconnect','disconnect'),action('Refresh Catalog','refresh','F5')]),
    group('Database',[action('Execute','execute','CmdOrCtrl+Return'),action('Cancel Query','cancel'),action('Explain','explain'),action('Explain Analyze','analyze'),separator,action('Begin Transaction','begin'),action('Commit','commit'),action('Rollback','rollback')]),
    group('Physical',[action('Local preview','preview'),action('New Model','model-new'),action('Open Sample Workspace','sample'),action('Open Format-83 Golden Sample','sample-golden'),action('Solve Model','solve'),action('Publish Version','publish')]),
    group('Evidence',[action('Version History','versions'),action('Evidence Objects','objects'),action('Verify','verify')]),
    group('Tools',[action('Find command','commands','CmdOrCtrl+K'),action('SQL templates','templates'),separator,action('Transaction Monitor','monitor'),action('Query History','history'),action('SQL Terminal','terminal'),separator,action('Backup and restore','backup'),action('Restore archive','restore')]),
    group('Help',[action('Quick start','help','F1')])
  ]));
}
function resolveConnection(draft,password){
  const profile=profileOf(draft);
  const {match,idUsed}=store.findConnection(profile);
  if(match)profile.id=match.id;
  else if(idUsed)profile.id=crypto.randomUUID();
  return {profile,secret:password||(match&&canRemember()?store.password(match.id):undefined)};
}

function issue(e){
  return {message:e instanceof Error?tr(e.message):String(e),code:e.code??null,detail:e.detail??null,hint:e.hint??null,
    position:e.position??null,where:e.where??null,severity:e.severity??null};
}
const handlers={
  localServer:payload=>local.control(payload,session.client),
  bootstrap:()=>({community:local.available,recent:documents.list(),profiles:store.profiles(),workspace:store.get('workspace'),history:store.recent(),version:app.getVersion(),locale:uiLocale(),credentials:canRemember()}),
  workspace:p=>{if(JSON.stringify(p).length>12e6)throw Error('Workspace exceeds 12 MB');store.set('workspace',p);nativeTheme.themeSource=p.dark?'dark':'light';menuSetup();},
  profiles:()=>store.profiles(),
  connect:async ({profile,password,remember})=>{
    const {profile:p,secret}=resolveConnection(profile,password);
    const available=canRemember();
    if(remember&&secret&&!available)throw Error(tr('System credential storage is unavailable.'));
    // Windows can expose the forwarded socket shortly after the WSL service reports ready.
    const localLaunch=local.available&&process.platform==='win32'&&p.host==='127.0.0.1'&&p.port===55483&&p.database==='phydb';
    const until=Date.now()+8000;
    let info;
    for(;;){
      try{info=await session.open(p,secret);break;}
      catch(e){
        if(!localLaunch||e.code!=='ECONNREFUSED'||Date.now()>=until)throw e;
        await new Promise(resolve=>setTimeout(resolve,300));
      }
    }
    store.profile(p,password,available?remember:null);
    const profiles=store.profiles();
    return {profile:profiles.find(x=>x.id===p.id),info,profiles};
  },
  test:async ({profile,password})=>{
    const probe=new Session();
    const target=resolveConnection(profile,password);
    try{return await probe.open(target.profile,target.secret);}finally{await probe.close();}
  },
  forget:id=>{store.erase(id);return store.profiles();},
  disconnect:()=>session.close(),
  catalog:()=>session.catalog(),
  tableMetadata:p=>tables.metadata(session,p),tablePage:p=>tables.page(session,p),
  tableRow:p=>tables.changeRow(session,p),tableExport:p=>tables.exportTable(session,p),
  tableImportPreview:p=>tables.previewImport(session,p),tableImport:p=>tables.importTable(session,p),
  designSql:p=>tables.designSql(p),designApply:p=>tables.applyDesign(session,p),
  run:async p=>{const start=Date.now();try{const a=await session.execute(p);store.record(session.profile?.id,p.sql,a.elapsed,'ok');return a;}
    catch(e){if(typeof p.sql==='string')store.record(session.profile?.id,p.sql,Date.now()-start,e.code??'error');throw e;}},
  next:()=>session.next(),cancel:()=>archives.cancel()||session.cancel(),
  tx:command=>{if(!['BEGIN','COMMIT','ROLLBACK'].includes(command))throw Error('Invalid transaction action');return session.execute({sql:command});},
  archiveToolsStatus:async ()=>{
    const result=await archives.tools();
    return {...result,message:tr(result.message)};
  },
  archiveToolsChoose:async ()=>{
    const selected=await dialog.showOpenDialog(win,{properties:['openDirectory']});
    if(selected.canceled||!selected.filePaths[0])return null;
    const result=await archives.tools(selected.filePaths[0]);
    if(result.available)store.set('archiveTools',result.directory);
    return {...result,message:tr(result.message)};
  },
  archiveOpen:async ()=>{
    const selected=await dialog.showOpenDialog(win,{properties:['openFile'],
      filters:[{name:tr('Database archive'),extensions:['dump','backup']},{name:tr('All files'),extensions:['*']}]});
    return selected.canceled||!selected.filePaths[0]?null:archives.inspect(selected.filePaths[0]);
  },
  archiveInspect:file=>archives.inspect(file),
  archiveVerify:archive=>archives.verify(archive),
  archiveHistory:()=>store.get('archiveHistory')??[],
  backup:async ({profileId,...options})=>{
    const plain=options.format==='plain', extension=plain?'sql':'dump';
    const suggestion=String(options.table??options.schema??session.info?.database??'phydb')
      .replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,80)||'phydb';
    const file=await dialog.showSaveDialog(win,{defaultPath:suggestion+'-'+new Date().toISOString().slice(0,10)+'.'+extension,
      filters:[{name:tr(plain?'SQL script':'Database archive'),extensions:[extension]}]});
    if(file.canceled||!file.filePath)return null;
    const archive=await archives.backup(session,profileId,file.filePath,options);
    const history=store.get('archiveHistory')??[];
    store.set('archiveHistory',[{...archive,created:new Date().toISOString(),database:session.info.database},
      ...history.filter(entry=>entry.file!==archive.file)].slice(0,30));
    return archive;
  },
  restore:async ({profileId,archive,mode})=>{
    const approval=await dialog.showMessageBox(win,{type:'warning',title:tr('Restore archive'),
      message:tr('Restore a trusted archive into the connected database?'),
      detail:session.info?.database+'\n'+archive.name,
      buttons:[tr('Cancel'),tr('Restore archive')],defaultId:0,cancelId:0});
    return approval.response===1?archives.restore(session,profileId,archive,mode):null;
  },
  historyLog:()=>store.recent(),
  clipboardWrite:value=>{
    if(typeof value!=='string'||value.length>4e6)throw Error('The clipboard selection exceeds 4 MB.');
    clipboard.writeText(value);
  },
  clipboardRead:()=>{
    const value=clipboard.readText();
    if(value.length>4e6)throw Error('The clipboard selection exceeds 4 MB.');
    return value;
  },
  preview,
  documentList:()=>documents.list(),
  documentRemove:id=>documents.remove(id),
  documentReveal:id=>shell.showItemInFolder(documents.lookup(id).path),
  documentOpen:async id=>{
    if(id)return documents.open(documents.lookup(id).path);
    const r=await dialog.showOpenDialog(win,{properties:['openFile'],filters:[{name:tr('SQL and physical models'),extensions:['sql','json']}]});
    return r.canceled?null:documents.open(r.filePaths[0]);
  },
  documentSave:async p=>{
    if(p.id&&!p.saveAs)return documents.save(p);
    const ext=p.kind==='sql'?'sql':'json';
    const r=await dialog.showSaveDialog(win,{defaultPath:path.basename(p.name),filters:[{name:tr(p.kind==='sql'?'SQL script':'Physical model'),extensions:[ext]}]});
    return r.canceled||!r.filePath?null:documents.save(p,r.filePath);
  },
  openFile:async kind=>{
    const filters=kind==='ca'?[{name:tr('TLS certificates'),extensions:['pem','crt','cer']}]:kind==='csv'?[{name:tr('CSV files'),extensions:['csv']}]:[{name:tr('SQL and physical models'),extensions:['sql','json']}];
    const r=await dialog.showOpenDialog(win,{properties:['openFile'],filters});
    if(r.canceled)return null;
    const file=r.filePaths[0];
    if((await fs.stat(file)).size>(kind==='csv'?5e6:12e6))throw Error(kind==='csv'?'CSV files are limited to 5 MB.':'File exceeds 12 MB');
    return {name:path.basename(file),text:await fs.readFile(file,'utf8')};
  },
  saveFile:async ({name,content,encoding})=>{
    if(typeof content!=='string'||content.length>40e6||!['utf8','base64'].includes(encoding??'utf8'))throw Error('Invalid export payload');
    const r=await dialog.showSaveDialog(win,{defaultPath:path.basename(name)});
    if(r.canceled||!r.filePath)return null;
    await fs.writeFile(r.filePath,content,encoding??'utf8');
    return path.basename(r.filePath);
  },
  sample:async (kind)=>{
    const filename=kind==='golden'?'format83-golden.json':'beam-model.json';
    const model=JSON.parse(await fs.readFile(path.join(__dirname,'../sample',filename),'utf8'));
    validate(model);
    return model;
  },
  solve:p=>session.solve(p),verify:p=>session.verify(p),publish:p=>session.publish(p),models:()=>session.listModels(),
  versions:p=>session.history(p),floor:p=>session.floor(p),objects:p=>session.objects(p),object:p=>session.object(p),
  historical:p=>session.historical(p),audit:p=>session.audit(p),compare:p=>session.compare(p),monitor:()=>session.monitor()
};
app.setAppUserModelId(local.available?'org.phydb.community':'org.phydb.studio');
if(process.env.PHYDB_STUDIO_TEST_DATA)app.setPath('userData',process.env.PHYDB_STUDIO_TEST_DATA);
ipcMain.handle('studio:call',async (event,name,payload)=>{
  if(!win||event.sender!==win.webContents||event.senderFrame?.routingId!==win.webContents.mainFrame.routingId||!Object.hasOwn(handlers,name))
    return {ok:false,error:{message:'Desktop command rejected'}};
  try{return {ok:true,data:await handlers[name](payload)};}catch(e){return {ok:false,error:issue(e)};}
});
function launch(){
  store??=new Store(path.join(app.getPath('userData'),'studio.sqlite'),safeStorage);
  documents??=new Documents(store);
  nativeTheme.themeSource=store.get('workspace')?.dark?'dark':'light';
  win=new BrowserWindow({width:1390,height:898,minWidth:920,minHeight:650,backgroundColor:store.get('workspace')?.dark?'#000':'#fff',title:local.available?'PhyDB Community 1.0':'PhyDB Studio 1.0',
    icon:path.join(__dirname,'../assets',process.platform==='win32'?'studio.ico':'studio.png'),
    webPreferences:{preload:path.join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',e=>e.preventDefault());
  win.webContents.session.setPermissionRequestHandler((_contents,_permission,callback)=>callback(false));
  win.on('page-title-updated',e=>e.preventDefault());
  win.loadFile(path.join(__dirname,'../dist/index.html'));
  menuSetup();
}
app.whenReady().then(launch).catch(e=>{dialog.showErrorBox('PhyDB Studio',e.message);app.quit();});
app.on('activate',()=>{if(BrowserWindow.getAllWindows().length===0)launch();});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
