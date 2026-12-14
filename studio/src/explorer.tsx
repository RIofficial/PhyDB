import {useTranslation} from './i18n';
import {useState} from 'react';
import {useActionMenu,type MenuAction} from './action-menu';
import {Activity,Boxes,Braces,Database,FlaskConical,FolderTree,History,Layers,Plug,Plus,Search,Server,Table2,Trash2,Columns3,Code2,Save,Copy,Download,RefreshCw,Unplug,Pencil,Archive} from 'lucide-react';
import {type Catalog,type Info,type Profile,type Relation,type StoredModel,type Tab,type TablePane} from './types';
import {FileCode2,FolderOpen,BookOpen,FilePlus2,ListChecks,KeyRound,Hash,Clipboard,HardDrive,MoreHorizontal} from 'lucide-react';
import {Branch} from './ui';
export const quote=(s:string)=>'"'+s.replaceAll('"','""')+'"';
export function Explorer({hidden,profiles,profile,info,catalog,models,tabs,active,connect,choose,command,runQuery,inspect,useModel,tabActions,modifyTable,draftActionsDisabled,openRelation,newSchema,newTable,exportRelation,backupRelation,copyName,refreshCatalog,forgetProfile,disconnect}:{hidden:boolean;profiles:Profile[];profile?:Profile;info?:Info;catalog?:Catalog;models:StoredModel[];tabs:Tab[];active?:Tab;connect:(p?:Profile)=>void;choose:(id:string)=>void;command:(s:string)=>void;runQuery:(text:string,title?:string)=>void;inspect:(p:Record<string,unknown>)=>void;useModel:(id:string)=>void;tabActions:(tab:Tab)=>MenuAction[];modifyTable:(relation:Relation,action:'column'|'index'|'rename'|'insert'|'update'|'columns')=>void;draftActionsDisabled:boolean;openRelation:(relation:Relation,pane?:TablePane)=>void;newSchema:()=>void;newTable:(schema:string)=>void;exportRelation:(relation:Relation)=>void;backupRelation:(relation:Relation)=>void;copyName:(name:string)=>void;refreshCatalog:()=>void;forgetProfile:(profile:Profile)=>void;disconnect:()=>void}){
  const {t}=useTranslation();
  const [filter,setFilter]=useState('');
  const {context,open}=useActionMenu();
  const refresh={label:'Refresh catalog',icon:<RefreshCw/>,run:refreshCatalog};
  const newQuery={label:'New Query',icon:<FilePlus2/>,run:()=>command('new')};
  const manager={label:'New connection',icon:<Plug/>,run:()=>connect()};
  const openLocal={label:'Open SQL / Model',icon:<FolderOpen/>,run:()=>command('open')};
  const templates={label:'SQL templates',icon:<Code2/>,run:()=>command('templates')};
  const recent={label:'Recent files',icon:<History/>,run:()=>command('recent')};
  const backup={label:'Backup database',icon:<Archive/>,run:()=>command('backup')};
  const restore={label:'Restore archive',icon:<History/>,run:()=>command('restore')};
  const monitor={label:'Transaction Monitor',icon:<Activity/>,run:()=>command('monitor')};
  const copy=(name:string)=>({label:'Copy name',icon:<Copy/>,run:()=>copyName(name)});
  const queryMenu=[newQuery,openLocal,recent,templates,{label:'Query history',icon:<History/>,run:()=>command('history')}];
  const modelMenu=[{label:'New physical model',icon:<Plus/>,run:()=>command('model-new')},openLocal,recent,
    {label:'Open Sample Workspace',icon:<Layers/>,run:()=>command('sample')},
    {label:'Offline exercise',icon:<BookOpen/>,run:()=>command('practice')}];
  const workspaceMenu=[manager,newQuery,openLocal,recent,templates,modelMenu[0],{label:'Find command',icon:<Search/>,run:()=>command('commands'),shortcut:'Ctrl+K'}];
  const system=(schema:string)=>schema==='phydb_evidence'||schema==='information_schema'||schema.startsWith('pg_');
  function relationActions(relation:Relation){
    const full=quote(relation.schema)+'.'+quote(relation.name);
    const writable=!system(relation.schema)&&['r','p'].includes(relation.kind);
    const edit=(label:string,action:Parameters<typeof modifyTable>[1])=>({label,run:()=>modifyTable(relation,action),disabled:draftActionsDisabled});
    const entries:MenuAction[]=[
      {label:'Open data',icon:<Table2/>,run:()=>openRelation(relation,'Data')},
      {label:'Inspect columns',icon:<Columns3/>,run:()=>openRelation(relation,'Columns')},
      {label:'Indexes',icon:<KeyRound/>,run:()=>openRelation(relation,'Indexes')},
      {label:'Constraints',icon:<ListChecks/>,run:()=>openRelation(relation,'Constraints')},
      {label:'Definition',icon:<Code2/>,run:()=>openRelation(relation,'Definition')},
      {label:'Open SELECT in editor',icon:<FileCode2/>,separator:true,run:()=>runQuery('SELECT * FROM '+full+' LIMIT 1000;',relation.name+'.sql')},
      {label:'Count rows in editor',icon:<Hash/>,run:()=>runQuery('SELECT count(*) AS row_count FROM '+full+';',relation.name+'-count.sql')}
    ];
    if(writable)entries.push(edit('INSERT template','insert'),edit('UPDATE by primary key','update'),
      {...edit('Add column','column'),icon:<Plus/>,separator:true},edit('New index','index'),edit('Rename table','rename'));
    entries.push({label:'Export table CSV',icon:<Download/>,run:()=>exportRelation(relation),separator:true});
    if(!system(relation.schema))entries.push({label:'Back up this table',icon:<Archive/>,run:()=>backupRelation(relation)});
    entries.push({label:'Copy qualified name',icon:<Copy/>,run:()=>copyName(full),separator:true},{...edit('Copy column names','columns'),icon:<Clipboard/>});
    return context('Database object actions',entries);
  }
  const keyword=filter.trim().toLowerCase();
  const match=(x:string)=>x.toLowerCase().includes(keyword);
  const contains=(schema:string,kind?:string)=>!!keyword&&(
    ((!kind||kind==='Functions')&&catalog?.functions.some(x=>x.schema===schema&&match(x.name)))||
    !!catalog?.relations.some(x=>x.schema===schema&&(!kind||(kind==='Tables'?'rpf':kind==='Views'?'vm':'').includes(x.kind))&&match(x.name)));
  function draftRow(tab:Tab){
    const actions=tabActions(tab);
    const label=tab.kind==='model'?'Model draft actions':'SQL draft actions';
    return <div key={tab.id} className={'draft-line '+(tab.id===active?.id?'current':'')}>
      <button className={'tree-row '+(tab.kind==='model'?'draft-row':'script-row')+(tab.id===active?.id?' selected':'')} onClick={()=>choose(tab.id)}
        title={tab.file?.path??tab.title} aria-haspopup="menu" {...context(label,actions)}>
        {tab.kind==='model'?<Layers size={14}/>:<FileCode2 size={14}/>}<span>{tab.title}</span>{tab.dirty&&<i className="dirty-mark"/>}
      </button>
      <button className="bare more-actions" title={t('Open actions')} aria-label={t('Open actions')} aria-haspopup="menu" onClick={e=>open(label,actions,e.currentTarget)}><MoreHorizontal/></button>
    </div>;
  }
  return <aside className="explorer" hidden={hidden}><div className="panel-title"><FolderTree size={15}/> {t("PhyDB Explorer")} <button className="bare" aria-label={t("New connection")} onClick={()=>connect()}><Plus size={15}/></button></div>
    <div className="explorer-search"><Search size={14}/><input aria-label={t("Filter database objects")} value={filter} onChange={e=>setFilter(e.target.value)} placeholder={t("Filter objects")}/></div>
    <div className="tree-scroll" onContextMenu={context('Workspace tab actions',workspaceMenu).onContextMenu}><Branch label={t("PhyDB connections")} {...context('Connection actions',[manager,openLocal,recent])} open icon={<Server size={15}/>}>
      {!profiles.length&&<button className="tree-row" onClick={()=>connect()}><Plug size={14}/> {t("Add PhyDB connection")}</button>}
      {profiles.filter(p=>match(p.name)||p.id===profile?.id).map(p=><Branch key={p.id+String(p.id===profile?.id)} label={p.name} open={p.id===profile?.id} icon={<Database size={14}/>}
        {...context('Connection actions',[
          {label:'Connect…',icon:<Plug/>,run:()=>connect(p),disabled:!!info&&profile?.id===p.id},
          {label:'Edit connection',icon:<Pencil size={15}/>,run:()=>connect(p)},
          {label:'Copy connection address',icon:<Copy/>,run:()=>copyName(p.host+':'+p.port+'/'+p.database)},
          ...(info&&profile?.id===p.id?[newQuery,refresh,monitor,backup,restore]:[]),
          {label:'Disconnect',icon:<Unplug size={15}/>,run:disconnect,disabled:!info||profile?.id!==p.id},
          {label:'Remove connection profile',icon:<Trash2 size={15}/>,run:()=>forgetProfile(p),disabled:!!info&&profile?.id===p.id,separator:true}
        ])}>
        {p.id===profile?.id&&info?<Branch label={info.database} open icon={<Database size={14}/>}
          {...context('Database object actions',[
            newQuery,templates,{label:'New schema',icon:<Plus/>,run:newSchema},refresh,monitor,backup,restore,copy(info.database)
          ])}>
          {(catalog?.schemas??[]).map(s=><Branch key={s.name+String(contains(s.name))} label={s.name} open={s.name==='public'||contains(s.name)} icon={<FolderTree size={14}/>}
            {...context('Database object actions',[...(!system(s.name)?[{label:'New table',icon:<Plus/>,run:()=>newTable(s.name)}]:[]),newQuery,refresh,copy(s.name)])}>
            {(['Tables','Views','Functions'] as const).map(kind=><Branch key={kind+String(contains(s.name,kind))} open={contains(s.name,kind)} label={t(kind)} icon={kind==='Functions'?<Braces size={13}/>:<Table2 size={13}/>}
              {...context('Database object actions',[...(kind==='Tables'&&!system(s.name)?[{label:'New table',icon:<Plus/>,run:()=>newTable(s.name)}]:[]),newQuery,templates,refresh])}>
              {kind==='Functions'?(catalog?.functions??[]).filter(x=>x.schema===s.name&&match(x.name)).map((f,i)=><button key={i} className="tree-row" title={f.signature} {...context('Database object actions',[
                  {label:'Inspect function',icon:<Braces/>,run:()=>inspect({type:'Function',schema:f.schema,name:f.name,arguments:f.signature})},
                  {label:'Copy signature',icon:<Copy/>,run:()=>copyName(quote(f.schema)+'.'+quote(f.name)+'('+f.signature+')')},copy(f.name),newQuery])} onClick={()=>inspect({type:'Function',schema:f.schema,name:f.name,arguments:f.signature})}><Braces size={13}/>{f.name}</button>):
                (catalog?.relations??[]).filter(x=>x.schema===s.name&&(kind==='Tables'?'rpf':'vm').includes(x.kind)&&match(x.name)).map(relation=><button key={relation.name} className="tree-row" onClick={()=>openRelation(relation)}
                  aria-haspopup="menu" {...relationActions(relation)}><Table2 size={13}/><span>{relation.name}</span></button>)}
            </Branch>)}</Branch>)}
          <Branch {...context('Database object actions',[refresh,templates])} label={t("Extensions")} icon={<Boxes size={14}/>}>{(catalog?.extensions??[]).map(e=><button key={e.name} {...context('Database object actions',[copy(e.name),{label:'Copy version',icon:<Copy/>,run:()=>copyName(e.version)},refresh])} className="tree-row" onClick={()=>inspect({type:'Extension',name:e.name,version:e.version})}><Boxes size={13}/>{e.name}<small>{e.version}</small></button>)}</Branch>
        </Branch>:<button className="tree-row" onClick={()=>connect(p)}>{t("Connect…")}</button>}
      </Branch>)}</Branch>
      <div className="tree-divider"/>
      <Branch label={t("SQL scripts")} open icon={<FileCode2 size={15}/>} {...context('SQL draft actions',queryMenu)}>
        {tabs.filter(tab=>tab.kind==='sql'&&match(tab.title)).map(draftRow)}
        <button className="tree-row muted" onClick={()=>command('open')} {...context('SQL draft actions',queryMenu)}><FolderOpen size={14}/>{t('Open SQL / Model')}</button>
        <button className="tree-row muted" onClick={()=>command('templates')} {...context('SQL draft actions',queryMenu)}><Code2 size={14}/>{t('SQL templates')}</button>
      </Branch>
      <Branch label={t("Physical Models")} open icon={<FlaskConical size={15}/>} {...context('Model draft actions',modelMenu)}>
        {tabs.filter(tab=>tab.kind==='model'&&match(tab.title)).map(draftRow)}
        {models.filter(m=>match(m.id)).map(m=><button key={m.id} {...context('Database object actions',[
          {label:'Version History',icon:<History/>,run:()=>useModel(m.id)},
          {label:'Copy model ID',icon:<Copy/>,run:()=>copyName(m.id)},
          {label:'Copy version root',icon:<Copy/>,run:()=>copyName(m.root)},refresh])} className="tree-row mono" title={m.id} onClick={()=>useModel(m.id)}><Database size={13}/>{m.id.slice(0,8)} <small>{t("v")}{m.version}</small></button>)}
        <button className="tree-row muted" {...context('Model draft actions',modelMenu)} onClick={()=>command('model-new')}><Plus size={14}/> {t("New physical model")}</button>
      </Branch>
      <button className="tree-row branch-link" {...context('Database object actions',[{label:'Evidence Objects',run:()=>command('objects')},{label:'Version History',run:()=>command('versions')},refresh])} onClick={()=>command('objects')}><Layers size={15}/> {t("Evidence Objects")}</button>
      <button className="tree-row branch-link" {...context('Database object actions',[{label:'Version History',run:()=>command('versions')},{label:'Evidence Objects',run:()=>command('objects')},refresh])} onClick={()=>command('versions')}><History size={15}/> {t("Version History")}</button>
      <button className="tree-row branch-link" {...context('Database object actions',[backup,restore])} onClick={()=>command('backup')}><Archive size={15}/> {t("Backup and restore")}</button>
      <button className="tree-row branch-link" {...context('Database object actions',[monitor,templates,refresh])} onClick={()=>command('monitor')}><Activity size={15}/> {t("Transaction Monitor")}</button>
    </div><div className="explorer-foot"><button className="text-button" onClick={()=>command('recent')}>{t("Recent files")}</button><button className="text-button" onClick={()=>command('sample')}>{t("Open Sample Workspace")}</button></div>
  </aside>;
}
