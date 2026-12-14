import {useTranslation} from './i18n';
import {useEffect,useState} from 'react';
import {ArrowLeft,ArrowRight,RefreshCw,ShieldCheck,GitCompare,FileKey,Layers,History,Search} from 'lucide-react';
import {api,display,short,type Inspect,type StoredModel,type Version,type Pins,type Floor} from './types';
import {Empty,Grid,IconButton,objectGrid,Export} from './ui';

export type Task=(label:string,job:()=>Promise<void>)=>void;
export function Evidence({view,available,models,pins,onPin,run,onInspect,onVerified,refresh}:{view:'versions'|'objects';available:boolean;models:StoredModel[];pins:Pins;onPin:(p:Pins)=>void;run:Task;onInspect:(p:Record<string,unknown>)=>void;onVerified:(p:Record<string,unknown>)=>void;refresh:()=>void}){
  const {t}=useTranslation();
  const [id,setId]=useState(pins.id||models[0]?.id||''),[offset,setOffset]=useState(0),[search,setSearch]=useState(''),[rows,setRows]=useState<Version[]>([]),[objects,setObjects]=useState<Record<string,unknown>[]>([]),[floor,setFloor]=useState<Floor[]>([]),[selected,setSelected]=useState<Version|null>(null),[object,setObject]=useState<Inspect|null>(null),[first,setFirst]=useState(''),[second,setSecond]=useState(''),[index,setIndex]=useState(0),[diff,setDiff]=useState<Record<string,unknown>[]>([]),[tag,setTag]=useState('');
  const load=(page=offset,model=id)=>{if(!model)return;run(view==='objects'?'Read objects':'Read versions',async()=>{
    if(view==='versions'){setRows(await api('versions',{id:model,offset:page,search}));setFloor(await api('floor',model));}
    else setObjects(await api('objects',{id:model,offset:page,tag}));
    setOffset(page);
  });};
  useEffect(()=>{if(/^[a-f0-9-]{36}$/i.test(pins.id))setId(pins.id);},[pins.id]);
  useEffect(()=>{
    setSelected(null);setObject(null);setFirst('');setSecond('');setDiff([]);setRows([]);setObjects([]);setFloor([]);
    if(/^[a-f0-9-]{36}$/i.test(id)&&available)load(0);
  },[view,available,id]);
  const select=(r:Version)=>{setSelected(r);setSecond(r.root);onInspect({type:'Version',model:id,version:r.version,root:r.root,parent:r.parent,cost:r.cost,bundle:r.bundle});};
  const inspect=(hash:string,kind?:string)=>run('Inspect evidence',async()=>{const o=await api<Inspect>('object',{id,hash,tag:kind});setObject(o);onInspect({type:'Format-83 · '+o.tag,hash,codec:o.codec,canonical_bytes:o.raw_length,stored_bytes:o.stored,content_address:o.verified?'Accepted':'Unavailable',packet_kind:o.packetKind});});
  const verifyVersion=()=>{if(!selected)return;run('Verify version',async()=>{const v=await api<{result:string[];elapsed:number}>('historical',{id,root:selected.root,index});onVerified({operation:'Selected version',mathematics:'Accepted',content:'Accepted',trustedRoot:selected.root,elapsed:v.elapsed,objective:v.result[0],witness:v.result.slice(1).join(', '),history:'Scope limited to this version',measurement:'Outside certificate scope'});});};
  const audit=()=>run('Audit retained history',async()=>{const r=await api<{versions:string;elapsed:number;signed:boolean}>('audit',pins);
    onVerified({operation:'Retained history',mathematics:r.signed?'Verified after signed checkpoint':'Accepted',content:'Accepted',history:'Accepted',trustedRoot:pins.root,earliest:pins.earliest,signature:r.signed?'Accepted':'No signer supplied',versions:r.versions,elapsed:r.elapsed,measurement:'Outside certificate scope'});
  });
  const compare=()=>run('Compare versions',async()=>{const r=await api<{items:{header:string[];costs:string[];addresses:Record<string,string|undefined>}[];elapsed:number}>('compare',{id,first,second,index});const [a,b]=r.items;
    const out:Record<string,unknown>[]=[{field:'Objective',first:a.header[0],second:b.header[0]}];
    const fieldNames:Record<string,string>={model:'model address',cost:'cost address',bundle:'bundle address',anchor:'anchor address'};
    a.header.slice(1).forEach((v,i)=>{if(v!==b.header[i+1])out.push({field:'Witness rank '+(i+1),first:v,second:b.header[i+1]});});
    for(const [name,left] of Object.entries(a.addresses)){
      const right=b.addresses[name];
      if(left&&right)out.push({field:fieldNames[name],first:left,second:right,shared:left===right});
    }
    a.costs.forEach((v,i)=>{if(v!==b.costs[i])out.push({field:'Cost '+i,first:v,second:b.costs[i]});});
    setDiff(out);
  });
  const difference=objectGrid(diff.map(row=>({
    [t('Field')]:t(String(row.field)),[t('First')]:row.first,[t('Second')]:row.second,[t('Shared')]:row.shared
  })));
  if(!available)return <Empty>{t("Connect to PhyDB to browse evidence and audit version history.")}</Empty>;
  return <div className="pane-scroll evidence-content">
    <div className="section-heading"><div><h2>{view==='versions'?t("Version History"):t("Evidence Objects")}</h2><p>{view==='versions'?t("Linear Format-83 version history"):t("Content addresses, canonical bytes and proof dependencies")}</p></div><IconButton icon={<RefreshCw/>} label={t("Refresh models")} onClick={refresh}/></div>
    <form className="strip evidence-search" onSubmit={e=>{e.preventDefault();if(id)load(0);}}>
      <label>{t("Model UUID")} <input aria-label={t("Evidence model UUID")} value={id} onChange={e=>setId(e.currentTarget.value)} list="model-list" placeholder={t("Model UUID")}/></label>
      <datalist id="model-list">{models.map(m=><option key={m.id} value={m.id}>{m.version}</option>)}</datalist>
      {view==='versions'?<input aria-label={t("Find version")} placeholder={t("Version or root prefix")} value={search} onChange={e=>setSearch(e.target.value)}/>:
        <select aria-label={t("Evidence type")} value={tag} onChange={e=>setTag(e.target.value)}><option value="">{t("All types")}</option>{['M','N','L','F','Q','A','P'].map(x=><option key={x}>{x}</option>)}</select>}
      <button className="button" type="submit"><Search size={14}/> {t("Load")}</button>
      <IconButton icon={<ArrowLeft/>} label={t("Previous")} disabled={!offset} onClick={()=>load(Math.max(0,offset-100))}/>
      <IconButton icon={<ArrowRight/>} label={t("Next page")} disabled={(view==='versions'?rows:objects).length<100} onClick={()=>load(offset+100)}/>
    </form>
    {!id&&<Empty>{t("Select a model or enter its UUID to load evidence.")}</Empty>}
    {view==='versions'&&id&&<>
      <div className="timeline">{rows.map(r=><div key={r.root} className={'version-row '+(selected?.root===r.root?'selected':'')}>
        <button onClick={()=>select(r)}><History size={15}/><strong>{t("Version")} {r.version}</strong><code title={r.root}>{short(r.root)}</code><span>{t("Parent")} {r.parent=== '0'.repeat(64)?t("Genesis"):short(r.parent)}</span></button>
        <button className="bare" onClick={()=>{select(r);inspect(r.bundle,'Q');}} title={t("Inspect query bundle")}><Layers size={15}/></button>
      </div>)}</div>
      {!rows.length&&<Empty>{t("No visible versions match this model and filter.")}</Empty>}
      <div className="strip">
        <label>{t("Query index")} <input type="number" min="0" max="64" aria-label={t("Historical query index")} value={index} onChange={e=>setIndex(Number(e.target.value))} className="small-input"/></label>
        <IconButton icon={<ShieldCheck/>} label={t("Verify selected version")} onClick={verifyVersion} disabled={!selected}/>
        <IconButton icon={<FileKey/>} label={t("Pin selected root")} onClick={()=>{if(selected)onPin({...pins,id,root:selected.root});}} disabled={!selected}/>
      </div>
      <details className="detail-box" open><summary>{t("Trusted retained history")}</summary>
      <div className="trust-form">
        <label>{t("Trusted model ID")}<input aria-label={t("Trusted model ID")} value={pins.id} onChange={e=>onPin({...pins,id:e.target.value})}/></label>
        <label>{t("Trusted head")}<input aria-label={t("Trusted head")} className="mono" value={pins.root} placeholder={t("64 hex characters from an independent source")} onChange={e=>onPin({...pins,root:e.target.value})}/></label>
        <label>{t("Earliest retained version")}<input aria-label={t("Earliest retained version")} type="number" min="0" value={pins.earliest} onChange={e=>onPin({...pins,earliest:e.target.value})}/></label>
        <label>{t("Trusted signer (optional)")}<input aria-label={t("Trusted signer")} className="mono" value={pins.signer} onChange={e=>onPin({...pins,signer:e.target.value})}/></label></div>
        <p className="muted">{t("Use a head, retained boundary and signer obtained independently of the server. A pin explicitly records your trust choice.")}</p>
        <div className="inline"><IconButton icon={<ShieldCheck/>} label={t("Audit retained history")} primary onClick={audit} disabled={!pins.id||!pins.root||pins.earliest===''} />
        <IconButton icon={<FileKey/>} label={t("Validate signed checkpoint")} onClick={audit} disabled={!floor.length||!pins.signer||!pins.root}/></div>
        {floor.length>0&&<Grid set={objectGrid(floor.map(x=>({...x})))} height={125}/>}
      </details>
      <details className="detail-box"><summary>{t("Compare two verified versions")}</summary><div className="trust-form">
        <label>{t("First root")}<input aria-label={t("First comparison root")} value={first} onChange={e=>setFirst(e.target.value)}/></label>
        <label>{t("Second root")}<input aria-label={t("Second comparison root")} value={second} onChange={e=>setSecond(e.target.value)}/></label>
      </div><div className="inline"><button className="button" disabled={!selected} onClick={()=>setFirst(selected?.root??'')}>{t("Use selected as first")}</button>
      <IconButton icon={<GitCompare/>} label={t("Compare verified versions")} onClick={compare} disabled={!first||!second}/></div>
      {diff.length>0&&<><Grid set={difference} height={240}/><Export set={difference} name="verified-version-diff"/></>}</details>
    </>}
    {view==='objects'&&objects.length>0&&<><Grid set={objectGrid(objects)} onRow={row=>inspect(String(row[0]))} height={310}/><Export set={objectGrid(objects)} name="evidence-objects"/></>}
    {object&&<div className="object-detail"><div className="section-heading"><div><h2>{object.tag} {t("· Canonical object")}</h2><p className="mono">{object.hash}</p></div><span className="tag good">{t("Content address accepted")}</span></div>
      <div className="strip"><span>{object.raw_length} {t("decoded bytes")}</span><span>{object.stored} {t("stored bytes")}</span><span>{t("Codec")} {object.codec}</span></div>
      {object.links&&<ul className="links">{object.links.filter(x=>!/^0+$/.test(x.hash)).map((x,i)=><li key={i}><button className="text-button" title={x.hash} onClick={()=>inspect(x.hash)}>{x.type} · {short(x.hash)}</button></li>)}</ul>}
      <pre className="hex">{object.raw.match(/.{1,48}/g)?.map((line,i)=>i.toString(16).padStart(4,'0')+'  '+line.match(/../g)?.join(' ')).join('\n')}</pre>
      <p className="muted">{t("Decoded preview:")} {object.previewBytes} {t("bytes. Content integrity and mathematical verification are recorded independently.")}</p>
      {object.raw&&<button className="button" onClick={()=>void api('saveFile',{name:object.hash+'.hex',content:object.raw})}>{t("Export hex preview")}</button>}
    </div>}
  </div>;
}
const statusFields=new Set(['type','domain','objective','version_root','certificate','verification','transaction','connection','content_address','operation','mathematics','content','history','signature','measurement']);
export function KeyValue({values}:{values:Record<string,unknown>}){const {t}=useTranslation();return <dl className="properties">{Object.entries(values).filter(([,v])=>v!==undefined).map(([k,v])=><div key={k}><dt>{t(k.replaceAll('_',' ').replace(/([a-z])([A-Z])/g,'$1 $2').toLowerCase())}</dt><dd title={display(v)}>{typeof v==='string'&&statusFields.has(k)?t(v):display(v)}</dd></div>)}</dl>;}
