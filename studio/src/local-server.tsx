import {useEffect,useState} from 'react';
import {Server} from 'lucide-react';
import {useTranslation} from './i18n';
import {api,type Info,type Profile} from './types';
import {defaultProfile} from './connect';

export type LocalProps={connected:boolean;done:(p:Profile,i:Info,all:Profile[])=>void;disconnect:()=>void};
type State='new'|'running'|'stopped'|'unknown';
export function LocalServer({connected,done,disconnect}:LocalProps){
  const {t}=useTranslation();
  const [state,setState]=useState<State>('unknown'),[waiting,wait]=useState(false),[error,setError]=useState('');
  const [pwd,password]=useState(''),[repeat,confirm]=useState(''),[stopping,stop]=useState(false);
  const fresh=state==='new';
  async function run(action:'setup'|'status'|'start'|'stop'){
    if(waiting)return;
    setError('');stop(false);
    if(action==='setup'&&pwd!==repeat){setError(t('Passwords do not match.'));return;}
    wait(true);
    try{
      const value=await api<State>('localServer',{action,password:action==='setup'?pwd:undefined});
      setState(value);
      if(action==='start'||action==='setup'){
        const r=await api<{profile:Profile;info:Info;profiles:Profile[]}>('connect',{profile:{...defaultProfile(),name:'PhyDB Local'},password:pwd,remember:null});
        done(r.profile,r.info,r.profiles);
      }
    }catch(e){setError(t((e as Error).message));}
    finally{wait(false);password('');confirm('');}
  }
  useEffect(()=>{void run('status');},[]);
  return <form className="local-server" onSubmit={e=>{e.preventDefault();void run(fresh?'setup':'start');}}>
    <h3><Server size={17}/> PhyDB Server 1.0 <span>{waiting?t('Working…'):t({new:'Not initialized',running:'Running',stopped:'Stopped',unknown:'Status unavailable'}[state])}</span></h3>
    <p>127.0.0.1:55483 · {t('Database')} phydb · {t('User')} phydb</p>
    {fresh&&<p>{t('Choose a local password and keep it safe. Setup creates a private database on this computer.')}</p>}
    <div className="local-controls">
      {connected?<button type="button" className="button" onClick={disconnect}>{t('Disconnect')}</button>:state!=='unknown'&&!stopping&&<>
        <input autoComplete={fresh?'new-password':'current-password'} type="password" required minLength={fresh?12:1} maxLength={128} disabled={waiting} value={pwd} onChange={e=>password(e.target.value)} aria-label={t('Password')} placeholder={t(fresh?'Password (12+ characters)':'Password')}/>
        {fresh&&<input type="password" autoComplete="new-password" required maxLength={128} disabled={waiting} value={repeat} onChange={e=>confirm(e.target.value)} placeholder={t('Confirm password')} aria-label={t('Confirm password')}/>}
        <button type="submit" className="button primary" disabled={waiting}>{t(fresh?'Create and connect':state==='running'?'Connect':'Start and connect')}</button>
      </>}
      {!connected&&state==='running'&&(stopping?<><strong>{t('Stop all local sessions? Uncommitted changes will roll back.')}</strong>
        <button type="button" className="button" onClick={()=>stop(false)}>{t('Cancel')}</button>
        <button type="button" className="button" onClick={()=>void run('stop')}>{t('Confirm stop')}</button></>:<button disabled={waiting} className="button" type="button" onClick={()=>stop(true)}>{t('Stop server')}</button>)}
      <button className="button" type="button" disabled={waiting} onClick={()=>void run('status')}>{t('Refresh')}</button>
    </div>
    {error&&<p role="alert">{error}</p>}
  </form>;
}
