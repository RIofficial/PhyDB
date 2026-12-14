export type Model={name:string;sample?:boolean;unit?:string;visual?:'beam'|'spectrum'|'uwb';variables?:string[];offsets:number[];labels:number[];costs:number[];edges:number[][];lower:number[];upper:number[];restrictedLower?:number[];restrictedUpper?:number[]};
export type Profile={id:string;name:string;host:string;port:number;database:string;user:string;ssl:'disable'|'require'|'verify-full';ca?:string;remembered?:boolean;lastUsed?:string};
export type Info={database:string;username:string;server:string;pid:number;extensions:Record<string,string>[];physical:string;evidence:string};
export type Field={name:string;oid:number};
export type ResultSet={columns:Field[];rows:unknown[][];command:string;rowCount:number};
export type Execution={sets:ResultSet[];elapsed:number;more:boolean;transaction:string};
export type Catalog={schemas:{name:string}[];relations:{schema:string;name:string;kind:string}[];functions:{schema:string;name:string;signature:string}[];extensions:{name:string;version:string}[]};
export type Solve={query_index:number;objective:string|null;ranks:string[]|null;packet:string[]};
export type Version={version:string;root:string;parent:string;cost:string;bundle:string};
export type StoredModel={id:string;root:string;version:string;model_hash:string};
export type Inspect={hash:string;tag:string;codec:number;raw_length:number;stored:number;raw:string;previewBytes:number;verified:boolean;links?:{hash:string;type:string}[];[key:string]:unknown};
export type Floor={version:string;earliest:string;root:string;signer:string;signature:string;requested_window:number};
export type Pins={id:string;root:string;earliest:string;signer:string};
export type Relation={schema:string;name:string;kind:string};
export type RelationRef=Relation&{profileId:string};
export type TablePane='Data'|'Columns'|'Indexes'|'Constraints'|'Definition';
export type TableTab={id:string;title:string;kind:'table';ref:RelationRef;pane:TablePane};
export type RecentFile={id:string;path:string;name:string};
export type FileRef=RecentFile&{digest:string};
export type Tab={pinned?:boolean;file?:FileRef;dirty?:boolean}&(TableTab|{id:string;title:string;kind:'sql';text:string}|{id:string;title:string;kind:'model';model:Model;modelId:string;pane:ModelPane}|{id:string;title:string;kind:'versions'|'objects'|'monitor'|'help'|'archives'});
export type ModelPane='Model'|'Costs'|'Constraints'|'Topology'|'Execution'|'Certificate';
export type Log={time:string;kind:'info'|'error'|'success';text:string;context?:string};
export type History={id:number;ts:string;statement:string;elapsed:number;status:string};
export type Monitor=Record<string,{rows:Record<string,unknown>[];error?:string}>;
export type StateEvent={connected:boolean;transaction:string;error?:string};
type Reply={ok:true;data:unknown}|{ok:false;error:{message:string;code?:string;detail?:string;hint?:string;position?:string;where?:string}};
type Method='localServer'|'documentOpen'|'documentSave'|'documentReveal'|'documentList'|'documentRemove'|'preview'|'bootstrap'|'workspace'|'profiles'|'connect'|'test'|'forget'|'disconnect'|'catalog'|'tableMetadata'|'tablePage'|'tableRow'|'tableExport'|'tableImportPreview'|'tableImport'|'designSql'|'designApply'|'run'|'next'|'cancel'|'tx'|'historyLog'|'clipboardWrite'|'clipboardRead'|'archiveToolsStatus'|'archiveToolsChoose'|'archiveOpen'|'archiveInspect'|'archiveVerify'|'archiveHistory'|'backup'|'restore'|'openFile'|'saveFile'|'sample'|'solve'|'verify'|'publish'|'models'|'versions'|'floor'|'objects'|'object'|'historical'|'audit'|'compare'|'monitor';
declare global {interface Window {studio:Record<Method,(p?:unknown)=>Promise<Reply>> & {onState:(f:(event:StateEvent)=>void)=>()=>void;onMenu:(f:(event:string)=>void)=>()=>void};}}
export async function api<T>(method:Method,p?:unknown):Promise<T> {
  const r=await window.studio[method](p);
  if(!r.ok)throw Object.assign(new Error(r.error.message),r.error);
  return r.data as T;
}
export const newId=()=>crypto.randomUUID();
export const zero='0'.repeat(64);
export const short=(s:string)=>s.length>22?s.slice(0,11)+'…'+s.slice(-8):s;
export function display(x:unknown):string {
  return x===null?'NULL':x===undefined?'—':typeof x==='object'?JSON.stringify(x):String(x);
}
export function csv(rows:unknown[][]){return rows.map(row=>row.map(x=>'"'+(x==null?'':display(x)).replaceAll('"','""')+'"').join(',')).join('\r\n');}
