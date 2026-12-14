import {useEffect,useRef,useState} from 'react';
import {ArrowRight,FileCode2,FolderOpen,Search,X,Check,TriangleAlert} from 'lucide-react';
import type {Model,RecentFile} from './types';
import {useTranslation} from './i18n';

export const templates=[
  {title:'Test the session',sql:'SELECT current_database() AS database_name,\n       current_user AS account,\n       current_timestamp AS server_time;'},
  {title:'Practice grouping',sql:"WITH readings(sensor, value) AS (\n  VALUES ('A', 10), ('A', 14), ('B', 8), ('B', 12)\n)\nSELECT sensor, count(*) AS samples, avg(value) AS mean_value\nFROM readings\nGROUP BY sensor\nORDER BY sensor;"},
  {title:'List business tables',sql:"SELECT table_schema, table_name, table_type\nFROM information_schema.tables\nWHERE table_schema NOT IN ('pg_catalog', 'information_schema', 'phydb_evidence')\nORDER BY 1, 2;"},
  {title:'Largest tables',sql:"SELECT schemaname, relname,\n       pg_size_pretty(pg_total_relation_size(relid)) AS total_size\nFROM pg_stat_user_tables\nORDER BY pg_total_relation_size(relid) DESC\nLIMIT 30;"},
  {title:'Index usage',sql:'SELECT schemaname, relname, indexrelname, idx_scan\nFROM pg_stat_user_indexes\nORDER BY idx_scan DESC;'},
  {title:'Waiting sessions',sql:"SELECT pid, state, wait_event_type, wait_event, pg_blocking_pids(pid) AS blockers\nFROM pg_stat_activity\nWHERE datname = current_database() AND wait_event IS NOT NULL;"},
  {title:'Installed extensions',sql:'SELECT extname, extversion\nFROM pg_extension\nORDER BY extname;'}
];
export type LauncherMode='commands'|'templates'|'recent'|'history';
export type Entry={title:string;hint?:string;run:()=>void;remove?:()=>void};
export function Launcher({mode,entries,close}:{mode:LauncherMode;entries:Entry[];close:()=>void}){
  const {t}=useTranslation();
  const [search,setSearch]=useState(''),[index,setIndex]=useState(0);
  const list=entries.filter(e=>(e.title+' '+(e.hint||'')).toLowerCase().includes(search.toLowerCase()));
  const title=t({commands:'Find command',templates:'SQL templates',recent:'Recent files',history:'Query history'}[mode]);
  const node=useRef<HTMLDivElement>(null);
  useEffect(()=>{node.current?.querySelector('.current')?.scrollIntoView({block:'nearest'});},[index]);
  const choose=(entry?:Entry)=>{if(entry){close();entry.run();}};
  return <div className="overlay picker" onMouseDown={e=>{if(e.target===e.currentTarget)close();}} onKeyDown={e=>{if(e.key==='Escape')close();}}>
    <section className="dialog picker-body" role="dialog" aria-label={title} aria-modal="true">
      <header><Search size={17}/><h2>{title}</h2><button className="bare" aria-label={t('Close')} onClick={close}><X/></button></header>
      <input autoFocus aria-label={t('Search')} placeholder={t('Type to filter, Enter to open')} value={search}
        onChange={e=>{setSearch(e.target.value);setIndex(0);}}
        onKeyDown={e=>{
          if(e.nativeEvent.isComposing)return;
          if(e.key==='Enter')choose(list[index]);
          if(['ArrowUp','ArrowDown'].includes(e.key)&&list.length){e.preventDefault();setIndex((index+list.length+(e.key==='ArrowUp'?-1:1))%list.length);}
        }}/>
      <div className="picker-items" ref={node}>
        {list.length===0&&<p>{t('No matching items')}</p>}
        {list.map((entry,i)=><div key={i} className={i===index?'current':''} onMouseMove={()=>setIndex(i)}>
          <button onClick={()=>choose(entry)} title={entry.hint}>
            {mode==='recent'?<FolderOpen/>:mode==='commands'?<ArrowRight/>:<FileCode2/>}
            <span>{entry.title}{entry.hint&&<small>{entry.hint}</small>}</span>
          </button>
          {entry.remove&&<button className="bare" title={t('Remove from recent files')} aria-label={t('Remove from recent files')} onClick={()=>{entry.remove?.();setIndex(0);}}><X/></button>}
        </div>)}
      </div>
    </section>
  </div>;
}
export function Rename({name,done,close}:{name:string;done:(name:string)=>void;close:()=>void}){
  const {t}=useTranslation();
  const [value,set]=useState(name);
  return <div className="overlay" onKeyDown={e=>{if(e.key==='Escape')close();}}>
    <form className="dialog rename" role="dialog" aria-label={t('Rename draft')} aria-modal="true" onSubmit={e=>{e.preventDefault();if(value.trim())done(value.trim());}}>
      <header><h2>{t('Rename draft')}</h2></header>
      <div><input aria-label={t('Draft name')} autoFocus onFocus={e=>e.target.select()} required maxLength={128} value={value} onChange={e=>set(e.target.value)}/>
      <p>{t('This does not rename a file on disk.')}</p></div>
      <footer><button className="button" type="button" onClick={close}>{t('Cancel')}</button><button className="button primary" disabled={!value.trim()}>{t('Rename')}</button></footer>
    </form>
  </div>;
}

export type Preview={model:Model;size:number;feasible:number;result:null|{unary:string;coupling:string;objective:string;labels:number[];ranks:number[]}};
export function PreviewBar({data,close}:{data:Preview;close:()=>void}){
  const {t}=useTranslation(),r=data.result;
  return <section className="preview-bar" aria-label={t('Local preview')}>
    <div>{r?<Check size={16}/>:<TriangleAlert size={16}/>}<b>{t('Local preview')}</b>
      <span>{t('Base box only · no server certificate')}</span>
      <button className="bare" aria-label={t('Close')} onClick={close}><X/></button></div>
    {r?<><div><strong>{t('Objective')} {r.objective}</strong> = {t('Unary cost')} {r.unary} + {t('Switching cost')} {r.coupling}
      <span>{t('Feasible assignments')} {data.feasible} / {data.size}</span></div>
      <div className="witness">{r.labels.map((label,i)=><span key={i}>{data.model.variables?.[i]||'v'+(i+1)} <b>{label}{data.model.unit}</b></span>)}</div></>:<p>{t('No feasible assignment')}</p>}
  </section>;
}
export function RecentList({files,open,more}:{files:RecentFile[];open:(id:string)=>void;more:()=>void}){
 const {t}=useTranslation();
 if(!files.length)return null;
 return <div className="guide-recent"><h3>{t('Recent files')}</h3>
   {files.slice(0,3).map(f=><button key={f.id} title={f.path} onClick={()=>open(f.id)}><FileCode2/><strong>{f.name}</strong><span>{f.path}</span></button>)}
   <button className="text-button" onClick={more}>{t('All recent files')}…</button></div>;
}
