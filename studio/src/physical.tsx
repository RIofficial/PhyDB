import {useActionMenu} from './action-menu';
import {useTranslation} from './i18n';
import {useEffect,useRef,useState} from 'react';
import {init,use,type EChartsType,type EChartsCoreOption} from 'echarts/core';
import {BarChart,LineChart,GraphChart,ScatterChart} from 'echarts/charts';
import {GridComponent,TooltipComponent,PolarComponent,DataZoomComponent} from 'echarts/components';
import {CanvasRenderer,SVGRenderer} from 'echarts/renderers';
import {Download,Plus,Trash2,Braces,CheckCircle2,Play} from 'lucide-react';
import {api,csv,display,type Model,type ModelPane,type Solve} from './types';
import {Empty,IconButton,objectGrid,Grid} from './ui';

use([BarChart,LineChart,GraphChart,ScatterChart,GridComponent,TooltipComponent,PolarComponent,DataZoomComponent,CanvasRenderer,SVGRenderer]);
const tabs:ModelPane[]=['Model','Costs','Constraints','Topology','Execution','Certificate'];
export const sampleName=(m:Model,i:number)=>m.variables?.[i]||'v'+(i+1);
export function checkDraft(m:Model){
  if(!m||typeof m.name!=='string'||!m.name.trim())throw Error('A model name is required');
  const n=m.lower?.length??0,k=m.labels?.length??0;
  if(!n||n>1024||k>60000||!Array.isArray(m.labels)||!Array.isArray(m.lower)||
     (m.variables!==undefined&&(!Array.isArray(m.variables)||m.variables.some(v=>typeof v!=='string')))||
     (m.unit!==undefined&&typeof m.unit!=='string')||
     [m.restrictedLower,m.restrictedUpper].some(bounds=>bounds!==undefined&&(!Array.isArray(bounds)||bounds.some(v=>!Number.isSafeInteger(v))))||
     !Array.isArray(m.edges)||!Array.isArray(m.costs)||!Array.isArray(m.upper)||!Array.isArray(m.offsets)||
     m.upper.length!==n||m.costs.length!==k||m.offsets.length!==n+1||m.offsets[0]!==0||m.offsets[n]!==k||
     m.offsets.some((v,i)=>!Number.isSafeInteger(v)||i>0&&m.offsets[i-1]>=v)||
     [...m.labels,...m.costs,...m.lower,...m.upper].some(v=>!Number.isSafeInteger(v))||
     m.edges.some(e=>!Array.isArray(e)||e.length!==4||e.some(x=>!Number.isSafeInteger(x))))
     throw Error('Model JSON has invalid dimensions or non-integer fields');
  return m;
}
function Chart({option,onSelect,exportName,dataset}:{option:EChartsCoreOption;onSelect?:(p:{dataIndex:number;dataType?:string})=>void;exportName:string;dataset?:unknown[][]}){
  const element=useRef<HTMLDivElement>(null),chart=useRef<EChartsType|null>(null);
  const choose=useRef(onSelect);choose.current=onSelect;
  useEffect(()=>{
    if(!element.current)return;
    const instance=init(element.current,undefined,{renderer:'canvas'});chart.current=instance;
    const observer=new ResizeObserver(()=>instance.resize());observer.observe(element.current);
    instance.on('click',e=>choose.current?.(e));
    return ()=>{observer.disconnect();instance.dispose();chart.current=null;};
  },[]);
  useEffect(()=>{chart.current?.setOption(option,true);},[option]);
  const svg=async()=>{
    const c=init(null,undefined,{renderer:'svg',ssr:true,width:900,height:450});
    try{c.setOption(option);await api('saveFile',{name:exportName+'.svg',content:c.renderToSVGString()});}finally{c.dispose();}
  };
  return <div className="chart-shell"><div className="chart" ref={element}/>
    <div className="inline chart-actions"><IconButton icon={<Download/>} label="SVG" onClick={()=>void svg()}/>
      <IconButton icon={<Download/>} label="PNG" onClick={()=>{const data=chart.current?.getDataURL({type:'png',pixelRatio:2,backgroundColor:typeof option.backgroundColor==='string'?option.backgroundColor:'#fff'});if(data)void api('saveFile',{name:exportName+'.png',content:data.split(',')[1],encoding:'base64'});}}/>
      {dataset&&<IconButton icon={<Download/>} label="CSV" onClick={()=>void api('saveFile',{name:exportName+'.csv',content:csv(dataset)})}/>}</div>
  </div>;
}
export function Witness({model,items,query}:{model:Model;items:Solve[];query:number}){
  const {t}=useTranslation();
  const entry=items.find(x=>x.query_index===query);
  if(!entry)return <Empty>{t("Execute a physical query to show its selected ranks.")}</Empty>;
  if(!entry.ranks)return <Empty>{t("The server returned infeasible for this query box.")}</Empty>;
  const rows=entry.ranks.map((rank,i)=>{const j=model.offsets[i]+Number(rank);return {
    [t('Variable')]:sampleName(model,i),[t('Selected rank')]:rank,[t('Label')]:model.labels[j],[t('Cost')]:model.costs[j]
  };});
  return <Grid set={objectGrid(rows,'PHYDB SOLVE')} height={215}/>;
}
function CostMatrix({model,onChange,selected,local,calculate}:{local?:number[];calculate:()=>void;model:Model;onChange:(m:Model)=>void;selected?:Solve}){
  const {t}=useTranslation();
  const {context}=useActionMenu();
  const [issue,setIssue]=useState('');
  const current=useRef(model);current.current=model;
  const copy=(text:string)=>void api('clipboardWrite',text).catch(e=>setIssue(e.message));
  const paste=async (start:number,count:number)=>{
    try{
      const text=(await api<string>('clipboardRead')).trim();
      const values=text.split(/[\s,;]+/);
      if(values.length!==count||values.some(v=>!/^\d+$/.test(v)||Number(v)>1e11))throw Error(t('Paste one nonnegative integer per cost.'));
      if(current.current!==model)return;
      const costs=[...model.costs];
      costs.splice(start,count,...values.map(Number));setIssue('');onChange({...model,costs});
    }catch(e){setIssue((e as Error).message);}
  };
  const max=model.costs.reduce((highest,cost)=>Math.max(highest,cost),1);
  const width=model.offsets.slice(1).reduce((longest,end,i)=>Math.max(longest,end-model.offsets[i]),0);
  const heat=(fraction:number)=>'color-mix(in srgb, var(--matrix-high) '+Math.round(fraction*100)+'%, var(--matrix-low))';
  const common=model.offsets.every((o,i)=>i===model.lower.length||model.labels.slice(o,model.offsets[i+1]).join()===model.labels.slice(0,width).join());
  return <div className="matrix-wrap">
    {issue&&<button className="table-error" onClick={()=>setIssue('')}>{issue} ×</button>}
    <div className="matrix-scroller"><table className="matrix" style={{minWidth:56+width*45}}><thead><tr><th scope="col">{t("Variable")}</th>{Array.from({length:width},(_,j)=><th scope="col" key={j}>{common?model.labels[j]+(model.unit??''):j}</th>)}</tr></thead>
    <tbody>{model.lower.map((_,i)=><tr key={i}><th scope="row">{sampleName(model,i)}</th>{Array.from({length:width},(_,j)=>{
      const k=model.offsets[i]+j;
      if(k>=model.offsets[i+1])return <td key={j}/>;
      const fraction=Math.max(0,Math.min(1,model.costs[k]/max));
      return <td key={j} {...context('Cost actions',[
        {label:'Copy cell',run:()=>copy(String(model.costs[k]))},
        {label:'Paste',run:()=>void paste(k,1)},
        {label:'Copy cost row',separator:true,run:()=>copy(model.costs.slice(model.offsets[i],model.offsets[i+1]).join('\t'))},
        {label:'Paste cost row',run:()=>void paste(model.offsets[i],model.offsets[i+1]-model.offsets[i])},
        {label:'Copy label',run:()=>copy(String(model.labels[k]))},
        {label:'Local preview',separator:true,run:calculate}
      ])} className={local?local[i]===j?'local-choice':'':selected?.ranks?.[i]===String(j)?'chosen':''} style={{backgroundColor:heat(fraction)}}>
        <input aria-label={t('Cost {variable} label {label}',{variable:sampleName(model,i),label:model.labels[k]})} title={sampleName(model,i)+' / '+model.labels[k]} type="number" min="0" value={model.costs[k]} onChange={e=>{
          const v=e.currentTarget.valueAsNumber;if(Number.isSafeInteger(v)&&v>=0){const costs=[...model.costs];costs[k]=v;onChange({...model,costs});}
        }}/></td>;
    })}</tr>)}</tbody></table></div>
    <div className="cost-key"><span>{t("Lower cost")}</span>{[0,.25,.5,.75,1].map(stop=><i className="cost-swatch" key={stop} aria-hidden style={{backgroundColor:heat(stop)}}/>)}<span>{t("Higher cost")}</span>{selected?.ranks&&<span className="witness-key">{t("Selected witness")}</span>}</div>
  </div>;
}
function ShapeEditor({model,onChange}:{model:Model;onChange:(m:Model)=>void}){
  const {t}=useTranslation();
  const [text,setText]=useState(JSON.stringify(model,null,2)), [error,setError]=useState('');
  useEffect(()=>{setText(JSON.stringify(model,null,2));},[model]);
  const update=(i:number,key:'lower'|'upper'|'name',s:string)=>{
    if(key==='name'){const vars=model.lower.map((_,j)=>j===i?s:sampleName(model,j));onChange({...model,variables:vars});}
    else{const v=Number(s);if(Number.isInteger(v)){const next=[...model[key]];next[i]=v;onChange({...model,[key]:next});}}
  };
  return <>
    <label className="field inline-field">{t("Model name")} <input value={model.name} onChange={e=>onChange({...model,name:e.currentTarget.value})}/></label>
    <div className="data-grid"><table><thead><tr><th>{t("Variable")}</th><th>{t("Ordered domain")}</th><th>{t("Lower rank")}</th><th>{t("Upper rank")}</th></tr></thead><tbody>
    {model.lower.map((l,i)=><tr key={i}><td><input aria-label={'Variable '+(i+1)} value={sampleName(model,i)} onChange={e=>update(i,'name',e.currentTarget.value)}/></td>
      <td className="mono">{model.labels.slice(model.offsets[i],model.offsets[i+1]).join(', ')}</td>
      <td><input className="small-input" aria-label={'Lower rank '+(i+1)} type="number" value={l} onChange={e=>update(i,'lower',e.currentTarget.value)}/></td>
      <td><input className="small-input" aria-label={'Upper rank '+(i+1)} type="number" value={model.upper[i]} onChange={e=>update(i,'upper',e.currentTarget.value)}/></td></tr>)}</tbody></table></div>
    <details className="json-edit"><summary><Braces size={14}/> {t("Model JSON")}</summary><p className="muted">{t("Edit variable counts, labels, query boxes and model metadata.")}</p>
      <textarea aria-label={t("Model JSON")} spellCheck={false} value={text} onChange={e=>setText(e.target.value)}/>
      {error&&<div className="error-text">{error}</div>}
      <button className="button" onClick={()=>{try{onChange(checkDraft(JSON.parse(text)));setError('');}catch(e){setError((e as Error).message);}}}>{t("Apply JSON")}</button>
    </details></>;
}
function Constraints({model,onChange,edge}:{model:Model;onChange:(m:Model)=>void;edge?:number}){
  const {t}=useTranslation();
  const set=(i:number,j:number,num:number)=>{if(Number.isSafeInteger(num)){const rows=model.edges.map(x=>[...x]);rows[i][j]=num;onChange({...model,edges:rows});}};
  const variable=(i:number,j:number)=><select aria-label={'Relationship '+(i+1)+' endpoint '+(j+1)} value={model.edges[i][j]} onChange={e=>set(i,j,Number(e.target.value))}>
    {model.lower.map((_,k)=><option value={k} key={k}>{sampleName(model,k)}</option>)}</select>;
  return <>
    <div className="strip"><strong>{t("Pairwise constraints")}</strong><IconButton icon={<Plus/>} label={t("Add relationship")} disabled={model.lower.length<2}
      onClick={()=>{for(let i=0;i<model.lower.length;i++)for(let j=i+1;j<model.lower.length;j++)if(!model.edges.some(x=>x[0]===i&&x[1]===j)){onChange({...model,edges:[...model.edges,[i,j,0,0]]});return;}}}/></div>
    <div className="data-grid"><table><thead><tr><th>{t("From")}</th><th>{t("To")}</th><th>{t("Maximum difference")}</th><th>{t("Weight")}</th><th/></tr></thead><tbody>
    {model.edges.map((e,i)=><tr key={i} className={edge===i?'selected':''}><td>{variable(i,0)}</td><td>{variable(i,1)}</td>
      {[2,3].map(j=><td key={j}><input aria-label={(j===2?'Maximum difference ':'Weight ')+(i+1)} type="number" min="0" value={e[j]} onChange={x=>set(i,j,x.currentTarget.valueAsNumber)}/></td>)}
      <td><button className="bare" aria-label={'Remove relationship '+(i+1)} onClick={()=>onChange({...model,edges:model.edges.filter((_,k)=>k!==i)})}><Trash2 size={14}/></button></td></tr>)}</tbody></table></div>
    <div className="strip boxes"><strong>{t("Nested query boxes")}</strong><IconButton icon={<Plus/>} label={t("Add query box")} disabled={(model.restrictedLower?.length??0)>=64*model.lower.length}
      onClick={()=>onChange({...model,restrictedLower:[...(model.restrictedLower??[]),...model.lower],restrictedUpper:[...(model.restrictedUpper??[]),...model.upper]})}/></div>
    {Array.from({length:(model.restrictedLower?.length??0)/model.lower.length},(_,q)=><div className="query-box" key={q}>
      <b>{t("Query")} {q+1}</b>
      {model.lower.map((_,i)=><label key={i}>{sampleName(model,i)}<span className="inline">{(['restrictedLower','restrictedUpper'] as const).map(k=><input key={k} type="number" className="small-input" aria-label={k+' '+sampleName(model,i)+' in box '+(q+1)}
        value={model[k]?.[q*model.lower.length+i]} onChange={e=>{const next=[...(model[k]??[])];if(Number.isSafeInteger(e.currentTarget.valueAsNumber)){next[q*model.lower.length+i]=e.currentTarget.valueAsNumber;onChange({...model,[k]:next});}}}/>)}</span></label>)}
      <button className="bare" aria-label={'Remove query box '+(q+1)} onClick={()=>{const cut=(a?:number[])=>a?.filter((_,k)=>Math.floor(k/model.lower.length)!==q);onChange({...model,restrictedLower:cut(model.restrictedLower),restrictedUpper:cut(model.restrictedUpper)});}}><Trash2 size={14}/></button>
    </div>)}
  </>;
}
export function Physical({local,calculate,model,pane,setPane,onChange,items,query,setQuery,verified,dark,onSolve,canSolve,onInspect}:{local?:number[];calculate:()=>void;model:Model;pane:ModelPane;setPane:(m:ModelPane)=>void;onChange:(m:Model)=>void;items:Solve[];query:number;setQuery:(n:number)=>void;verified:boolean|null;dark:boolean;onSolve:()=>void;canSolve:boolean;onInspect:(x:Record<string,unknown>)=>void}){
  const {t}=useTranslation();
  const [edge,setEdge]=useState<number>(), [variable,setVariable]=useState(0);
  const entry=items.find(x=>x.query_index===query);
  const n=model.lower.length, ink=dark?'#f2f2f2':'#000', dataColor=dark?'#9baec4':'#566e8a';
  const fontFamily='"Times New Roman", "Noto Serif CJK SC", "Noto Serif CJK JP", serif';
  const textStyle={color:ink,fontFamily,fontSize:15};
  const chartBackground=dark?'#000':'#fff';
  const topology={textStyle,tooltip:{renderMode:'richText',textStyle},series:[{type:'graph',layout:'none',roam:true,draggable:true,symbolSize:32,label:{show:true,color:ink,fontFamily,fontSize:15},data:model.lower.map((_,i)=>({id:String(i),name:sampleName(model,i),x:Math.cos(2*Math.PI*i/n)*145+200,y:Math.sin(2*Math.PI*i/n)*95+140,itemStyle:{color:dark?'#303030':'#e3e8ef',borderColor:dataColor,borderWidth:1}})),
    links:model.edges.map(([a,b,d,w])=>({source:String(a),target:String(b),value:'Max Δ '+d+' · weight '+w})),lineStyle:{color:dataColor,width:1.5}}]};
  const v=Math.min(variable,n-1), start=model.offsets[v], end=model.offsets[v+1], xs=model.labels.slice(start,end), ys=model.costs.slice(start,end);
  const select=entry?.ranks?Number(entry.ranks[v]):-1;
  const polar=model.visual==='beam';
  const series=polar?{polar:{radius:'62%'},angleAxis:{type:'category',data:xs.map(String),axisLabel:{color:ink}},radiusAxis:{axisLabel:{color:ink}},
    series:[{type:'bar',coordinateSystem:'polar',data:ys.map((value,i)=>({value,itemStyle:{color:i===select?(dark?'#dabd83':'#91642b'):dataColor}}))}]}:
    {grid:{left:55,right:30,bottom:55,top:38},xAxis:{type:'category',data:xs.map(String),axisLabel:{color:ink}},yAxis:{type:'value',name:t('Local cost'),axisLabel:{color:ink}},dataZoom:[{type:'inside'},{type:'slider',height:13}],series:[{type:model.visual==='uwb'?'scatter':'line',data:ys,itemStyle:{color:dataColor}}]};
  return <>
    <nav className="subtabs" aria-label={t("Physical model tabs")}>{tabs.map(tab=><button key={tab} className={pane===tab?'selected':''} onClick={()=>setPane(tab)}>{t(tab)}</button>)}</nav>
    <div className="pane-scroll physical-content">
      {pane==='Costs'&&<><div className="section-heading"><div><h2>{t("Physical cost matrix")}</h2><p>{t('{n} variables · {m} candidate labels',{n,m:model.labels.length})}{model.unit?' · '+model.unit:''}</p></div><div className="matrix-summary">
        {model.sample&&<span className="tag">{t("Sample Workspace")}</span>}
        {entry&&<dl><dt>{t("Objective")}</dt><dd>{entry.objective??t("Infeasible")}</dd></dl>}
      </div></div>
      <CostMatrix local={local} calculate={calculate} model={model} onChange={onChange} selected={entry}/>
      </>}
      {pane==='Model'&&<><div className="section-heading"><div><h2>{t("Physical model")}</h2><p>{t("Finite ordered domains and inclusive rank bounds")}</p></div></div><ShapeEditor model={model} onChange={onChange}/></>}
      {pane==='Constraints'&&<Constraints model={model} onChange={onChange} edge={edge}/>}
      {pane==='Topology'&&<><div className="section-heading"><div><h2>{t("Constraint topology")}</h2><p>{t("Drag nodes to arrange the graph. Select a node or relationship to inspect it.")}</p></div></div>
        <Chart option={{...topology,backgroundColor:chartBackground}} exportName={model.name+'-topology'} onSelect={p=>{if(p.dataType==='edge'){const e=model.edges[p.dataIndex];if(e){setEdge(p.dataIndex);onInspect({type:'Relationship',from:sampleName(model,e[0]),to:sampleName(model,e[1]),maximum_difference:e[2],weight:e[3]});}}else if(p.dataType==='node'){onInspect({type:'Variable',name:sampleName(model,p.dataIndex),lower:model.lower[p.dataIndex],upper:model.upper[p.dataIndex]});}}}/>
        <button className="button" onClick={()=>setPane('Constraints')}>{t("Edit constraints")}</button></>}
      {pane==='Execution'&&<><div className="section-heading"><div><h2>{t("Physical execution")}</h2><p>{t("PhyDB exact solver")}</p></div><IconButton icon={<Play/>} label={t("Solve model")} primary onClick={onSolve} disabled={!canSolve}/></div>
        <div className="strip"><label>{t("Query")} <select value={query} onChange={e=>setQuery(Number(e.target.value))}><option value={0}>{t("Global")}</option>
        {Array.from({length:(model.restrictedLower?.length??0)/n},(_,i)=><option value={i+1} key={i}>{t("Restricted")} {i+1}</option>)}</select></label>
        <label>{t("Variable")} <select value={v} onChange={e=>setVariable(Number(e.target.value))}>{model.lower.map((_,i)=><option key={i} value={i}>{sampleName(model,i)}</option>)}</select></label>
        {entry&&<strong>{t("Objective")} {entry.objective??t("Infeasible")}</strong>}</div>
        <Chart option={{...series,backgroundColor:chartBackground,textStyle,animation:false,tooltip:{renderMode:'richText',textStyle}}} exportName={model.name+'-cost'} dataset={[[t('Label'),t('Cost'),t('Selected by witness')],...xs.map((x,i)=>[x,ys[i],i===select])]}/>
        <Witness model={model} items={items} query={query}/></>}
      {pane==='Certificate'&&<><div className="section-heading"><div><h2>{t("Mathematical certificate")}</h2><p>{t("Packet returned by the connected PhyDB solver")}</p></div>{verified!==null&&<span className={'tag '+(verified?'good':'')}>{verified?t("Accepted"):t("Rejected")}</span>}</div>
        {entry?<><p className="mono">{t("Kind")} {display(entry.packet[0])} · {entry.packet.length} {t("int64 words")}</p><pre className="hex">{entry.packet.slice(0,8192).join(' ')}</pre>
        <IconButton icon={<Download/>} label={t("Export certificate")} onClick={()=>void api('saveFile',{name:'certificate.json',content:JSON.stringify({model,query,certificate:entry},null,2)})}/></>:<Empty><CheckCircle2 size={13}/> {t("Solve the model to inspect and verify its certificate.")}</Empty>}
      </>}
    </div></>;
}
