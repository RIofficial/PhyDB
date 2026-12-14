import {useTranslation} from './i18n';
import {useActionMenu,type MenuAction} from './action-menu';
import {useEffect,useRef,useState,type ReactNode,type PointerEvent,type MouseEvent,type KeyboardEvent} from 'react';
import {EditorState,Compartment} from '@codemirror/state';
import {EditorView,keymap} from '@codemirror/view';
import {openSearchPanel,gotoLine} from '@codemirror/search';
import {undo,redo,selectAll} from '@codemirror/commands';
import {basicSetup} from 'codemirror';
import {HighlightStyle,syntaxHighlighting} from '@codemirror/language';
import {tags} from '@lezer/highlight';
import {sql,PostgreSQL} from '@codemirror/lang-sql';
import {Download,ChevronRight,ChevronDown,FileText,Clipboard,Copy,Save,Play,Scissors,AlignLeft} from 'lucide-react';
import {api,csv,display,type ResultSet} from './types';

export function IconButton({icon,label,onClick,disabled,primary,active}:{icon:ReactNode;label:string;onClick?:()=>void;disabled?:boolean;primary?:boolean;active?:boolean}){
  return <button className={'button'+(primary?' primary':'')+(active?' active':'')} onClick={onClick} disabled={disabled} title={label} aria-label={label}>{icon}<span>{label}</span></button>;
}
export function Empty({children}:{children:ReactNode}){return <div className="empty"><FileText size={18}/><span>{children}</span></div>;}
export function Grid({set,onRow,onActivate,selected,height=320,resultName,rowActions}:{set:ResultSet;onRow?:(row:unknown[],i:number)=>void;onActivate?:(i:number)=>void;selected?:number;height?:number;resultName?:string;rowActions?:(index:number,column:number)=>MenuAction[]}){
  const {t}=useTranslation();
  const {context,show}=useActionMenu();
  const [top,setTop]=useState(0),[problem,setProblem]=useState('');
  function actions(row:unknown[],index:number,column:number){
    const report=(work:Promise<unknown>)=>{setProblem('');void work.catch(e=>setProblem(e.message));};
    const entries:MenuAction[]=[
      {label:'Copy cell',icon:<Copy size={15}/>,disabled:column<0,run:()=>report(api('clipboardWrite',display(row[column])))},
      {label:'Copy row',icon:<Clipboard size={15}/>,run:()=>report(api('clipboardWrite',row.map(display).join('\t')))}
    ];
    if(column>=0)entries.push(
      {label:'Copy column name',icon:<Copy/>,run:()=>report(api('clipboardWrite',set.columns[column].name))},
      {label:'Copy loaded column',icon:<Clipboard/>,run:()=>report(api('clipboardWrite',set.rows.map(r=>display(r[column])).join('\n')))}
    );
    entries.push(
      {label:'Copy row with headers',icon:<Clipboard/>,run:()=>report(api('clipboardWrite',csv([set.columns.map(c=>c.name),row])))},
      {label:'Copy row as JSON',icon:<FileText/>,run:()=>report(api('clipboardWrite',JSON.stringify(set.columns.map((c,i)=>({column:c.name,value:row[i]})),null,2)))},
      {label:'Copy loaded rows as CSV',icon:<Copy/>,run:()=>report(api('clipboardWrite',csv([set.columns.map(c=>c.name),...set.rows])))}
    );
    if(resultName)entries.push(
      {label:'Save results as CSV',icon:<Download size={15}/>,separator:true,run:()=>report(saveResults(set,resultName,'csv'))},
      {label:'Save results as JSON',icon:<Save size={15}/>,run:()=>report(saveResults(set,resultName,'json'))}
    );
    return [...entries,...(rowActions?.(index,column)??[])];
  }
  const viewport=useRef<HTMLDivElement>(null);
  const rowHeight=27, visible=top+height, start=Math.max(0,Math.floor((top-28)/rowHeight)-6), end=Math.min(set.rows.length,Math.ceil(visible/rowHeight)+8);
  useEffect(()=>{setTop(0);if(viewport.current)viewport.current.scrollTop=0;},[set.command,set.columns]);
  if(!set.columns.length)return <Empty>{set.command} · {set.rowCount} {t("affected")}</Empty>;
  return <>{problem&&<div className="table-error" role="alert">{t(problem)}</div>}<div className="data-grid" ref={viewport} onScroll={e=>setTop(e.currentTarget.scrollTop)} style={{maxHeight:height}} tabIndex={0}>
    <table><thead><tr><th className="row-num">#</th>{set.columns.map((c,i)=><th key={i} tabIndex={0}
      {...context('Column actions',[
        {label:'Copy column name',icon:<Copy/>,run:()=>void api('clipboardWrite',c.name).catch(e=>setProblem(e.message))},
        {label:'Copy column names',icon:<Copy/>,run:()=>void api('clipboardWrite',set.columns.map(item=>item.name).join('\t')).catch(e=>setProblem(e.message))},
        {label:'Copy loaded column',icon:<Clipboard/>,run:()=>void api('clipboardWrite',set.rows.map(row=>display(row[i])).join('\n')).catch(e=>setProblem(e.message))},
        ...rowActions?.(-1,i).filter(item=>['Ascending','Descending','Clear filter'].includes(item.label))??[]
      ])}>{c.name}</th>)}</tr></thead>
    <tbody>{start>0&&<tr aria-hidden><td colSpan={set.columns.length+1} style={{height:start*rowHeight,padding:0}}/></tr>}
      {set.rows.slice(start,end).map((r,i)=><tr key={i+start} onClick={()=>onRow?.(r,i+start)} onDoubleClick={()=>onActivate?.(i+start)}
        tabIndex={0}
        onContextMenu={event=>{
          event.preventDefault();event.stopPropagation();
          const cell=(event.target as HTMLElement).closest<HTMLElement>('[data-cell]');
          onRow?.(r,i+start);
          show({label:'Data row actions',anchor:event.currentTarget,x:event.clientX,y:event.clientY,
            actions:actions(r,i+start,cell?Number(cell.dataset.cell):-1)});
        }}
        onKeyDown={event=>{
          if(event.key==='Enter'&&onRow){event.preventDefault();onRow(r,i+start);}
          if(event.key==='F2'&&onActivate){event.preventDefault();onActivate(i+start);}
          context('Data row actions',actions(r,i+start,0)).onKeyDown(event);
        }}
        aria-selected={onRow?selected===i+start:undefined} className={(onRow?'selectable ':'')+(selected===i+start?'selected':'')}><td className="row-num">{i+start+1}</td>{r.map((x,j)=><td key={j} data-cell={j} className={x===null?'null':''} title={display(x)}>{display(x)}</td>)}</tr>)}
      {end<set.rows.length&&<tr aria-hidden><td colSpan={set.columns.length+1} style={{height:(set.rows.length-end)*rowHeight,padding:0}}/></tr>}</tbody>
    </table>
  </div></>;
}
export function objectGrid(rows:Record<string,unknown>[],name='SELECT'):ResultSet {
  const keys=Object.keys(rows[0]??{});
  return {columns:keys.map(name=>({name,oid:0})),rows:rows.map(r=>keys.map(k=>r[k])),rowCount:rows.length,command:name};
}
function saveResults(set:ResultSet,name:string,format:'csv'|'json'){
  const content=format==='csv'?csv([set.columns.map(c=>c.name),...set.rows]):JSON.stringify({columns:set.columns,rows:set.rows},null,2);
  return api('saveFile',{name:name+'.'+format,content});
}
export function Export({set,name='result'}:{set:ResultSet;name?:string}){
  return <div className="inline"><IconButton icon={<Download/>} label="CSV" onClick={()=>void saveResults(set,name,'csv')}/>
  <IconButton icon={<Download/>} label="JSON" onClick={()=>void saveResults(set,name,'json')}/></div>;
}
const sqlHighlight=HighlightStyle.define([
  {tag:[tags.keyword,tags.operatorKeyword,tags.typeName],fontWeight:'bold'},
  {tag:[tags.string,tags.comment],fontStyle:'italic'},
  {tag:tags.invalid,textDecoration:'underline wavy var(--red)'}
]);

export function SqlEditor({text,onEdit,onExecute,onSave,onFormat,onAction,canExecute,busy,selection,schema,dark}:{text:string;onEdit:(value:string)=>void;onExecute:()=>void;onSave:()=>void;onFormat:()=>void;onAction:(action:string)=>void;canExecute:boolean;busy:boolean;selection:React.MutableRefObject<()=>string>;schema:Record<string,string[]>;dark:boolean}){
  const {show}=useActionMenu();
  const [problem,setProblem]=useState('');
  const host=useRef<HTMLDivElement>(null), view=useRef<EditorView|null>(null), callback=useRef({onEdit,onExecute}), langs=useRef(new Compartment()), theme=useRef(new Compartment());
  callback.current={onEdit,onExecute};
  useEffect(()=>{
    if(!host.current)return;
    const editor=new EditorView({parent:host.current,state:EditorState.create({doc:text,extensions:[
      basicSetup, syntaxHighlighting(sqlHighlight), langs.current.of(sql({dialect:PostgreSQL,schema})),theme.current.of(EditorView.theme({}, {dark})),
      EditorView.lineWrapping,keymap.of([{key:'Mod-Enter',run:()=>{callback.current.onExecute();return true;}}]),
      EditorView.updateListener.of(v=>{if(v.docChanged)callback.current.onEdit(v.state.doc.toString());})
    ]})});
    view.current=editor; selection.current=()=>editor.state.sliceDoc(editor.state.selection.main.from,editor.state.selection.main.to);
    return ()=>{editor.destroy();view.current=null;selection.current=()=>'';};
  },[]);
  useEffect(()=>{const ed=view.current;if(ed&&ed.state.doc.toString()!==text)ed.dispatch({changes:{from:0,to:ed.state.doc.length,insert:text}});},[text]);
  useEffect(()=>{view.current?.dispatch({effects:langs.current.reconfigure(sql({dialect:PostgreSQL,schema}))});},[schema]);
  useEffect(()=>{view.current?.dispatch({effects:theme.current.reconfigure(EditorView.theme({}, {dark}))});},[dark]);
  function edit(command:(ed:EditorView)=>boolean){
    if(view.current){view.current.focus();command(view.current);}
  }
  function clipboard(action:'cut'|'copy'|'paste'){
    const editor=view.current;
    if(!editor)return;
    const selected=selection.current();
    if(action==='paste'){
      void api<string>('clipboardRead').then(value=>{
        if(view.current===editor){editor.dispatch(editor.state.replaceSelection(value));editor.focus();}
      }).catch(e=>setProblem(e.message));
    }else{
      void api('clipboardWrite',selected).then(()=>{
        if(view.current!==editor)return;
        if(action==='cut'&&selected===selection.current())editor.dispatch(editor.state.replaceSelection(''));
        editor.focus();
      }).catch(e=>setProblem(e.message));
    }
  }
  return <>{problem&&<div className="table-error" role="alert">{problem}</div>}<div className="sql-editor" ref={host}
    onContextMenu={event=>{
      event.preventDefault();
      const selected=!!selection.current();
      show({label:'SQL editor actions',anchor:view.current?.contentDOM??event.currentTarget,x:event.clientX,y:event.clientY,actions:[
      {label:'Execute',icon:<Play size={15}/>,shortcut:'Ctrl+Enter',run:onExecute,disabled:!canExecute||busy},
      {label:'Explain',run:()=>onAction('explain'),disabled:!canExecute||busy},
      {label:'SQL templates',run:()=>onAction('templates')},
      {label:'Query history',run:()=>onAction('history')},
      {label:'Save As…',icon:<Save/>,run:()=>onAction('save-as'),disabled:busy,separator:true,shortcut:'Ctrl+Shift+S'},
      {label:'Save SQL file',icon:<Save size={15}/>,shortcut:'Ctrl+S',run:onSave,disabled:busy},
      {label:'Format SQL',icon:<AlignLeft size={15}/>,run:onFormat},
      {label:'Find and replace',run:()=>edit(openSearchPanel),shortcut:'Ctrl+F',separator:true},
      {label:'Go to line',run:()=>edit(gotoLine)},
      {label:'Undo',run:()=>edit(undo),shortcut:'Ctrl+Z'},
      {label:'Redo',run:()=>edit(redo),shortcut:'Ctrl+Y'},
      {label:'Select All',run:()=>edit(selectAll),shortcut:'Ctrl+A'},
      {label:'Cut',icon:<Scissors size={15}/>,run:()=>clipboard('cut'),separator:true,disabled:!selected},
      {label:'Copy',icon:<Copy size={15}/>,run:()=>clipboard('copy'),disabled:!selected},
      {label:'Paste',icon:<Clipboard size={15}/>,run:()=>clipboard('paste')}
    ]});}}/></>;
}
export function Branch({label,icon,children,open=false,onContextMenu,onKeyDown}:{label:string;icon?:ReactNode;children:ReactNode;open?:boolean;onContextMenu?:(event:MouseEvent<HTMLButtonElement>)=>void;onKeyDown?:(event:KeyboardEvent<HTMLButtonElement>)=>void}){
  const [expanded,set]=useState(open);
  return <div className="branch"><button className="tree-row" aria-expanded={expanded} onContextMenu={onContextMenu} onKeyDown={onKeyDown} onClick={()=>set(!expanded)}>
    {expanded?<ChevronDown size={13}/>:<ChevronRight size={13}/>} {icon}<span>{label}</span></button>{expanded&&<div className="branch-children">{children}</div>}</div>;
}
export function Split({direction,onSize}:{direction:'x'|'y';onSize:(d:number)=>void}){
  const start=(e:PointerEvent<HTMLDivElement>)=>{e.currentTarget.setPointerCapture(e.pointerId);let position=direction==='x'?e.clientX:e.clientY;const node=e.currentTarget;
    const move=(p:globalThis.PointerEvent)=>{const next=direction==='x'?p.clientX:p.clientY;onSize(next-position);position=next;};
    const end=()=>{node.removeEventListener('pointermove',move);node.removeEventListener('lostpointercapture',end);};
    node.addEventListener('pointermove',move);node.addEventListener('lostpointercapture',end);
  };
  return <div role="separator" className={'split '+direction} onPointerDown={start}/>;
}
