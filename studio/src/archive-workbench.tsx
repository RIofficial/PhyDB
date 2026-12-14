import {useEffect,useState} from 'react';
import {Archive,FolderOpen,ShieldCheck} from 'lucide-react';
import {useTranslation} from './i18n';
import {api,type Catalog,type Relation} from './types';
import {IconButton} from './ui';

type Mode='complete'|'structure'|'data';
type Scope='database'|'schema'|'table';
type Format='custom'|'plain';
type ToolStatus={available:boolean;directory:string;dump:string;restore:string;message:string};
type SavedArchive={file:string;name:string;bytes:number;format:Format;mode:Mode;scope:Scope;database:string;created:string};
type Preview={file:string;name:string;bytes:number;modified:number;toc:string;entries:number};
export type ArchiveView='backup'|'restore'|'recent';
type Props={
  initial:ArchiveView; target?:Relation; catalog?:Catalog; database?:string; profileId?:string;
  busy:boolean; transaction:string; refreshed:()=>Promise<void>; show:(message:string)=>void;
  run:(label:string,fn:()=>Promise<void>)=>void;
};
const modes={complete:'Structure and data',structure:'Structure only',data:'Data only'} as const;
const views={backup:'Create backup',restore:'Restore and verify',recent:'Recent backups'} as const;
const formats={custom:'Compressed archive (.dump)',plain:'SQL script (.sql)'} as const;
const scopes={database:'All business schemas',schema:'One schema',table:'One table'} as const;
const business=(name:string)=>name!=='phydb_evidence'&&name!=='information_schema'&&!name.startsWith('pg_');

export function ArchiveWorkbench({initial,target,catalog,database,profileId,busy,transaction,refreshed,show,run}:Props){
  const {t}=useTranslation();
  const [view,setView]=useState(initial);
  const [scope,setScope]=useState<Scope>(target?'table':'database');
  const [mode,setMode]=useState<Mode>('complete');
  const [restoreMode,setRestoreMode]=useState<Mode>('complete');
  const [format,setFormat]=useState<Format>('custom');
  const [chosenSchema,setSchema]=useState(target?.schema??'');
  const [chosenTable,setTable]=useState(target?.name??'');
  const [tools,setTools]=useState<ToolStatus>();
  const [recent,setRecent]=useState<SavedArchive[]>([]);
  const [preview,setPreview]=useState<Preview>();
  const [verified,setVerified]=useState(false);
  const [status,setStatus]=useState('');
  const [error,setError]=useState('');
  const schemas=(catalog?.schemas??[]).map(item=>item.name).filter(business);
  const schema=schemas.includes(chosenSchema)?chosenSchema:schemas[0]??'';
  const tables=(catalog?.relations??[]).filter(item=>item.schema===schema&&['r','p','m','v','f','S'].includes(item.kind));
  const table=tables.some(item=>item.name===chosenTable)?chosenTable:tables[0]?.name??'';
  const canWrite=!!profileId&&!!tools?.available&&!busy&&transaction==='I';

  useEffect(()=>{
    let mounted=true;
    Promise.all([api<ToolStatus>('archiveToolsStatus'),api<SavedArchive[]>('archiveHistory')]).then(([available,history])=>{
      if(mounted){setTools(available);setRecent(history);}
    }).catch(reason=>{if(mounted)setError(reason.message);});
    return ()=>{mounted=false;};
  },[]);

  function task(label:string,action:()=>Promise<void>){
    setError('');setStatus('');
    run(label,async()=>{try{await action();}catch(reason){setError((reason as Error).message);throw reason;}});
  }
  function chooseTools(){
    task('Check backup tools',async()=>{
      const result=await api<ToolStatus|null>('archiveToolsChoose');
      if(!result)return;
      if(result.available)setTools(result);
      else setError(result.message);
    });
  }
  function backup(){
    task('Create backup',async()=>{
      const result=await api<SavedArchive|null>('backup',{profileId,format,scope,mode,
        schema:scope!=='database'?schema:undefined,table:scope==='table'?table:undefined});
      if(!result)return;
      const label=t('Backup saved to {path}',{path:result.file});
      setStatus(label);show(label);
      setRecent(await api('archiveHistory'));
    });
  }
  function inspect(file?:string){
    task('Open backup archive',async()=>{
      const result=await api<Preview|null>(file?'archiveInspect':'archiveOpen',file);
      if(result){setPreview(result);setVerified(false);setView('restore');}
    });
  }
  function verify(){
    if(!preview)return;
    setVerified(false);
    task('Verify archive readability',async()=>{
      await api('archiveVerify',preview);
      setVerified(true);setStatus(t('The archive was read successfully.'));
    });
  }
  function restore(){
    if(!preview)return;
    task('Restore archive',async()=>{
      const result=await api<{message:string}|null>('restore',{profileId,archive:preview,mode:restoreMode});
      if(!result)return;
      setStatus(t('Archive restored'));show(t('Archive restored'));
      await refreshed();
    });
  }
  const selectMode=(value:Mode,change:(mode:Mode)=>void)=><label>{t('Contents')}<select value={value} onChange={e=>change(e.target.value as Mode)}>
    {Object.entries(modes).map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}</select></label>;
  return <section className="pane-scroll evidence-content archive-view" aria-label={t('Backup and restore')}>
    <header className="guide-heading"><Archive size={22}/><div><h2>{t('Backup and restore')}</h2>
      <p>{database?t('Connected to {database}',{database}):t('Connect to PhyDB first')}</p></div></header>
    <nav className="archive-navigation" aria-label={t('Archive actions')}>
      {Object.entries(views).map(([id,label])=><button key={id} className="button" aria-pressed={id===view}
        onClick={()=>{setView(id as ArchiveView);setError('');setStatus('');}}>{t(label)}</button>)}
    </nav>
    <div className="archive-tools">
      <div><b>{t('Backup tools')}</b><div className="muted">{tools?.available?tools.dump.replace(' (PostgreSQL)','')+' / '+tools.restore.replace(' (PostgreSQL)',''):
        tools?.message??t('Checking backup tools…')}</div>
      {tools?.directory&&<code>{tools.directory}</code>}</div>
      <IconButton label={t('Choose tools folder')} icon={<FolderOpen/>} onClick={chooseTools} disabled={busy}/>
    </div>
    {view==='backup'&&<>
      <h3>{t('Create backup')}</h3>
      <div className="archive-fields">
        <label>{t('Backup scope')}<select value={scope} onChange={e=>setScope(e.target.value as Scope)}>
          {Object.entries(scopes).map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}</select></label>
        {scope!=='database'&&<label>{t('Schema')}<select value={schema} onChange={e=>{setSchema(e.target.value);setTable('');}}>
          {schemas.map(name=><option key={name}>{name}</option>)}</select></label>}
        {scope==='table'&&<label>{t('Table')}<select value={table} onChange={e=>setTable(e.target.value)}>
          {tables.map(item=><option key={item.name}>{item.name}</option>)}</select></label>}
        {selectMode(mode,setMode)}
        <label>{t('Backup format')}<select value={format} onChange={e=>setFormat(e.target.value as Format)}>
          {Object.entries(formats).map(([id,label])=><option key={id} value={id}>{t(label)}</option>)}</select></label>
      </div>
      <p className="muted">{t('Business backups exclude the PhyDB evidence store. For a scoped backup, referenced objects may be needed on the target.')}</p>
      {format==='plain'&&<p className="muted">{t('Open the SQL script in the editor to review it. Use a compressed archive for guided restore.')}</p>}
      <IconButton label={t('Save backup…')} icon={<Archive/>} onClick={backup} primary disabled={!canWrite||(scope!=='database'&&!schema)||(scope==='table'&&!table)}/>
    </>}
    {view==='restore'&&<>
      <h3>{t('Restore and verify')}</h3>
      <p className="muted">{t('Open a trusted archive to review its contents before changing the connected database.')}</p>
      <IconButton label={t('Open backup archive')} icon={<FolderOpen/>} onClick={()=>inspect()} disabled={busy||!tools?.available}/>
      {preview&&<div className="archive-preview">
        <strong>{preview.name}</strong>
        <span className="muted">{t('{n} archive entries',{n:preview.entries})} · {preview.bytes.toLocaleString()} B{verified?' · '+t('Readable'):''}</span>
        <pre tabIndex={0} aria-label={t('Archive contents')}>{preview.toc}</pre>
        <div className="archive-actions">
          <IconButton label={t('Verify archive readability')} icon={<ShieldCheck/>} onClick={verify} disabled={busy||!tools?.available}/>
          {selectMode(restoreMode,setRestoreMode)}
          <IconButton label={t('Restore archive')} icon={<Archive/>} onClick={restore} disabled={!canWrite} primary/>
        </div>
        <p className="muted">{t('Restore runs as one transaction. Existing objects are kept, and conflicts roll back the restore.')}</p>
      </div>}
    </>}
    {view==='recent'&&<>
      <h3>{t('Recent backups')}</h3>
      {!recent.length&&<p className="muted">{t('No backups created in this workspace yet.')}</p>}
      <ul className="archive-recent">{recent.map(item=><li key={item.file}>
        <div><strong>{item.name}</strong>
          <span>{item.database} · {t(scopes[item.scope])} · {t(modes[item.mode])} · {item.bytes.toLocaleString()} B · {new Date(item.created).toLocaleString()}</span>
          <code>{item.file}</code></div>
        {item.format==='custom'&&<button className="button" disabled={busy||!tools?.available} onClick={()=>inspect(item.file)}>{t('Inspect backup')}</button>}
      </li>)}</ul>
    </>}
    {profileId&&transaction!=='I'&&<p className="muted">{t('Commit or roll back before working with archives.')}</p>}
    {error&&<p className="archive-error" role="alert">{error}</p>}
    {status&&<p className="archive-status" role="status">{status}</p>}
  </section>;
}
