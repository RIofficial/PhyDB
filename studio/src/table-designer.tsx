import {useState} from 'react';
import {Code2,Plus,Table2,Trash2} from 'lucide-react';
import {api} from './types';
import {useTranslation} from './i18n';
import type {Task} from './evidence';

export type DesignRequest={action:'schema'|'table'|'column'|'index'|'rename';profileId:string;schema:string;name?:string;oid?:string;newName?:string;availableColumns?:string[]};
type Field={id:number;name:string;type:string;required:boolean;primary:boolean};
const types=['smallint','integer','bigint','numeric','real','double precision','text','varchar(255)','boolean','date','timestamp with time zone','uuid','jsonb','bytea'];
const empty=(id:number):Field=>({id,name:'',type:'text',required:false,primary:false});

export function TableDesigner({request,busy,run,close,done,openSql}:{request:DesignRequest;busy:boolean;run:Task;close:()=>void;done:(request:DesignRequest)=>Promise<void>;openSql:(sql:string)=>void}){
  const {t}=useTranslation();
  const [schema,setSchema]=useState(request.schema),[name,setName]=useState(request.name??'');
  const [columns,setColumns]=useState<Field[]>([empty(0)]),[nextId,setNextId]=useState(1);
  const [sql,setSql]=useState(''),[error,setError]=useState('');
  const [newName,setNewName]=useState(''),[indexColumns,setIndexColumns]=useState<string[]>([]),[unique,setUnique]=useState(false);
  const title=t({schema:'New schema',column:'Add column',table:'New table',index:'New index',rename:'Rename table'}[request.action]);
  const fields=request.action==='table'||request.action==='column';
  const payload=()=>({...request,schema:schema.trim(),name:name.trim(),newName:newName.trim(),indexColumns,unique,columns:columns.map(c=>({...c,name:c.name.trim()}))});
  function update(id:number,changes:Partial<Field>){
    setSql('');
    setColumns(old=>old.map(field=>field.id===id?{...field,...changes}:field));
  }
  function preview(open:boolean){
    run('Preview DDL',async()=>{
      setError('');
      try{
        const command=await api<string>('designSql',payload());
        if(open){close();openSql(command);}else setSql(command);
      }catch(e){setError(t((e as Error).message));}
    });
  }
  function apply(){
    run('Apply table design',async()=>{
      setError('');
      try{
        const args=payload();
        await api('designApply',args);
        close();
        await done(args);
      }catch(e){
        const problem=e as Error&{code?:string;detail?:string};
        setError([problem.code?'['+problem.code+'] '+problem.message:t(problem.message),problem.detail].filter(Boolean).join(' · '));
      }
    });
  }
  return <div className="overlay" onKeyDown={event=>{if(event.key==='Escape'&&!busy)close();}}>
    <section role="dialog" aria-modal="true" aria-label={title} className="dialog table-dialog">
      <header><Table2 size={17}/><h2>{title}</h2></header>
      <form onSubmit={event=>{event.preventDefault();apply();}}>
        <div className="designer-body">
          <label>{t('Schema')} <input aria-label={t('Schema')} required value={schema} readOnly={request.action!=='schema'} onChange={event=>{setSchema(event.target.value);setSql('');}}/></label>
          {request.action!=='schema'&&<label>{t('Table name')} <input aria-label={t('Table name')} required value={name} readOnly={request.action!=='table'} onChange={event=>{setName(event.target.value);setSql('');}}/></label>}
          {(request.action==='index'||request.action==='rename')&&<label>{t(request.action==='index'?'Index name':'New table name')}
            <input required value={newName} onChange={event=>{setNewName(event.target.value);setSql('');}}/></label>}
          {request.action==='index'&&<>
            <fieldset className="index-fields"><legend>{t('Index columns (select in key order)')}</legend>
              {(request.availableColumns??[]).map(column=><label key={column}><input type="checkbox" checked={indexColumns.includes(column)}
                onChange={event=>{setSql('');setIndexColumns(old=>event.target.checked?[...old,column]:old.filter(key=>key!==column));}}/>
                {column}{indexColumns.includes(column)?' ('+(indexColumns.indexOf(column)+1)+')':''}</label>)}
            </fieldset>
            <label className="index-unique"><input type="checkbox" checked={unique} onChange={event=>{setSql('');setUnique(event.target.checked);}}/> {t('Unique index')}</label>
          </>}
          {fields&&<div className="designer-fields">
            {columns.map((column,i)=><div className="designer-field" key={column.id}>
              <input aria-label={t('Column {n} name',{n:i+1})} placeholder={t('Column name')} required value={column.name} onChange={event=>update(column.id,{name:event.target.value})}/>
              <select aria-label={t('Column {n} type',{n:i+1})} value={column.type} onChange={event=>update(column.id,{type:event.target.value})}>{types.map(type=><option key={type}>{type}</option>)}</select>
              <label><input type="checkbox" checked={column.required} onChange={event=>update(column.id,{required:event.target.checked})}/> {t('Required')}</label>
              {request.action==='table'&&<><label><input type="checkbox" checked={column.primary} onChange={event=>update(column.id,{primary:event.target.checked})}/> {t('Primary key')}</label>
                <button type="button" className="bare" disabled={columns.length===1} aria-label={t('Remove column')} onClick={()=>{setColumns(current=>current.filter(c=>c.id!==column.id));setSql('');}}><Trash2 size={15}/></button></>}
            </div>)}
            {request.action==='table'&&<button type="button" className="button" disabled={columns.length>=100} onClick={()=>{setColumns([...columns,empty(nextId)]);setNextId(nextId+1);setSql('');}}><Plus size={15}/>{t('Add column')}</button>}
          </div>}
          {sql&&<pre className="table-definition">{sql}</pre>}
        </div>
        {error&&<div className="table-error" role="alert">{error}</div>}
        <footer><button type="button" className="button" disabled={busy} onClick={()=>preview(false)}><Code2 size={15}/>{t('Preview SQL')}</button>
          <button type="button" className="button" disabled={busy} onClick={()=>preview(true)}>{t('Open in SQL editor')}</button>
          <button type="button" className="button" disabled={busy} onClick={close}>{t('Cancel')}</button>
          <button className="button primary" disabled={busy}>{t('Apply')}</button></footer>
      </form>
    </section>
  </div>;
}
