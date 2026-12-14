import {useEffect,useMemo,useRef,useState} from 'react';
import {LanguageContext,languages,localeOf,translator,useTranslation,type Locale} from './i18n';
import {createRoot} from 'react-dom/client';
import {format} from 'sql-formatter';
import {Activity,FileCode2,FolderTree,Layers,PanelBottom,PanelLeft,PanelRight,Play,Plug,Plus,RefreshCw,RotateCcw,ShieldCheck,Square,Unplug,X,GitCommit,Code2,Languages,Moon,Sun,Table2,BookOpen,Save,Copy,Trash2,Download} from 'lucide-react';
import {api,newId,short,zero,type Catalog,type Execution,type History,type Info,type Log,type Model,type Monitor,type Pins,type Profile,type ResultSet,type Solve,type StoredModel,type Tab,type Relation,type TablePane} from './types';
import {Empty,IconButton,Split,SqlEditor} from './ui';
import {checkDraft,Physical} from './physical';
import {Evidence,KeyValue,type Task} from './evidence';
import {Connection,defaultProfile} from './connect';
import {Explorer,quote} from './explorer';
import {MonitorView,Output,type Bottom} from './output';
import {TableWorkbench,type Detail} from './table-workbench';
import {TableDesigner,type DesignRequest} from './table-designer';
import {ActionMenus,useActionMenu,type MenuAction} from './action-menu';
import {QuickStart} from './quick-start';
import {ArchiveWorkbench,type ArchiveView} from './archive-workbench';
import {Launcher,Rename,templates,PreviewBar,type Preview,type LauncherMode,type Entry} from './workspace-tools';
import {FolderOpen,Pin,PinOff,Pencil,FilePlus2,Clipboard,FileSearch,Search,Undo2,FileOutput,ChartNetwork,Calculator,ListChecks,ArrowLeftToLine} from 'lucide-react';
import type {FileRef,RecentFile,ModelPane} from './types';
import './style.css';
import './workspace.css';

type Workspace={workspaceGuideSeen?:boolean;communityGuideSeen?:boolean;tabs:Tab[];active:string;dark:boolean;locale?:Locale;coords:[number,number,number];fold:[boolean,boolean,boolean];pins:Record<string,Pins>};
const base:Workspace={workspaceGuideSeen:true,tabs:[],active:'',dark:false,coords:[226,244,225],fold:[false,false,false],pins:{}};
function withoutTab(state:Workspace,id:string):Workspace{
  const index=state.tabs.findIndex(tab=>tab.id===id);
  if(index<0)return state;
  const tabs=state.tabs.filter(tab=>tab.id!==id);
  return {...state,tabs,active:state.active===id?tabs[Math.max(0,index-1)]?.id??'':state.active};
}
const emptyPins:Pins={id:'',root:'',earliest:'0',signer:''};
const simpleSelect=(sql:string)=>/^\s*(select|values|table|show)\b/i.test(sql);
const statusName=(t:string)=>t==='T'?'In transaction':t==='E'?'Transaction failed':'Idle';
const fileName=(x:string)=>x.replace(/[^\p{L}\p{N}._-]/gu,'_');
type Prompt={title:string;text:string;action:()=>void;label:string};
function WorkspaceTab({tab,active,choose,close,reorder,actions}:{tab:Tab;active:boolean;choose:(id:string)=>void;close:(id:string)=>void;reorder:(from:string,target:string)=>void;actions:MenuAction[]}){
  const {t}=useTranslation();
  const {context}=useActionMenu();
  const title=['model','sql','table'].includes(tab.kind)?tab.title:t(tab.title);
  const node=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(active)node.current?.scrollIntoView({block:'nearest',inline:'nearest'});},[active]);
  return <div ref={node} title={tab.file?.path??title} className={'tab '+(active?'selected':'')} draggable
    onDragStart={e=>e.dataTransfer.setData('text/plain',tab.id)}
    onDragOver={e=>e.preventDefault()} onDrop={e=>reorder(e.dataTransfer.getData('text/plain'),tab.id)}
    {...context('Workspace tab actions',actions)}>
    <button role="tab" aria-label={title} aria-selected={active} aria-haspopup="menu" onClick={()=>choose(tab.id)}>
      {tab.kind==='sql'?<FileCode2 size={14}/>:tab.kind==='model'?<Layers size={14}/>:tab.kind==='table'?<Table2 size={14}/>:<FolderTree size={14}/>}<span>{title}</span>{tab.pinned&&<Pin aria-hidden size={12}/>}{tab.dirty&&<i className="dirty-mark" title={t('Unsaved changes')}/>}
    </button>
    <button className="tab-close" title={t('Close {title}',{title})} aria-label={t('Close {title}',{title})} onClick={()=>close(tab.id)}><X size={13}/></button>
  </div>;
}
function App(){
  const [workspace,setWork]=useState(base),[ready,setReady]=useState(false),[profiles,setProfiles]=useState<Profile[]>([]),[profile,setProfile]=useState<Profile>(),[info,setInfo]=useState<Info>(),[catalog,setCatalog]=useState<Catalog>(),[models,setModels]=useState<StoredModel[]>([]);
  const [tx,setTx]=useState('I'),[modal,setModal]=useState(false),[connectPreset,setConnectPreset]=useState<Profile>(),[confirm,setConfirm]=useState<Prompt|null>(null),[busy,setBusy]=useState(''),[logs,setLogs]=useState<Log[]>([]),[tabBottom,setBottom]=useState<Bottom>('Results'),[results,setResults]=useState<Record<string,Execution>>({}),[history,setHistory]=useState<History[]>([]),[parameters,setParameters]=useState<Record<string,string>>({}),[plans,setPlans]=useState<Record<string,ResultSet>>({}),[monitor,setMonitor]=useState<Monitor>({}),[inspect,setInspect]=useState<Record<string,unknown>>({}),[verifiedInfo,setVerifiedInfo]=useState<Record<string,unknown>>({}),[elapsed,setElapsed]=useState<number>(),[solved,setSolved]=useState<{id:string;model:Model;items:Solve[];verified:boolean|null}>(),[query,setQuery]=useState(0);
  const [design,setDesign]=useState<DesignRequest>(),[tableRevision,bumpTables]=useState(0);
  const [community,setCommunity]=useState(false);
  const [credentials,setCredentials]=useState(true),[systemLocale,setSystemLocale]=useState<Locale>('en'),[appVersion,setAppVersion]=useState('');
  const [archiveEntry,setArchiveEntry]=useState<{view:ArchiveView;target?:Relation;id:string}>({view:'backup',id:''});
  const [recent,setRecent]=useState<RecentFile[]>([]),[launcher,setLauncher]=useState<LauncherMode>(),[rename,setRename]=useState<Tab>(),[preview,setPreview]=useState<Preview>();
  const [closed,setClosed]=useState<Tab[]>([]),[notice,setNotice]=useState('');
  useEffect(()=>{if(notice){const timer=setTimeout(()=>setNotice(''),3500);return ()=>clearTimeout(timer);}},[notice]);
  const locale=workspace.locale??systemLocale;
  const t=useMemo(()=>translator(locale),[locale]);
  const language=useMemo(()=>({locale,t}),[locale,t]);
  const previousLocale=useRef<string>('');
  const workspaceSave=useRef<number|undefined>(undefined);
  const selection=useRef(()=>''), busyNow=useRef(false), handlers=useRef<(action:string)=>void>(()=>{});
  const active=workspace.tabs.find(t=>t.id===workspace.active), pins=workspace.pins[profile?.id??'']??emptyPins;
  const outputId=active?.kind==="sql"?active.id:"terminal";
  const paramsText=parameters[outputId]??'';
  const result=results[outputId], plan=plans[outputId];
  function setResult(value:Execution){setResults(previous=>({...previous,[outputId]:value}));}
  const model=active?.kind==='model'?active.model:undefined;
  const items=active&&solved?.id===active.id&&solved?.model===model?solved?.items??[]:[];
  const verification=items.length?solved?.verified??null:null;
  const complete=Boolean(info), physical=Boolean(info?.physical), evidence=info?.evidence==='1.15';
  const append=(text:string,kind:Log['kind']='info',context?:string)=>setLogs(l=>[{time:new Date().toLocaleTimeString(),kind,text,context},...l].slice(0,250));
  const operation:Task=(label,job)=>{
    if(busyNow.current){append('Another operation is still running');return;}
    busyNow.current=true;setBusy(label);
    void job().catch(err=>{
      const e=err as Error&{code?:string;detail?:string;hint?:string;position?:string;where?:string};
      append((e.code?'['+e.code+'] ':'')+e.message,'error',[e.detail,e.hint,e.position?'SQL position '+e.position:null,e.where].filter(Boolean).join('\n'));setBottom('Messages');setNotice(e.message);setWork(w=>({...w,fold:[w.fold[0],w.fold[1],false]}));
    }).finally(()=>{busyNow.current=false;setBusy('');});
  };
  function change(t:Tab){setWork(w=>({...w,tabs:w.tabs.map(a=>a.id===t.id?t:a)}));}
  function add(t:Tab){setWork(w=>({...w,tabs:[...w.tabs,t],active:t.id}));setInspect({});}
  function choose(id:string){setWork(w=>({...w,active:id}));setInspect({});setQuery(0);}
  function utility(kind:'versions'|'objects'|'monitor'|'help'|'archives',title:string){
    setWork(w=>w.tabs.some(t=>t.kind===kind)?{...w,active:kind}:{...w,tabs:[...w.tabs,{id:kind,kind,title}],active:kind});setInspect({});
  }
  function closeTabs(ids:string[]){
    const targets=workspace.tabs.filter(t=>ids.includes(t.id));
    if(!targets.length||busyNow.current)return;
    const perform=()=>{
      setClosed(old=>[...targets.reverse(),...old].slice(0,20));
      setWork(w=>ids.reduce(withoutTab,w));
      setInspect({});setQuery(0);
      setResults(old=>Object.fromEntries(Object.entries(old).filter(([id])=>!ids.includes(id))));
      setPlans(old=>Object.fromEntries(Object.entries(old).filter(([id])=>!ids.includes(id))));
      setParameters(old=>Object.fromEntries(Object.entries(old).filter(([id])=>!ids.includes(id))));
    };
    if(targets.some(t=>t.dirty))setConfirm({title:'Close modified drafts?',text:'Changes are not saved to disk. You can reopen up to 20 tabs until you exit Studio.',label:'Close tab',action:perform});
    else perform();
  }
  function close(id:string){closeTabs([id]);}
  function reopen(){
    const tab=closed[0];if(!tab)return;
    const other=workspace.tabs.find(t=>t.id===tab.id||(tab.file&&t.file?.id===tab.file.id));
    setClosed(old=>old.slice(1));
    if(other){
      if(tab.dirty&&tab.kind==='sql')sqlTab(tab.text,t('{name} copy',{name:tab.title}));
      else if(tab.dirty&&tab.kind==='model')copyModel(tab.model);
      else choose(other.id);
    }else add(tab);
  }
  function copyModel(m:Model){modelTab({...structuredClone(m),name:t('{name} copy',{name:m.name}),sample:false});}
  function openPane(tab:Tab,pane:ModelPane){
    if(tab.kind==='model'){change({...tab,pane});choose(tab.id);}
  }
  function previewTab(tab:Tab|undefined){
    if(tab?.kind!=='model')return;
    choose(tab.id);setPreview(undefined);setSolved(undefined);setVerifiedInfo({});
    operation('Local preview',async()=>{
      const data=await api<Omit<Preview,'model'>>('preview',tab.model);
      setPreview({...data,model:tab.model});
    });
  }
  function removeDraft(id:string){
    const draft=workspace.tabs.find(tab=>tab.id===id&&tab.kind==='model');
    if(!draft||busyNow.current)return;
    setConfirm({
      title:'Delete model draft?',
      text:t('Remove the local editing draft “{name}” from this workspace?',{name:draft.title}),
      label:'Delete draft',
      action:()=>operation('Delete local draft',async()=>{
        window.clearTimeout(workspaceSave.current);
        await api('workspace',withoutTab(workspace,id));
        setWork(w=>withoutTab(w,id));
        setSolved(previous=>previous?.id===id?undefined:previous);
        if(workspace.active===id){setInspect({});setVerifiedInfo({});setQuery(0);setBottom('Results');}
      })
    });
  }
  function sqlTab(text='SELECT current_database(), current_user;',title?:string,file?:FileRef){
    let i=1;const next=()=>'Query '+String(i++).padStart(2,'0')+'.sql';
    if(!title){do{title=next();}while(workspace.tabs.some(tab=>tab.title===title));}
    add({id:newId(),kind:'sql',title,text,file,dirty:!file});
  }
  function tableTab(relation:Relation,pane:TablePane='Data'){
    if(!profile||!info)return;
    const ref={...relation,profileId:profile.id};
    const id='table:'+JSON.stringify([profile.id,relation.schema,relation.name]);
    const tab={id,title:relation.name,kind:'table' as const,ref,pane};
    setWork(w=>({...w,active:id,tabs:w.tabs.some(item=>item.id===id)?w.tabs.map(item=>item.id===id?tab:item):[...w.tabs,tab]}));
    setElapsed(undefined);
    setInspect({type:'Database object',schema:relation.schema,name:relation.name});
  }
  function modifyTable(relation:Relation,action:'column'|'index'|'rename'|'insert'|'update'|'columns'){
    if(!profile||!info)return;
    const ref={...relation,profileId:profile.id};
    operation('Read database catalog',async()=>{
      const detail=await api<Detail>('tableMetadata',ref);
      if(action==='columns'){await api('clipboardWrite',detail.columns.map(c=>quote(c.name)).join(', '));setNotice(t('Copied'));return;}
      if(!detail.writable)throw Error(t('Read only'));
      if(action==='column'||action==='index'||action==='rename'){
        setDesign({...ref,action,oid:detail.oid,availableColumns:detail.columns.map(c=>c.name)});return;
      }
      const name=quote(relation.schema)+'.'+quote(relation.name);
      const fields=detail.columns.filter(c=>!c.generated&&!c.identity&&(action==='insert'?c.insertable:c.updatable&&!c.key));
      const param=(i:number)=>'$'+(i+1);
      if(action==='update'&&!detail.primaryKey.length)throw Error(t('A primary key is required.'));
      if(!fields.length)throw Error(t('One of the columns cannot be edited.'));
      const text=action==='insert'?
        'INSERT INTO '+name+' ('+fields.map(c=>quote(c.name)).join(', ')+')\nVALUES ('+fields.map((_,i)=>param(i)).join(', ')+');':
        'UPDATE '+name+'\nSET '+fields.map((c,i)=>quote(c.name)+' = '+param(i)).join(',\n    ')+'\nWHERE '+detail.primaryKey.map((k,i)=>quote(k)+' = '+param(fields.length+i)).join(' AND ')+';';
      sqlTab(text,relation.name+'-'+action+'.sql');
      setNotice(t('Supply a JSON array for $1, $2, … before execution.'));
    });
  }
  function newDesign(action:'schema'|'table',schema=''){
    if(profile&&info)setDesign({profileId:profile.id,action,schema});
  }
  async function designDone(request:DesignRequest){
    bumpTables(n=>n+1);
    if(request.action==='table'&&request.name)tableTab({schema:request.schema,name:request.name,kind:'r'},'Columns');
    if(request.action==='rename'&&request.newName){
      const old=workspace.tabs.find(tab=>tab.kind==='table'&&tab.ref.profileId===request.profileId&&tab.ref.schema===request.schema&&tab.ref.name===request.name);
      if(old)setWork(w=>withoutTab(w,old.id));
      tableTab({schema:request.schema,name:request.newName,kind:'r'},'Columns');
    }
    await refresh();
  }
  function modelTab(m:Model,file?:FileRef){add({id:newId(),kind:'model',title:m.name,model:m,modelId:newId(),pane:'Costs',file,dirty:!file&&!m.sample});setQuery(0);}
  const refs=useMemo(()=>Object.fromEntries((catalog?.schemas??[]).map(s=>[s.name,(catalog?.relations??[]).filter(r=>r.schema===s.name).map(r=>r.name)])),[catalog]);
  useEffect(()=>{
    const stop=window.studio.onState(m=>{setTx(m.transaction);if(!m.connected){setInfo(undefined);setCatalog(undefined);setModels([]);setMonitor({});setResults({});setPlans({});setSolved(undefined);setVerifiedInfo({});setInspect({});if(m.error){append(m.error,'error');setBottom('Messages');}}});
    const menu=window.studio.onMenu(x=>handlers.current(x));
    void api<{community:boolean;recent:RecentFile[];profiles:Profile[];workspace:Workspace|null;history:History[];locale:string;credentials:boolean;version:string}>('bootstrap').then(async a=>{
      setCommunity(a.community);setRecent(a.recent);setProfiles(a.profiles);setHistory(a.history);setSystemLocale(localeOf(a.locale));setCredentials(a.credentials);setAppVersion(a.version.replace(/^(\d+\.\d+)\.0$/, '$1'));
      if(a.workspace?.tabs){
        const next={...a.workspace,tabs:a.workspace.tabs.map(tab=>tab.kind==='sql'||tab.kind==='model'?{...tab,dirty:tab.dirty??!tab.file}:tab)};
        if(!next.workspaceGuideSeen || (a.community&&!next.communityGuideSeen)){
          if(!next.tabs.some(tab=>tab.kind==='help'))next.tabs.push({id:'help',title:'Quick start',kind:'help'});
          next.active='help';
        }
        setWork({...next,workspaceGuideSeen:true,communityGuideSeen:a.community||next.communityGuideSeen});
      }
      else{setWork({...base,communityGuideSeen:a.community,active:'help',tabs:[{id:'help',title:'Quick start',kind:'help'}]});}
    }).catch(e=>append(e.message,'error')).finally(()=>setReady(true));
    return ()=>{stop();menu();};
  },[]);
  useEffect(()=>{
    if(!ready)return;
    const flush=()=>{void api('workspace',workspace).catch(e=>setNotice(e.message));};
    window.addEventListener('beforeunload',flush);
    const immediate=previousLocale.current!==locale;
    previousLocale.current=locale;
    if(immediate)flush();
    const timer=immediate?undefined:window.setTimeout(flush,180);
    workspaceSave.current=timer;
    return()=>{window.clearTimeout(timer);window.removeEventListener('beforeunload',flush);};
  },[workspace,ready,locale]);
  useEffect(()=>{
    document.documentElement.dataset.theme=workspace.dark?'dark':'light';
    document.documentElement.lang=locale;
  },[workspace.dark,locale]);
  async function refresh(i=info){
    if(!i)return;setCatalog(await api('catalog'));
    if(i.evidence==='1.15'){try{setModels(await api('models'));}catch(e){setModels([]);append('Evidence catalog: '+(e as Error).message,'info');}}
  }
  function connectDone(p:Profile,i:Info){setProfile(p);setInfo(i);setSolved(undefined);setResults({});setPlans({});setVerifiedInfo({});append(t('Connected to {database} · PhyDB {version}',{database:i.database,version:'1.0'}),'success');operation('Read database catalog',()=>refresh(i));}
  function connectOpen(p?:Profile){setConnectPreset(p);setModal(true);}
  function setPins(value:Pins){if(profile)setWork(w=>({...w,pins:{...w.pins,[profile.id]:value}}));}
  function fold(index:number){setWork(w=>({...w,fold:w.fold.map((x,i)=>index===i?!x:x) as Workspace['fold']}));}
  function resize(index:number,delta:number){setWork(w=>({...w,coords:w.coords.map((x,i)=>index===i?Math.min(i===2?430:410,Math.max(i===2?135:155,x+delta)):x) as Workspace['coords']}));}
  function showVerification(value:Record<string,unknown>){setVerifiedInfo(value);setBottom('Verification');setWork(w=>({...w,fold:[w.fold[0],w.fold[1],false]}));}
  function runSql(statement?:string,explain?:'plan'|'analyze'){
    const input=statement??(active?.kind==='sql'?(selection.current().trim()||active.text):'');if(!input.trim())return;
    const multi=input.trim().replace(/;\s*$/,'').includes(';');
    const exec=()=>operation(explain?'Explain SQL':'Execute SQL',async()=>{
      const params:unknown=statement===undefined&&paramsText.trim()?JSON.parse(paramsText):[];if(!Array.isArray(params))throw Error(t('SQL parameters must be a JSON array'));
      const sql=explain?(explain==='analyze'?'EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ':'EXPLAIN (FORMAT TEXT) ')+input:input;
      setResults(old=>Object.fromEntries(Object.entries(old).map(([id,r])=>[id,r.more?{...r,more:false}:r])));
      const value=await api<Execution>('run',{sql,params,stream:!explain&&simpleSelect(sql)&&!multi&&!/\binto\b/i.test(sql)});
      setElapsed(value.elapsed);setTx(value.transaction);setWork(w=>({...w,fold:[w.fold[0],w.fold[1],false]}));
      if(explain){setPlans(previous=>({...previous,[outputId]:value.sets[0]}));setBottom('Execution Plan');}else{setResult(value);setBottom('Results');}
      append(value.sets.map(s=>(s.command||'SELECT')+' · '+t('{n} row(s)',{n:s.rowCount})).join(' · '),'success');setHistory(await api('historyLog'));
    });
    if(explain==='analyze'||!simpleSelect(input)||multi)setConfirm({title:explain==='analyze'?'Run EXPLAIN ANALYZE?':'Execute SQL?',
      text:explain==='analyze'?'The server will run the underlying statement. It can write data or acquire locks.':'This SQL may change database contents, schema, or session state. Review it before running.',label:'Execute',action:exec});
    else exec();
  }
  function solve(){setPreview(undefined);if(active?.kind!=='model')return;const tab=active;operation('Solve physical model',async()=>{
    const r=await api<{items:Solve[];elapsed:number}>('solve',tab.model);setSolved({id:tab.id,model:tab.model,items:r.items,verified:null});setWork(w=>({...w,fold:[w.fold[0],w.fold[1],false]}));setElapsed(r.elapsed);setQuery(0);setBottom('Results');append(t('PhyDB returned {n} certificate(s)',{n:r.items.length}),'success');
  });}
  function verify(){if(active?.kind==='model'&&items.length){
    const entry=items.find(x=>x.query_index===query);if(!entry)return;
    operation('Verify certificate',async()=>{const r=await api<{verified:boolean;elapsed:number}>('verify',{model:active.model,packet:entry.packet,index:query});setSolved(s=>s?{...s,verified:r.verified}:s);setElapsed(r.elapsed);showVerification({operation:'Current mathematical certificate',mathematics:r.verified?'Accepted':'Rejected',query_index:query,elapsed_ms:r.elapsed.toFixed(3),measurement:'Outside certificate scope'});});
  }else utility('versions','Version History');}
  function publish(){if(active?.kind!=='model')return;
    const tab=active, observed=models.find(m=>m.id===tab.modelId), expected=(pins.id===tab.modelId?pins.root:'')||observed?.root||zero;
    setConfirm({title:'Publish evidence version?',text:expected===zero?'Commit the first Format-83 version for this model.':t('Append to {root}. The server will reject a stale head.',{root:short(expected)}),label:'Publish',action:()=>operation('Publish physical evidence',async()=>{
      const r=await api<{root:string;elapsed:number}>('publish',{model:tab.model,id:tab.modelId,root:expected});
      setPins({id:tab.modelId,root:r.root,earliest:expected===zero?'0':pins.id===tab.modelId?pins.earliest:'',signer:expected===zero||pins.id!==tab.modelId?'':pins.signer});
      setElapsed(r.elapsed);append(t('Committed evidence root {root}',{root:r.root}),'success');setBottom('Transaction Log');await refresh();
    })});
  }
  async function refreshRecent(){setRecent(await api<RecentFile[]>('documentList'));}
  function openFile(id?:string,reload?:Tab){
    const old=id&&workspace.tabs.find(tab=>tab.file?.id===id);
    if(old&&!reload){choose(old.id);return;}
    const load=()=>operation('Open workspace file',async()=>{
      const data=await api<{file:FileRef;text:string}|null>('documentOpen',id);
      if(!data)return;
      const {file,text}=data;
      const previous=workspace.tabs.find(tab=>tab.file?.id===file.id);
      if(previous&&!reload){choose(previous.id);return;}
      if(file.name.toLowerCase().endsWith('.json')){
        const m=checkDraft(JSON.parse(text));
        if(reload?.kind==='model')change({...reload,model:m,title:m.name,file,dirty:false});
        else modelTab(m,file);
      }else if(reload?.kind==='sql')change({...reload,text,file,dirty:false});
      else sqlTab(text,file.name,file);
      await refreshRecent();
    });
    if(reload?.dirty)setConfirm({title:'Reload from disk?',text:'This replaces unsaved edits with the file on disk.',label:'Reload from disk',action:load});
    else load();
  }
  function saveTab(id=active?.id,saveAs=false){
    const tab=workspace.tabs.find(item=>item.id===id);
    if(!tab)return;
    if(tab.kind==='table'){exportRelation(tab.ref,tab.ref.profileId);return;}
    if(tab.kind!=='sql'&&tab.kind!=='model')return;
    operation('Save workspace file',async()=>{
      const ext=tab.kind==='model'?'.json':'.sql',name=fileName(tab.title);
      const file=await api<FileRef|null>('documentSave',{kind:tab.kind,saveAs,id:tab.file?.id,digest:tab.file?.digest,
        openIds:workspace.tabs.map(other=>other.file?.id).filter(Boolean),
        name:name.toLowerCase().endsWith(ext)?name:name+ext,
        content:tab.kind==='model'?JSON.stringify(tab.model,null,2):tab.text});
      if(!file)return;
      setWork(w=>({...w,tabs:w.tabs.map(item=>{
        if(item.id!==id)return item;
        const dirty=item.kind==='sql'&&tab.kind==='sql'?item.text!==tab.text:item.kind==='model'&&tab.kind==='model'?item.model!==tab.model:true;
        return {...item,file,dirty,title:item.kind==='sql'&&(saveAs||!item.file)?file.name:item.title};
      })}));
      setNotice(t('Saved {name}',{name:file.name}));await refreshRecent();
    });
  }
  function reveal(tab?:Tab){if(tab?.file)operation('Show in folder',async()=>{await api('documentReveal',tab.file?.id);});}
  function exportRelation(relation:Relation,profileId=profile?.id){
    if(!info||!profileId||profile?.id!==profileId){append(t('Connect to the PhyDB profile that owns this tab.'));setBottom('Messages');return;}
    operation('Export table CSV',async()=>{
      const content=await api<string>('tableExport',{...relation,profileId});
      await api('saveFile',{name:fileName(relation.name)+'.csv',content});
    });
  }
  function copyName(value:string){operation('Copy qualified name',async()=>{await api('clipboardWrite',value);setNotice(t('Copied'));});}
  function copyDraft(id:string){
    const source=workspace.tabs.find(tab=>tab.id===id);
    if(source?.kind==='model')copyModel(source.model);
  }
  function forgetProfile(saved:Profile){
    if(info&&profile?.id===saved.id)return;
    setConfirm({
      title:'Remove connection profile?',
      text:t('Remove the local connection profile “{name}”?',{name:saved.name}),
      label:'Remove profile',
      action:()=>operation('Remove connection profile',async()=>{
        setProfiles(await api<Profile[]>('forget',saved.id));
        if(profile?.id===saved.id)setProfile(undefined);
      })
    });
  }
  function quickStart(){utility('help','Quick start');}
  function openSample(golden=false,practice=false){
    operation('Open sample workspace',async()=>{
      const example=await api<Model>('sample',golden?'golden':undefined);
      const label=practice?t('Beam exercise'):example.name;
      const loaded=workspace.tabs.find(tab=>tab.kind==='model'&&tab.model.sample&&tab.model.name===label);
      if(practice&&loaded?.kind==='model'&&!loaded.dirty){
        choose(loaded.id);
        setPreview({...await api<Omit<Preview,'model'>>('preview',loaded.model),model:loaded.model});
        return;
      }
      if(loaded&&!practice)choose(loaded.id);
      else {
        const m=practice?{...example,name:loaded?label+' (2)':label,sample:true}:example;
        modelTab(m);
        if(practice){
          const result=await api<Omit<Preview,'model'>>('preview',m);
          setPreview({...result,model:m});setWork(w=>({...w,fold:[w.fold[0],w.fold[1],true]}));
        }
      }
    });
  }
  function tabActions(tab:Tab):MenuAction[]{
    const actions:MenuAction[]=[{label:'Activate tab',icon:<ArrowLeftToLine/>,run:()=>choose(tab.id)}];
    if(tab.kind==='model'||tab.kind==='sql'){
      const sql=tab.kind==='sql';
      actions.push(
        {label:sql?'Save SQL file':'Save model file',icon:<Save/>,shortcut:'Ctrl+S',run:()=>saveTab(tab.id),disabled:!!busy,separator:true},
        {label:'Save As…',icon:<FileOutput/>,shortcut:'Ctrl+Shift+S',run:()=>saveTab(tab.id,true),disabled:!!busy},
        {label:'Rename draft',icon:<Pencil/>,run:()=>setRename(tab)},
        {label:'Duplicate draft',icon:<Copy/>,run:()=>tab.kind==='model'?copyDraft(tab.id):sqlTab(tab.text,t('{name} copy',{name:tab.title}))},
        {label:sql?'Copy SQL':'Copy model JSON',icon:<Clipboard/>,run:()=>copyName(tab.kind==='sql'?tab.text:JSON.stringify(tab.model,null,2))});
      if(tab.file)actions.push(
        {label:'Reload from disk',icon:<RefreshCw/>,run:()=>openFile(tab.file?.id,tab),disabled:!!busy,separator:true},
        {label:'Show in folder',icon:<FolderOpen/>,run:()=>reveal(tab)},
        {label:'Copy file path',icon:<Copy/>,run:()=>copyName(tab.file!.path)});
      if(tab.kind==='model')actions.push(
        {label:'Local preview',icon:<Calculator/>,run:()=>previewTab(tab),disabled:!!busy,separator:true},
        {label:'Costs',icon:<Table2/>,run:()=>openPane(tab,'Costs')},
        {label:'Constraints',icon:<ListChecks/>,run:()=>openPane(tab,'Constraints')},
        {label:'Topology',icon:<ChartNetwork/>,run:()=>openPane(tab,'Topology')},
        {label:'Copy model ID',icon:<Copy/>,run:()=>copyName(tab.modelId)});
      else actions.push({label:'Format SQL',icon:<Code2/>,separator:true,run:()=>formatTab(tab)},
        {label:'New Query',icon:<FilePlus2/>,run:()=>sqlTab()});
    }else if(tab.kind==='table'){
      const disabled=!!busy||!info||profile?.id!==tab.ref.profileId;
      actions.push({label:'Export table CSV',icon:<Download/>,run:()=>saveTab(tab.id),disabled},
        {label:'Inspect columns',icon:<Table2/>,run:()=>tableTab(tab.ref,'Columns'),disabled},
        {label:'Definition',icon:<Code2/>,run:()=>tableTab(tab.ref,'Definition'),disabled});
    }
    const others=workspace.tabs.filter(other=>other.id!==tab.id&&!other.pinned);
    const right=workspace.tabs.slice(workspace.tabs.indexOf(tab)+1).filter(item=>!item.pinned);
    actions.push(
      {label:tab.pinned?'Unpin tab':'Pin tab',icon:tab.pinned?<PinOff/>:<Pin/>,run:()=>change({...tab,pinned:!tab.pinned}),separator:true},
      {label:'Close tab',icon:<X/>,run:()=>close(tab.id),disabled:!!busy,shortcut:'Ctrl+W'},
      {label:'Close other tabs',run:()=>closeTabs(others.map(item=>item.id)),disabled:!!busy||!others.length},
      {label:'Close tabs to the right',run:()=>closeTabs(right.map(item=>item.id)),disabled:!!busy||!right.length},
      {label:'Reopen closed tab',icon:<Undo2/>,run:reopen,shortcut:'Ctrl+Shift+T',disabled:!closed.length});
    if(tab.kind==='model')actions.push({label:'Delete local draft',icon:<Trash2/>,run:()=>removeDraft(tab.id),disabled:!!busy,separator:true});
    return actions;
  }
  function formatTab(tab:Tab){
    if(tab.kind!=='sql')return;
    try{const text=format(tab.text,{language:'postgresql'});if(tab.text!==text)change({...tab,text,dirty:true});}
    catch(e){setNotice((e as Error).message);}
  }
  function entries(mode:LauncherMode):Entry[]{
    if(mode==='templates')return templates.map(item=>({title:t(item.title),hint:item.sql,run:()=>sqlTab(item.sql,t(item.title)+'.sql')}));
    if(mode==='history')return history.map(h=>({title:h.statement,hint:h.ts+' · '+h.status+' · '+h.elapsed+' ms',run:()=>sqlTab(h.statement)}));
    if(mode==='recent')return recent.map(f=>({title:f.name,hint:f.path,run:()=>openFile(f.id),
      remove:workspace.tabs.some(tab=>tab.file?.id===f.id)?undefined:()=>operation('Recent files',async()=>{await api('documentRemove',f.id);await refreshRecent();})}));
    const names=[
      ['Quick start','help','F1'],['Offline exercise','practice'],['Open SQL / Model','open','Ctrl+O'],['Recent files','recent'],
      ['SQL templates','templates'],['Query history','history'],['New Query','new','Ctrl+N'],['New Model','model-new'],
      ['Open Sample Workspace','sample'],['Connect PhyDB','connect'],['Backup and restore','backup'],['Restore archive','restore'],
      ['Version History','versions'],['Evidence Objects','objects'],['Transaction Monitor','monitor'],['Switch Theme','theme'],
      ['Reset layout','layout'],...(closed.length?[['Reopen closed tab','reopen','Ctrl+Shift+T']]:[])];
    const local=active?tabActions(active).filter(item=>!item.disabled&&!['Activate tab','New Query','Delete local draft','Reopen closed tab'].includes(item.label))
      .map(item=>({title:t(item.label),hint:active.title,run:item.run})):[];
    return [...local,...names.map(([title,key,hint])=>({title:t(title),hint,run:()=>window.setTimeout(menu(key),0)})),
      ...workspace.tabs.map(tab=>({title:['sql','model','table'].includes(tab.kind)?tab.title:t(tab.title),hint:t('Activate tab'),run:()=>choose(tab.id)}))];
  }
  function transaction(command:'BEGIN'|'COMMIT'|'ROLLBACK'){operation(command,async()=>{const value=await api<Execution>('tx',command);setTx(value.transaction);append(command+' · '+statusName(value.transaction),'success');setBottom('Transaction Log');});}
  function disconnect(){
    const leave=()=>operation('Disconnect',async()=>{await api('disconnect');setInfo(undefined);setModels([]);setCatalog(undefined);setResults({});setPlans({});setSolved(undefined);setInspect({});append('Disconnected');});
    if(tx==='I')leave();
    else setConfirm({title:'Disconnect?',text:'Disconnecting will roll back the open transaction.',label:'Disconnect',action:leave});
  }
  function monitorLoad(){utility('monitor','Transaction Monitor');if(info)operation('Read server statistics',async()=>setMonitor(await api('monitor')));}
  function archive(view:ArchiveView,target?:Relation){
    setArchiveEntry({view,target,id:newId()});
    utility('archives','Backup and restore');
  }
  handlers.current=(action)=>{
    if(action.startsWith('language:')){
      setWork(w=>({...w,locale:localeOf(action.slice('language:'.length))}));
      return;
    }
    if(document.querySelector('[aria-modal=true], .overlay'))return;
    switch(action){
      case 'commands':case 'templates':case 'recent':setLauncher(action);break;
      case 'save-as':saveTab(active?.id,true);break;
      case 'reveal':reveal(active);break;
      case 'reopen':reopen();break;
      case 'close':if(active)close(active.id);break;
      case 'layout':setWork(w=>({...w,coords:base.coords,fold:base.fold}));break;
      case 'preview':previewTab(active);break;
      case 'practice':openSample(false,true);break;
      case 'new':sqlTab();break;case 'connect':connectOpen(profile);break;case 'disconnect':if(info)disconnect();break;
      case 'open':openFile();break;case 'save':saveTab();break;case 'refresh':if(info)operation('Refresh catalog',()=>refresh());break;
      case 'execute':if(!info){connectOpen(profile);break;}if(active?.kind==='model')solve();else runSql();break;
      case 'cancel':void api<boolean>('cancel').then(sent=>append(sent?'Cancellation requested':'No active query')).catch(e=>append(e.message,'error'));break;
      case 'begin':if(info)transaction('BEGIN');break;case 'commit':if(info)transaction('COMMIT');break;case 'rollback':if(info)transaction('ROLLBACK');break;
      case 'explain':runSql(undefined,'plan');break;case 'analyze':runSql(undefined,'analyze');break;
      case 'model-new':modelTab({name:'New physical model',offsets:[0,2],labels:[0,1],costs:[0,1],edges:[],lower:[0],upper:[1]});break;
      case 'sample':case 'sample-golden':openSample(action==='sample-golden');break;
      case 'solve':solve();break;case 'publish':publish();break;case 'verify':verify();break;
      case 'versions':utility('versions','Version History');break;case 'objects':utility('objects','Evidence Objects');break;case 'monitor':monitorLoad();break;
      case 'history':void api<History[]>('historyLog').then(data=>{setHistory(data);setLauncher('history');});break;
      case 'terminal':if(active?.kind!=='sql')sqlTab();setWork(w=>({...w,fold:[w.fold[0],w.fold[1],false]}));setBottom('Terminal');break;
      case 'backup':case 'restore':archive(action);break;
      case 'help':quickStart();break;
      case 'format':if(active)formatTab(active);break;
      case 'theme':setWork(w=>({...w,dark:!w.dark}));break;case 'explorer':fold(0);break;case 'inspector':fold(1);break;case 'output':fold(2);break;
    }
  };
  const menu=(s:string)=>()=>handlers.current(s);
  const reorder=(from:string,to:string)=>setWork(w=>{const arr=[...w.tabs],a=arr.findIndex(t=>t.id===from),b=arr.findIndex(t=>t.id===to);if(a<0||b<0||a===b)return w;const [t]=arr.splice(a,1);arr.splice(b,0,t);return {...w,tabs:arr};});
  const heading=model?{type:'Physical model',model:model.name,domain:'Ordered finite domain',objective:'Constrained minimum',evidence_format:'Format-83',model_id:active?.kind==='model'?active.modelId:undefined,version_root:active?.kind==='model'&&pins.id===active.modelId&&pins.root?pins.root:'Not loaded',certificate:items.length?'Server packet available':'Awaiting execution',verification:verification===true?'Accepted':verification===false?'Rejected':'Not verified'}:info?{type:'PhyDB session',database:info.database,user:info.username,server:'PhyDB 1.0',transaction:statusName(tx),backend_pid:info.pid,evidence:'Format-83'}:{type:'Workspace',connection:'Disconnected'};
  return <LanguageContext.Provider value={language}><ActionMenus><div className="app">
    <header className="toolbar"><div className="toolbar-commands">
      <div className="action-group"><IconButton icon={<Plug/>} label={t("Connect PhyDB")} onClick={menu('connect')}/>{complete&&<button className="bare tool" title={t("Disconnect")} aria-label={t("Disconnect")} onClick={menu('disconnect')} disabled={!!busy}><Unplug size={16}/></button>}
      <IconButton icon={<FileCode2/>} label={t("New Query")} onClick={menu('new')}/></div>
      <div className="action-group"><IconButton icon={<Play className="fill-icon"/>} label={t("Execute")} primary onClick={menu('execute')} disabled={!!busy||!complete||!active||!['sql','model'].includes(active.kind)||(active.kind==='model'&&!physical)}/>
      <IconButton icon={<Square/>} label={t("Cancel")} onClick={menu('cancel')} disabled={!busy||!complete}/></div>
      <div className="action-group"><IconButton icon={<GitCommit/>} label={t("Commit")} onClick={menu('commit')} disabled={!complete||tx==='I'||!!busy}/><IconButton icon={<RotateCcw/>} label={t("Rollback")} onClick={menu('rollback')} disabled={!complete||tx==='I'||!!busy}/></div>
      <div className="action-group"><IconButton icon={<Activity/>} label={t("Explain")} onClick={menu('explain')} disabled={!complete||active?.kind!=='sql'||!!busy}/>
        <IconButton icon={<ShieldCheck/>} label={t("Verify")} onClick={menu('verify')} disabled={!complete||!!busy}/><IconButton icon={<RefreshCw/>} label={t("Refresh")} onClick={menu('refresh')} disabled={!complete||!!busy}/></div>
      </div><div className="toolbar-tail">
        <button className="bare tool" onClick={menu('commands')} title={t('Find command')+' (Ctrl+K)'} aria-label={t('Find command')}><Search size={16}/></button>
        <IconButton icon={<BookOpen/>} label={t('Quick start')} onClick={quickStart}/><button className={'bare tool panel-toggle '+(!workspace.fold[0]?'is-open':'')} aria-pressed={!workspace.fold[0]} title={t("Toggle explorer")} aria-label={t("Toggle explorer")} onClick={menu('explorer')}><PanelLeft size={16}/></button>
        <button className={'bare tool panel-toggle '+(!workspace.fold[2]?'is-open':'')} aria-pressed={!workspace.fold[2]} title={t("Toggle output")} aria-label={t("Toggle output")} onClick={menu('output')}><PanelBottom size={16}/></button>
        <button className={'bare tool panel-toggle '+(!workspace.fold[1]?'is-open':'')} aria-pressed={!workspace.fold[1]} title={t("Toggle inspector")} aria-label={t("Toggle inspector")} onClick={menu('inspector')}><PanelRight size={16}/></button>
        <div className="appearance">
          <label className="locale-control" title={t('Language')}><Languages size={15}/><select id="studio-language" aria-label={t('Language')} value={locale} onChange={e=>{const next=localeOf(e.currentTarget.value);setWork(w=>({...w,locale:next}));}}>
            {languages.map(option=><option key={option.value} value={option.value} lang={option.value}>{option.label}</option>)}
          </select></label>
          <button id="studio-theme" className="bare tool" title={t(workspace.dark?'Light mode':'Night mode')} aria-label={t(workspace.dark?'Light mode':'Night mode')} onClick={menu('theme')}>{workspace.dark?<Sun size={16}/>:<Moon size={16}/>}</button>
        </div>
      </div>
    </header>
    <div className="workbench" style={{gridTemplateColumns:(workspace.fold[0]?'0px 0px':workspace.coords[0]+'px 5px')+' minmax(0,1fr) '+(workspace.fold[1]?'0px 0px':'5px '+workspace.coords[1]+'px')}}>
      <Explorer modifyTable={modifyTable} tabActions={tabActions} hidden={workspace.fold[0]} profiles={profiles} profile={profile} info={info} catalog={catalog} models={models} tabs={workspace.tabs} active={active} connect={p=>connectOpen(p??defaultProfile())} choose={choose} command={handlers.current} openRelation={tableTab} newSchema={()=>newDesign('schema')} newTable={schema=>newDesign('table',schema)} exportRelation={exportRelation} backupRelation={relation=>archive('backup',relation)} copyName={copyName} refreshCatalog={menu('refresh')} forgetProfile={forgetProfile} disconnect={disconnect} draftActionsDisabled={!!busy} runQuery={sqlTab} inspect={value=>{setInspect(value);setWork(w=>({...w,fold:[w.fold[0],false,w.fold[2]]}));}} useModel={id=>{if(id!==pins.id)setPins({...emptyPins,id,earliest:''});utility('versions','Version History');}}/>
      {!workspace.fold[0]?<Split direction="x" onSize={d=>resize(0,d)}/>:<span/>}
      <main className="center"><div className="tabs" role="tablist" aria-label={t("Workspace tabs")}>
        {workspace.tabs.map(tab=><WorkspaceTab key={tab.id} tab={tab} active={tab.id===workspace.active}
          choose={choose} close={close} reorder={reorder} actions={tabActions(tab)}/>)}
        <button className="bare tab-new" title={t("New SQL tab")} aria-label={t("New SQL tab")} onClick={menu('new')}><Plus size={16}/></button>
      </div><div className="editor-area">
        {active?.kind==='model'&&<><Physical key={active.id} calculate={()=>previewTab(active)} local={preview?.model===active.model?preview.result?.ranks:undefined} model={active.model} pane={active.pane} setPane={pane=>change({...active,pane})} onChange={m=>{setSolved(undefined);change({...active,model:m,title:m.name,dirty:true});}} items={items} query={query} setQuery={setQuery} verified={verification} dark={workspace.dark} onSolve={solve} canSolve={physical&&!busy} onInspect={setInspect}/>
          {preview?.model===active.model&&<PreviewBar data={preview} close={()=>setPreview(undefined)}/>}
          <div className="model-bar"><IconButton icon={<Calculator/>} label={t("Local preview")} onClick={()=>previewTab(active)} disabled={!!busy}/><span className="muted">{physical?t("PhyDB computation extension available"):t("Connect to PhyDB to solve this model")}</span><IconButton icon={<Save/>} label={t("Save model file")} onClick={()=>saveTab(active.id)} disabled={!!busy}/><IconButton icon={<ShieldCheck/>} label={t("Publish version")} onClick={publish} disabled={!evidence||!!busy}/></div></>}
        {active?.kind==='sql'&&<><div className="sql-toolbar strip"><IconButton icon={<Save/>} label={t('Save SQL file')} onClick={()=>saveTab(active.id)} disabled={!!busy}/><button className="button" onClick={menu('templates')}>{t('SQL templates')}</button><button className="button" onClick={menu('format')}>{t("Format")}</button><button className="button" onClick={menu('begin')} disabled={!complete||tx!=='I'||!!busy}>{t("Begin")}</button>
          <label className="sql-params">{t("Parameters")}<input aria-label={t("SQL parameters")} value={paramsText} onChange={e=>setParameters({...parameters,[outputId]:e.target.value})} placeholder={t("JSON array, e.g. [42]")}/></label></div>
          <SqlEditor key={active.id} text={active.text} onEdit={text=>change({...active,text,dirty:true})} onExecute={menu('execute')} onSave={()=>saveTab(active.id)} onFormat={menu('format')} onAction={action=>window.setTimeout(()=>handlers.current(action),0)}
            canExecute={complete} busy={!!busy} selection={selection} schema={refs} dark={workspace.dark}/></>}
        {active?.kind==='table'&&<TableWorkbench key={active.id+':'+(info?.pid??'offline')+':'+tableRevision} tab={active}
          available={!!info&&profile?.id===active.ref.profileId} busy={!!busy} run={operation}
          onPane={pane=>change({...active,pane})}
          onConnect={()=>connectOpen(profiles.find(saved=>saved.id===active.ref.profileId))}
          onColumn={oid=>setDesign({...active.ref,action:'column',oid})}
          onIndex={(oid,availableColumns)=>setDesign({...active.ref,action:'index',oid,availableColumns})}
          onRename={oid=>setDesign({...active.ref,action:'rename',oid})}/>}
        {(active?.kind==='versions'||active?.kind==='objects')&&<Evidence key={active.kind} view={active.kind} available={evidence} models={models} pins={pins} onPin={setPins} run={operation} onInspect={setInspect} onVerified={showVerification} refresh={menu('refresh')}/>}
        {active?.kind==='monitor'&&<MonitorView data={monitor} refresh={monitorLoad}/>}
        {active?.kind==='help'&&<QuickStart local={community?{connected:!!info,done:(p,i,all)=>{setProfiles(all);connectDone(p,i);},disconnect}:undefined} recent={recent} open={openFile} command={handlers.current} version={appVersion} connection={info?.database} connect={()=>connectOpen(profile)}
          query={()=>sqlTab('SELECT 1 AS result;')} sample={()=>openSample()} archives={()=>archive('backup')}/>}
        {active?.kind==='archives'&&<ArchiveWorkbench key={archiveEntry.id} initial={archiveEntry.view} target={archiveEntry.target}
          catalog={catalog} database={info?.database} profileId={info?profile?.id:undefined} busy={!!busy} transaction={tx}
          refreshed={async()=>{bumpTables(n=>n+1);await refresh();}} show={message=>append(message,'success')} run={operation}/>}
        {!active&&<QuickStart local={community?{connected:!!info,done:(p,i,all)=>{setProfiles(all);connectDone(p,i);},disconnect}:undefined} recent={recent} open={openFile} command={handlers.current} version={appVersion} connection={info?.database} connect={()=>connectOpen(profile)} query={()=>sqlTab('SELECT 1 AS result;')} sample={()=>openSample()} archives={()=>archive('backup')}/>}
      </div>{active&&!workspace.fold[2]&&(!['table','archives','help'].includes(active?.kind??'')||tabBottom==='Messages')&&<><Split direction="y" onSize={d=>resize(2,-d)}/><Output height={workspace.coords[2]} page={tabBottom} setPage={setBottom} close={menu('output')} model={model} items={items} query={query} result={result} setResult={setResult} plan={plan} verification={verifiedInfo} logs={logs} history={history} busy={!!busy} db={info?.database} sql={runSql} run={operation} runQuery={sqlTab}/></>}</main>
      {!workspace.fold[1]?<Split direction="x" onSize={d=>resize(1,-d)}/>:<span/>}
      <aside className="inspector" hidden={workspace.fold[1]}><div className="panel-title"><PanelRight size={15}/> {t("Inspector")}</div><div className="inspector-scroll"><KeyValue values={Object.keys(inspect).length?inspect:heading}/>{Object.keys(inspect).length>0&&<button className="text-button" onClick={()=>setInspect({})}>{t("Show active workspace")}</button>}
        {active?.file&&<div className="inspector-file">
          <b>{t('File on disk')}</b><span>{active.file.path}</span>
          <button className="text-button" onClick={()=>reveal(active)}><FolderOpen/>{t('Show in folder')}</button>
        </div>}
        {evidence&&pins.root&&active?.kind!=='table'&&<div className="inspector-trust"><ShieldCheck size={14}/><div><b>{t("Trusted head")}</b><code title={pins.root}>{short(pins.root)}</code></div></div>}
        <div className="inspector-help">
          <h3>{t('Next steps')}</h3>
          <p>{active?.kind==='sql'?t('Select a statement and press Ctrl+Enter. Without a selection the entire script runs.'):model?t('Edit a cost or right-click to paste a row. Use Local preview to see the minimum for the base box.'):active?.kind==='table'?t('Right-click a cell to filter, sort, or duplicate a row. Review changes before saving.'):t('Right-click an item or press Shift+F10 for its actions.')}</p>
          {active?.kind==='sql'&&<button className="text-button" onClick={menu('templates')}><FileSearch/>{t('Browse examples')}</button>}
          {!complete&&active?.kind!=='help'&&<button className="text-button" onClick={menu('connect')}><Plug/>{t('Connection Manager')}</button>}
          <button className="text-button" onClick={menu('commands')}><Search/>{t('All commands')} · Ctrl+K</button>
          <button className="text-button" onClick={quickStart}><BookOpen/>{t('Open guide')} · F1</button>
        </div>
      </div></aside>
    </div>
    <footer className="status"><span><i className={complete?'online':''}/>{complete?(profile?.name??t('Connected')):t("Disconnected")}</span><span className="status-server">{info?'PhyDB 1.0':community?'PhyDB Community':'PhyDB Studio'}</span>
      {busy&&<span role="status" className="busy"><RefreshCw size={12}/>{t(busy)}</span>}<span className="status-right">{elapsed!==undefined&&<span>{elapsed.toFixed(2)} {t("ms")}</span>}{result?.sets[0]&&<span>{t('{n} rows loaded',{n:result.sets[0].rows.length})}</span>}<span>{t(statusName(tx))}</span><span>UTF-8</span></span></footer>
    {notice&&<button className="save-notice" role="status" onClick={()=>setNotice('')}>{notice}</button>}
    {launcher&&<Launcher key={launcher} mode={launcher} entries={entries(launcher)} close={()=>setLauncher(undefined)}/>}
    {rename&&<Rename name={rename.title} close={()=>setRename(undefined)} done={title=>{
      if(rename.kind==='model')change({...rename,title,model:{...rename.model,name:title},dirty:true});
      if(rename.kind==='sql')change({...rename,title});
      setRename(undefined);
    }}/>}
    {design&&<TableDesigner request={design} busy={!!busy} run={operation} close={()=>setDesign(undefined)} done={designDone} openSql={sqlTab}/>}
    {modal&&<Connection credentials={credentials} profiles={profiles} selected={connectPreset} onClose={()=>setModal(false)} onConnect={connectDone} task={operation} onProfiles={setProfiles}/>}
    {confirm&&<div className="overlay" onKeyDown={e=>{if(e.key==='Escape')setConfirm(null);}}><section role="dialog" aria-modal="true" aria-label={t(confirm.title)} className="dialog confirmation"><header><ShieldCheck size={18}/><h2>{t(confirm.title)}</h2></header><p>{t(confirm.text)}</p><footer><button className="button" autoFocus onClick={()=>setConfirm(null)}>{t("Cancel")}</button><button className="button primary" onClick={()=>{const fn=confirm.action;setConfirm(null);fn();}}>{t(confirm.label)}</button></footer></section></div>}
  </div></ActionMenus></LanguageContext.Provider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
