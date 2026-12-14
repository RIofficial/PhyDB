import {LocalServer,type LocalProps} from './local-server';
import {FileCode2,Layers,Plug,Archive,Calculator,FolderOpen,History,Code2,Search} from 'lucide-react';
import {useTranslation} from './i18n';
import {IconButton} from './ui';
import {RecentList} from './workspace-tools';
import type {RecentFile} from './types';

type GuideProps={local?:LocalProps;version:string;connection?:string;connect:()=>void;query:()=>void;sample:()=>void;archives:()=>void;recent:RecentFile[];open:(id:string)=>void;command:(name:string)=>void};
export function QuickStart({local,version,connection,connect,query,sample,archives,recent,open,command}:GuideProps){
  const {t}=useTranslation();
  const steps=[
    [t('Connect to a PhyDB instance'),connection?t('Connected to {database}',{database:connection}):t('Use the host, port, database and account from your server administrator. Test the connection before connecting.'),<Plug/>,t('Connect PhyDB'),connect],
    [t('Browse tables or run SQL'),t('After connecting, open the practice query and press Ctrl+Enter. The result should be 1. Expand a schema and right-click a table to inspect data or create SQL.'),<FileCode2/>,t('Open a practice query'),query],
    [t('Try a physical model'),t('Execute the sample on PhyDB, then choose Verify to check the returned certificate. Publish version writes evidence to the server.'),<Layers/>,t('Open Sample Workspace'),sample],
    [t('Protect your business data'),t('Create a backup of a database, schema, or table and inspect an archive before restoring.'),<Archive/>,t('Backup and restore'),archives]
  ] as const;
  return <section className="pane-scroll evidence-content guide">
    <header className="guide-heading"><img width="38" height="38" src={new URL('../assets/mark.svg',import.meta.url).href} alt=""/><div><h2>{t('Quick start')}</h2><p>{local?'PhyDB Community':'PhyDB Studio'} {version}</p></div>
      <button className="button" onClick={()=>command('commands')}><Search/>{t('Find command')} <kbd>Ctrl+K</kbd></button>
    </header>
    {local&&<LocalServer {...local}/>}
    <div className="guide-practice"><div><h3>{t('First time here? Start without a server.')}</h3>
      <p>{t('Open the six-variable beam exercise. The minimum is 101. Change a cost, then click Local preview to recalculate. Nothing is published.')}</p></div>
      <IconButton icon={<Calculator/>} primary label={t('Offline exercise')} onClick={()=>command('practice')}/></div>
    <nav className="guide-files">
      <IconButton icon={<FolderOpen/>} label={t('Open SQL / Model')} onClick={()=>command('open')}/>
      <IconButton icon={<Code2/>} label={t('SQL templates')} onClick={()=>command('templates')}/>
      <IconButton icon={<History/>} label={t('Query history')} onClick={()=>command('history')}/>
    </nav>
    {steps.map(([heading,text,icon,label,action],i)=><div key={heading} className="guide-step">
      <b>{String(i+1).padStart(2,'0')}</b><div><h3>{heading}</h3><p>{text}</p></div>
      <IconButton icon={icon} label={label} onClick={action}/>
    </div>)}
    <RecentList files={recent} open={open} more={()=>command('recent')}/>
    <h3>{t('Save your work')}</h3>
    <p>{t('Right-click a draft or use the three dots. Ctrl+S saves to disk. A dot marks changes since the last file save. Closing a tab never deletes the original file.')}</p>
    <p className="guide-keys"><kbd>Ctrl+Shift+S</kbd> {t('Save As…')} · <kbd>Ctrl+Shift+T</kbd> {t('Reopen closed tab')} · <kbd>Shift+F10</kbd> {t('Open actions')}</p>
  </section>;
}
