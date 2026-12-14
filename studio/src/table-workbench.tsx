import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,ArrowRight,Download,FileInput,Pencil,Plus,RefreshCw,Table2,Trash2,X} from 'lucide-react';
import {api,type TablePane,type TableTab,type ResultSet} from './types';
import {useTranslation} from './i18n';
import {Empty,Grid,IconButton,objectGrid} from './ui';
import type {Task} from './evidence';

type Column={name:string;type:string;required:boolean;identity:string;generated:string;default:string|null;comment:string|null;key:number;readable:boolean;updatable:boolean;insertable:boolean};
export type Detail={oid:string;columns:Column[];indexes:{name:string;definition:string;primary:boolean;unique:boolean}[];constraints:{name:string;kind:string;definition:string}[];definition:string|null;writable:boolean;deletable:boolean;primaryKey:string[]};
type Token={oid:string;key:string[];xmin:string;tableoid:string};
type DataRow={values:(string|null)[];token:Token|null};
type Page={columns:string[];rows:DataRow[];more:boolean};
type Filter={column:string;operator:'equals'|'contains'|'null';value:string};
type Sort={column:string;direction:'asc'|'desc'};
type Options={limit:number;filter?:Filter;sort?:Sort};
type CellMode='default'|'value'|'null';
type RowEdit={mode:'insert'|'update';token:Token|null;fields:{column:Column;mode:CellMode;value:string;before:string|null|undefined}[]};
type ImportPreview={name:string;source:string;columns:string[];rows:(string|null)[][];count:number};
const emptyFilter:Filter={column:'',operator:'equals',value:''};
const panes:TablePane[]=['Data','Columns','Indexes','Constraints','Definition'];

function grid(columns:string[],rows:unknown[][]):ResultSet{
  return {columns:columns.map(name=>({name,oid:0})),rows,command:'SELECT',rowCount:rows.length};
}
function issue(error:unknown){
  const e=error as Error&{code?:string;detail?:string};
  return [e.code?'['+e.code+'] '+e.message:e.message,e.detail].filter(Boolean).join(' · ');
}

export function TableWorkbench({tab,available,busy,run,onPane,onColumn,onIndex,onRename,onConnect}:{tab:TableTab;available:boolean;busy:boolean;run:Task;onPane:(pane:TablePane)=>void;onColumn:(oid:string)=>void;onIndex:(oid:string,columns:string[])=>void;onRename:(oid:string)=>void;onConnect:()=>void}){
  const {t}=useTranslation();
  const [detail,setDetail]=useState<Detail>(),[data,setData]=useState<Page>(),[error,setError]=useState(''),[message,setMessage]=useState<{key:string;n?:number}>();
  const [options,configure]=useState<Options>({limit:100}),[filter,setFilter]=useState(emptyFilter),[sort,setSort]=useState<Sort>({column:'',direction:'asc'});
  const [offset,setOffset]=useState(0),[selected,select]=useState<number>(),[edit,setEdit]=useState<RowEdit>(),[deleting,setDeleting]=useState<DataRow>(),[imported,setImported]=useState<ImportPreview>();
  const [height,setHeight]=useState(400);
  const loaded=useRef(false), body=useRef<HTMLDivElement>(null);
  const ref=tab.ref;
  const selectedRow=selected===undefined?undefined:data?.rows[selected];
  const act=(label:string,action:()=>Promise<void>)=>run(label,async()=>{
    setError('');setMessage(undefined);
    try{await action();}catch(error){setError(t(issue(error)));}
  });
  async function read(nextOffset=offset,next=options){
    const result=await api<Page>('tablePage',{...ref,...next,offset:nextOffset});
    setData(result);setOffset(nextOffset);configure(next);select(undefined);
  }
  const refresh=()=>act('Refresh table',async()=>{
    const next=await api<Detail>('tableMetadata',ref);
    setDetail(next);
    if(next.columns.some(column=>column.readable))await read();
  });
  useEffect(()=>{
    if(available&&!busy&&!loaded.current){loaded.current=true;refresh();}
  },[available,busy]);
  useEffect(()=>{
    if(!body.current)return;
    const resize=new ResizeObserver(([entry])=>setHeight(Math.max(130,Math.round(entry.contentRect.height))));
    resize.observe(body.current);
    return ()=>resize.disconnect();
  },[available]);

  const fields=(mode:'insert'|'update')=>detail?.columns.filter(c=>
    !c.generated&&c.identity!=='a'&&(mode==='insert'?c.insertable:c.updatable&&c.readable))??[];
  function editRow(mode:'insert'|'update',index=selected,duplicate=false){
    const row=index===undefined?undefined:data?.rows[index];
    if(!detail?.writable||(mode==='update'&&!row?.token))return;
    setEdit({mode,token:mode==='insert'?null:row?.token??null,fields:fields(mode).map(column=>{
      const before=mode==='update'||(duplicate&&!column.key&&!column.identity&&column.readable)?row?.values[data?.columns.indexOf(column.name)??-1]:undefined;
      return {column,before,mode:before===undefined?'default':before===null?'null':'value',value:before??''};
    })});
  }
  function applyCell(i:number,j:number,direction?:Sort['direction']){
    if(!data||j<0)return;
    const column=data.columns[j],value=data.rows[i]?.values[j];
    const next={...options};
    if(direction)next.sort={column,direction};
    else next.filter={column,value:value??'',operator:value===null?'null':'equals'};
    act('Read table rows',async()=>{
      await read(0,next);
      setSort(next.sort??{column:'',direction:'asc'});setFilter(next.filter??emptyFilter);
    });
  }
  function saveRow(){
    if(!edit||!detail)return;
    const current=edit, values=current.fields.flatMap(field=>{
      if(field.mode==='default')return [];
      const value=field.mode==='null'?null:field.value;
      return current.mode==='update'&&value===field.before?[]:[{name:field.column.name,value}];
    });
    if(current.mode==='update'&&!values.length){setEdit(undefined);return;}
    act('Save table row',async()=>{
      await api('tableRow',{...ref,oid:detail.oid,mode:current.mode,fields:values,token:current.token});
      setEdit(undefined);
      setMessage({key:'Row saved'});
      await read();
    });
  }
  function deleteRow(){
    if(!deleting?.token||!detail)return;
    const token=deleting.token;
    act('Delete table row',async()=>{
      await api('tableRow',{...ref,oid:detail.oid,mode:'delete',token});
      setDeleting(undefined);
      setMessage({key:'Row deleted'});
      await read(data?.rows.length===1?Math.max(0,offset-options.limit):offset);
    });
  }
  function importFile(){
    if(!detail)return;
    act('Preview CSV',async()=>{
      const file=await api<{name:string;text:string}|null>('openFile','csv');
      if(!file)return;
      const preview=await api<Omit<ImportPreview,'source'|'name'>>('tableImportPreview',{...ref,oid:detail.oid,source:file.text});
      setImported({...preview,name:file.name,source:file.text});
    });
  }
  function importRows(){
    if(!detail||!imported)return;
    act('Import CSV',async()=>{
      const result=await api<{count:number}>('tableImport',{...ref,oid:detail.oid,source:imported.source});
      setImported(undefined);
      setMessage({key:'Imported {n} rows',n:result.count});
      await read(0);
    });
  }
  function exportRows(){
    act('Export filtered CSV',async()=>{
      const content=await api<string>('tableExport',{...ref,...options});
      await api('saveFile',{name:ref.name+'.csv',content});
    });
  }
  if(!available)return <div className="table-empty"><Empty>{t('Connect to the PhyDB profile that owns this tab.')}</Empty><button className="button" onClick={onConnect}>{t('Connect PhyDB')}</button></div>;
  const columns=detail?.columns.filter(column=>column.readable)??[];
  const columnList=columns.map(column=><option key={column.name} value={column.name}>{column.name}</option>);
  const tableData=data&&grid(data.columns,data.rows.map(row=>row.values));
  const canInsert=!!detail?.writable&&fields('insert').length>0;
  const canUpdate=!!selectedRow?.token&&fields('update').length>0;
  return <section className="table-workbench">
    <header className="table-heading"><div><Table2 size={20}/><h2>{ref.name}</h2><span title={ref.schema}>{ref.schema}</span></div>
      <IconButton icon={<RefreshCw/>} label={t('Refresh table')} onClick={refresh} disabled={busy}/></header>
    <nav className="subtabs" aria-label={t('Table sections')}>{panes.filter(p=>p!=='Definition'||detail?.definition).map(p=><button key={p} className={tab.pane===p?'selected':''} onClick={()=>onPane(p)}>{t(p)}</button>)}</nav>
    {tab.pane==='Data'&&<>
      <div className="table-command">
        <IconButton icon={<Plus/>} label={t('Insert row')} onClick={()=>editRow('insert')} disabled={busy||!canInsert}/>
        <IconButton icon={<Pencil/>} label={t('Edit row')} onClick={()=>editRow('update')} disabled={busy||!canUpdate}/>
        <IconButton icon={<Trash2/>} label={t('Delete row')} onClick={()=>setDeleting(selectedRow)} disabled={busy||!detail?.deletable||!selectedRow?.token}/>
        <span className="table-command-gap"/>
        <IconButton icon={<FileInput/>} label={t('Import CSV')} onClick={importFile} disabled={busy||!canInsert}/>
        <IconButton icon={<Download/>} label={t('Export filtered CSV')} onClick={exportRows} disabled={busy||!columns.length}/>
      </div>
      <form className="table-filter" onSubmit={event=>{
        event.preventDefault();act('Read table rows',()=>read(0,{limit:options.limit,filter:filter.column?filter:undefined,sort:sort.column?sort:undefined}));
      }}>
        <label>{t('Filter')} <select aria-label={t('Filter column')} value={filter.column} onChange={event=>setFilter({...filter,column:event.target.value})}><option value="">{t('All rows')}</option>{columnList}</select></label>
        {filter.column&&<><select aria-label={t('Filter operator')} value={filter.operator} onChange={event=>setFilter({...filter,operator:event.target.value as Filter['operator']})}>
          <option value="equals">{t('Equals')}</option><option value="contains">{t('Contains')}</option><option value="null">{t('Is NULL')}</option>
        </select>{filter.operator!=='null'&&<input aria-label={t('Filter value')} value={filter.value} onChange={event=>setFilter({...filter,value:event.target.value})}/>}</>}
        <label>{t('Sort')} <select aria-label={t('Sort column')} value={sort.column} onChange={event=>setSort({...sort,column:event.target.value})}><option value="">{t('Default order')}</option>{columnList}</select></label>
        {sort.column&&<select aria-label={t('Sort direction')} value={sort.direction} onChange={event=>setSort({...sort,direction:event.target.value as Sort['direction']})}><option value="asc">{t('Ascending')}</option><option value="desc">{t('Descending')}</option></select>}
        <button className="button" disabled={busy||!columns.length}>{t('Apply')}</button>
        <button type="button" className="bare" aria-label={t('Clear filter')} disabled={busy||!columns.length} onClick={()=>{setFilter(emptyFilter);setSort({column:'',direction:'asc'});act('Read table rows',()=>read(0,{limit:options.limit}));}}><X size={15}/></button>
      </form>
    </>}
    {error&&!edit&&!deleting&&!imported&&<div className="table-error" role="alert">{error}</div>}
    <div ref={body} className="table-body">
      {tab.pane==='Data'&&(tableData?<Grid set={tableData} height={height} selected={selected} onRow={(_,i)=>select(i)} onActivate={i=>editRow('update',i)}
        rowActions={(i,j)=>[
          {label:'Filter by this value',separator:true,disabled:busy||j<0,run:()=>applyCell(i,j)},
          {label:'Ascending',disabled:busy||j<0,run:()=>applyCell(i,j,'asc')},
          {label:'Descending',disabled:busy||j<0,run:()=>applyCell(i,j,'desc')},
          {label:'Clear filter',disabled:busy||!(options.sort||options.filter),run:()=>act('Read table rows',async()=>{await read(0,{limit:options.limit});setFilter(emptyFilter);setSort({column:'',direction:'asc'});})},
          {label:'Duplicate row',icon:<Plus/>,disabled:busy||!detail?.writable||!fields('insert').length,run:()=>editRow('insert',i,true)},
          {label:'Edit row',icon:<Pencil size={15}/>,separator:true,disabled:busy||!data?.rows[i]?.token||!fields('update').length,run:()=>editRow('update',i)},
          {label:'Delete row',icon:<Trash2 size={15}/>,disabled:busy||!detail?.deletable||!data?.rows[i]?.token,run:()=>setDeleting(data?.rows[i])},
          {label:'Export filtered CSV',icon:<Download size={15}/>,separator:true,disabled:busy,run:exportRows}
        ]}/>:<Empty>{t('Table rows are not loaded.')}</Empty>)}
      {tab.pane==='Columns'&&detail&&<>
        <div className="table-command"><button className="button" disabled={busy||!detail.writable} onClick={()=>onColumn(detail.oid)}>{t('Add column')}</button><button className="button" disabled={busy||!detail.writable} onClick={()=>onRename(detail.oid)}>{t('Rename table')}</button></div>
        <Grid height={Math.max(130,height-42)} set={objectGrid(detail.columns.map(c=>({[t('Column')]:c.name,[t('Type')]:c.type,[t('Required')]:c.required,[t('Primary key')]:c.key||null,[t('Default value')]:c.default,[t('Comment')]:c.comment})))}/>
      </>}
      {tab.pane==='Indexes'&&detail&&<>
        <div className="table-command"><button className="button" disabled={busy||!detail.writable}
          onClick={()=>onIndex(detail.oid,detail.columns.map(column=>column.name))}>{t('New index')}</button></div>
        {detail.indexes.length?<Grid height={height} set={objectGrid(detail.indexes.map(i=>({[t('Name')]:i.name,[t('Unique')]:i.unique,[t('Definition')]:i.definition})))}/>:<Empty>{t('No indexes.')}</Empty>}</>}
      {tab.pane==='Constraints'&&detail&&(detail.constraints.length?<Grid height={height} set={objectGrid(detail.constraints.map(c=>({[t('Name')]:c.name,[t('Definition')]:c.definition})))}/>:<Empty>{t('No constraints.')}</Empty>)}
      {tab.pane==='Definition'&&detail?.definition&&<pre className="table-definition">{detail.definition}</pre>}
    </div>
    {tab.pane==='Data'&&<footer className="table-footer">
      <IconButton icon={<ArrowLeft/>} label={t('Previous')} disabled={busy||offset===0} onClick={()=>act('Read table rows',()=>read(Math.max(0,offset-options.limit)))}/>
      <span>{data?.rows.length?t('{start}–{end}',{start:offset+1,end:offset+data.rows.length}):t('No rows')}</span>
      <IconButton icon={<ArrowRight/>} label={t('Next page')} disabled={busy||!data?.more} onClick={()=>act('Read table rows',()=>read(offset+options.limit))}/>
      <select aria-label={t('Rows per page')} value={options.limit} disabled={busy||!columns.length} onChange={event=>{const limit=Number(event.target.value);act('Read table rows',()=>read(0,{...options,limit}));}}>{[100,250,500].map(n=><option key={n} value={n}>{n}</option>)}</select>
      {message&&<span role="status">{t(message.key,message.n===undefined?undefined:{n:message.n})}</span>}
      {detail?.writable&&!detail.primaryKey.length&&<span>{t('Add a primary key to edit or delete existing rows.')}</span>}
    </footer>}
    {edit&&<div className="overlay" onKeyDown={event=>{if(event.key==='Escape'&&!busy)setEdit(undefined);}}><section role="dialog" aria-modal="true" aria-label={t(edit.mode==='insert'?'Insert row':'Edit row')} className="dialog table-dialog">
      <header><Pencil size={17}/><h2>{t(edit.mode==='insert'?'Insert row':'Edit row')}</h2></header>
      <form onSubmit={event=>{event.preventDefault();saveRow();}}>
        <div className="row-fields">{edit.fields.map((field,i)=><div key={field.column.name} className="row-field">
          <label htmlFor={'field-'+i}><strong>{field.column.name}</strong><small>{field.column.type}</small></label>
          <select aria-label={t('Value mode for {name}',{name:field.column.name})} value={field.mode} onChange={event=>{const mode=event.target.value as CellMode;setEdit({...edit,fields:edit.fields.map((f,j)=>j===i?{...f,mode}:f)});}}>
            {edit.mode==='insert'&&<option value="default">{t('Default')}</option>}<option value="value">{t('Value')}</option><option value="null">NULL</option>
          </select>
          <input id={'field-'+i} aria-label={field.column.name} value={field.value} disabled={field.mode!=='value'} onChange={event=>{const value=event.target.value;setEdit({...edit,fields:edit.fields.map((f,j)=>j===i?{...f,value}:f)});}}/>
        </div>)}</div>
        {error&&<div className="table-error" role="alert">{error}</div>}
        <footer><button type="button" className="button" onClick={()=>setEdit(undefined)} disabled={busy}>{t('Cancel')}</button><button className="button primary" disabled={busy}>{t('Save row')}</button></footer>
      </form>
    </section></div>}
    {deleting&&<div className="overlay" onKeyDown={event=>{if(event.key==='Escape'&&!busy)setDeleting(undefined);}}><section role="dialog" aria-modal="true" aria-label={t('Delete this row?')} className="dialog confirmation">
      <header><Trash2 size={17}/><h2>{t('Delete this row?')}</h2></header><p>{ref.schema}.{ref.name} · {deleting.token?.key.join(', ')}</p>
      {error&&<div className="table-error" role="alert">{error}</div>}
      <footer><button className="button" autoFocus onClick={()=>setDeleting(undefined)} disabled={busy}>{t('Cancel')}</button><button className="button primary" onClick={deleteRow} disabled={busy}>{t('Delete row')}</button></footer>
    </section></div>}
    {imported&&<div className="overlay" onKeyDown={event=>{if(event.key==='Escape'&&!busy)setImported(undefined);}}><section role="dialog" aria-modal="true" aria-label={t('Import CSV')} className="dialog table-dialog">
      <header><FileInput size={17}/><h2>{t('Import CSV')}</h2></header><div className="import-preview">
        <p>{imported.name} · {t('{n} row(s)',{n:imported.count})}</p><Grid height={250} set={grid(imported.columns,imported.rows)}/>
      </div>
      {error&&<div className="table-error" role="alert">{error}</div>}
      <footer><button className="button" onClick={()=>setImported(undefined)} disabled={busy}>{t('Cancel')}</button><button className="button primary" onClick={importRows} disabled={busy}>{t('Import rows')}</button></footer>
    </section></div>}
  </section>;
}
