import {useTranslation} from './i18n';
import {useState} from 'react';
import {Activity,ArrowRight,PanelBottom,RefreshCw,Terminal} from 'lucide-react';
import {api,display,type Execution,type History,type Log,type Model,type Monitor,type ResultSet,type Solve} from './types';
import {Empty,Export,Grid,IconButton,objectGrid} from './ui';
import {Witness} from './physical';
import {KeyValue,type Task} from './evidence';
const tabs=['Results','Messages','Execution Plan','Verification','Transaction Log','Terminal'] as const;
export type Bottom=typeof tabs[number];
export function Output({height,page,setPage,close,model,items,query,result,setResult,plan,verification,logs,history,busy,db,sql,run,runQuery}:{height:number;page:Bottom;setPage:(p:Bottom)=>void;close:()=>void;model?:Model;items:Solve[];query:number;result?:Execution;setResult:(x:Execution)=>void;plan?:ResultSet;verification:Record<string,unknown>;logs:Log[];history:History[];busy:boolean;db?:string;sql:(s:string)=>void;run:Task;runQuery:(s:string)=>void}){
  const {t}=useTranslation();
  const [setIndex,select]=useState(0),[terminal,setTerminal]=useState('');
  const current=result?.sets[setIndex]??result?.sets[0];
  return <section className="output" style={{height}}>
    <div className="output-tabs">{tabs.map(tab=><button key={tab} className={page===tab?'selected':''} onClick={()=>setPage(tab)}>{t(tab)}</button>)}<button className="bare output-collapse" title={t("Collapse output")} aria-label={t("Collapse output")} onClick={close}><PanelBottom size={15}/></button></div>
    <div className="output-body">
      {page==='Results'&&(model?<Witness model={model} items={items} query={query}/>:current?<><div className="strip compact"><span>{t('{n} rows loaded',{n:current.rows.length.toLocaleString()})} · {current.command||'SELECT'}</span>
        {result&&result.sets.length>1&&<select aria-label={t("Result set")} value={setIndex} onChange={e=>select(Number(e.target.value))}>{result.sets.map((s,i)=><option key={i} value={i}>{i+1} · {s.command}</option>)}</select>}
        {result?.more&&<IconButton icon={<ArrowRight/>} label={t("Load more rows")} disabled={busy} onClick={()=>run('Fetch result page',async()=>{const r=await api<Execution>('next');setResult({...r,sets:[{...r.sets[0],rows:[...result.sets[0].rows,...r.sets[0].rows]}]});})}/>}<Export set={current}/></div><Grid set={current} resultName="result" height={height-74}/></>:<Empty>{t("Execute SQL to populate the result table.")}</Empty>)}
      {page==='Execution Plan'&&(plan?<><pre className="plan">{plan.rows.map(x=>display(x[0])).join('\n')}</pre><Export set={plan} name="execution-plan"/></>:<Empty>{t("Use Explain or Explain Analyze to retrieve a server plan.")}</Empty>)}
      {page==='Verification'&&(Object.keys(verification).length?<KeyValue values={verification}/>:<Empty>{t("Verify a result or audit retained history to see its status.")}</Empty>)}
      {(page==='Messages'||page==='Transaction Log')&&<><div className="log-list">{logs.filter(x=>page!=='Transaction Log'||/Commit|ROLLBACK|BEGIN|COMMIT/i.test(x.text)).map((log,i)=><div key={i} className={'log '+log.kind}><time>{log.time}</time><span>{t(log.text)}{log.context&&<pre>{log.context}</pre>}</span></div>)}</div>
        {!logs.length&&<Empty>{t("Database messages and SQLSTATE details appear here.")}</Empty>}
        {page==='Messages'&&history.length>0&&<details className="detail-box"><summary>{t("Query history")}</summary>{history.slice(0,35).map(h=><button key={h.id} className="history-row" onClick={()=>runQuery(h.statement)}><time>{h.ts.slice(11,19)}</time><code>{h.statement.slice(0,130)}</code><small>{h.status}</small></button>)}</details>}</>}
      {page==='Terminal'&&<><div className="log-list">{logs.slice(0,8).map((l,i)=><div className="log" key={i}><time>{l.time}</time><span>{l.text}</span></div>)}</div>
        <form className="terminal-input" onSubmit={e=>{e.preventDefault();sql(terminal);setTerminal('');}}>
          <label htmlFor="sql-terminal">{db??t("disconnected")} =&gt;</label><input id="sql-terminal" aria-label={t("SQL terminal command")} value={terminal} onChange={e=>setTerminal(e.target.value)} placeholder={t("Enter SQL")} disabled={!db}/>
          <button className="button" disabled={!db||busy}><Terminal size={14}/>{t("Run")}</button></form></>}
    </div></section>;
}
export function MonitorView({data,refresh}:{data:Monitor;refresh:()=>void}){
  const {t}=useTranslation();
  const [view,setView]=useState('activity');
  const names:Record<string,string>={activity:'Sessions',locks:'Locks',relations:'Relations',wal:'WAL',database:'Database'};
  return <div className="pane-scroll evidence-content"><div className="section-heading"><div><h2><Activity size={16}/> {t("Transaction Monitor")}</h2><p>{t("Current server statistics and lock state")}</p></div><IconButton icon={<RefreshCw/>} label={t("Refresh monitor")} onClick={refresh}/></div>
    <div className="subtabs">{Object.entries(names).map(([k,n])=><button key={k} className={view===k?'selected':''} onClick={()=>setView(k)}>{t(n)}</button>)}</div>
    {data[view]?.error?<div className="notice">{data[view].error}</div>:data[view]?.rows.length?<><Grid set={objectGrid(data[view].rows)} height={440}/><Export set={objectGrid(data[view].rows)} name={'monitor-'+view}/></>:<Empty>{t("Refresh the monitor to load the available server statistics.")}</Empty>}
  </div>;
}
