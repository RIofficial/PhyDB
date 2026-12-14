import {useTranslation} from './i18n';
import {useState} from 'react';
import {Database,Plug,Plus,X} from 'lucide-react';
import {api,newId,type Info,type Profile} from './types';
import type {Task} from './evidence';

export const defaultProfile=():Profile=>({id:newId(),name:'Local PhyDB',host:'127.0.0.1',port:55483,database:'phydb',user:'phydb',ssl:'disable'});
export function Connection({credentials,profiles,selected,onClose,onConnect,task,onProfiles}:{credentials:boolean;profiles:Profile[];selected?:Profile;onClose:()=>void;onConnect:(p:Profile,i:Info)=>void;task:Task;onProfiles:(p:Profile[])=>void}){
  const {t}=useTranslation();
  const [draft,set]=useState<Profile>(selected??profiles[0]??defaultProfile()),[password,setPassword]=useState(''),[remember,setRemember]=useState(credentials&&Boolean(draft.remembered)),[status,setStatus]=useState(''),[waiting,setWaiting]=useState(false);
  const choose=(p:Profile)=>{set(p);setRemember(credentials&&Boolean(p.remembered));setPassword('');setStatus('');};
  const field=(key:'name'|'host'|'database'|'user',label:string)=> <label>{t(label)}<input aria-label={t(label)} required value={draft[key]} onChange={e=>set({...draft,[key]:e.target.value})}/></label>;
  const connect=(test:boolean)=>{setStatus('');setWaiting(true);void (async()=>{
    try{if(test){const r=await api<Info>('test',{profile:draft,password,remember});setStatus(t('Connected to PhyDB {version} as {user}',{version:'1.0',user:r.username}));}
      else{const r=await api<{profile:Profile;info:Info;profiles:Profile[]}>('connect',{profile:draft,password,remember});onProfiles(r.profiles);onConnect(r.profile,r.info);onClose();}
    }catch(e){const x=e as Error&{code?:string};setStatus((x.code?'['+x.code+'] ':'')+x.message);}
    finally{setWaiting(false);}
  })();};
  return <div className="overlay" onKeyDown={e=>{if(e.key==='Escape'&&!waiting)onClose();}}><section className="dialog" role="dialog" aria-modal="true" aria-label={t("Connection Manager")}>
    <header><Plug size={18}/><h2>{t("Connection Manager")}</h2><button className="bare" onClick={onClose} disabled={waiting} aria-label={t("Close connection manager")}><X size={17}/></button></header>
    <div className="connection-body">
      <aside><div className="strip"><strong>{t("Profiles")}</strong><button className="bare" title={t("Add profile")} aria-label={t("Add profile")} onClick={()=>choose(defaultProfile())}><Plus size={16}/></button></div>
      {profiles.map(p=><button key={p.id} className={'profile-row '+(p.id===draft.id?'selected':'')} onClick={()=>choose(p)} title={p.lastUsed??''}><Database size={15}/>{p.name}</button>)}
      <button className="text-button" onClick={()=>choose(defaultProfile())}><Plus size={14}/> {t("New profile")}</button></aside>
      <form onSubmit={e=>{e.preventDefault();connect(false);}} className="connection-fields">
        {field('name','Connection name')}<div className="form-row">{field('host','Host')}<label>{t("Port")}<input aria-label={t("Port")} required type="number" min="1" max="65535" value={draft.port} onChange={e=>set({...draft,port:Number(e.target.value)})}/></label></div>
        <div className="form-row">{field('database','Database')}{field('user','User')}</div>
        <label>{t("Password")}<input aria-label={t("Password")} type="password" autoComplete="current-password" placeholder={draft.remembered?t("Credential stored in Windows"):''} value={password} onChange={e=>setPassword(e.target.value)}/></label>
        <label className="checkbox"><input type="checkbox" checked={remember} disabled={!credentials} onChange={e=>setRemember(e.target.checked)}/> {t("Remember password with system protection")}</label>
        <div className="form-row"><label>{t("SSL mode")}<select aria-label={t("SSL mode")} value={draft.ssl} onChange={e=>set({...draft,ssl:e.target.value as Profile['ssl']})}><option value="disable">{t("Disable")}</option><option value="require">{t("Require encryption")}</option><option value="verify-full">{t("Verify certificate and host")}</option></select></label>
          <button type="button" className="button align-end" onClick={()=>task('Load certificate',async()=>{const r=await api<{text:string}|null>('openFile','ca');if(r){set({...draft,ca:r.text});setStatus(t('CA certificate loaded.'));}})}>{t("Load CA certificate")}</button></div>
        <div className="connection-note" role="status">{status||t(credentials?"For WSL2, use the forwarded localhost port or private WSL address.":"System credential storage is unavailable.")}</div>
        <footer><button className="button" type="button" disabled={waiting} onClick={()=>connect(true)}>{t("Test connection")}</button>
          <button className="button primary" type="submit" disabled={waiting}>{waiting?t("Connecting…"):t("Connect")}</button></footer>
      </form>
    </div>
  </section></div>;
}
