const {execFile}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {escapeIdentifier:quote}=require('pg');

const modes={complete:[],structure:['--schema-only'],data:['--data-only']};
function modeArgs(mode='complete'){
  if(!Object.hasOwn(modes,mode))throw Error('Choose a valid archive content mode.');
  return modes[mode];
}
function utilityName(tool){return tool+(process.platform==='win32'?'.exe':'');}
function managed(schema){return schema==='phydb_evidence'||schema==='information_schema'||schema.startsWith('pg_');}
function exact(value){
  if(typeof value!=='string'||!value||value.includes('\0')||Buffer.byteLength(value)>63)
    throw Error('Choose an existing schema or table.');
  return quote(value);
}
function toolEnv(){return Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('PG')));}
async function customArchive(file){
  if(!path.isAbsolute(file))throw Error('Select a backup archive file.');
  const handle=await fs.open(file,'r');
  try{
    const stat=await handle.stat();
    const prefix=Buffer.alloc(5);
    await handle.read(prefix,0,5,0);
    if(!stat.isFile()||prefix.toString()!=='PGDMP')throw Error('Select a custom database archive (.dump).');
    return {file,name:path.basename(file),bytes:stat.size,modified:stat.mtimeMs};
  }finally{await handle.close();}
}

class ArchiveTools{
  task=null;
  constructor(getDirectory=()=>undefined){this.getDirectory=getDirectory;}
  directory(){return this.getDirectory()||process.env.STUDIO_PG_TOOLS||'';}
  cancel(){return this.task?.kill()??false;}
  command(tool,args,env=toolEnv(),directory=this.directory()){
    if(this.task)throw Error('An archive operation is already running.');
    const executable=utilityName(tool), file=directory?path.join(directory,executable):executable;
    return new Promise((resolve,reject)=>{
      this.task=execFile(file,args,{env,windowsHide:true,maxBuffer:4*1024*1024},(error,stdout,stderr)=>{
        this.task=null;
        if(!error){resolve({stdout:stdout.trim(),message:stderr.trim()});return;}
        if(error.code==='ENOENT'){reject(Error('Select a folder containing pg_dump and pg_restore 18 or later.'));return;}
        if(error.killed){reject(Error('Archive operation canceled.'));return;}
        reject(Error(stderr.trim()||error.message));
      });
    });
  }
  async tools(directory=this.directory()){
    const result={directory,available:false,dump:'',restore:'',message:''};
    try{
      result.dump=(await this.command('pg_dump',['--version'],toolEnv(),directory)).stdout;
      result.restore=(await this.command('pg_restore',['--version'],toolEnv(),directory)).stdout;
      const major=text=>Number(text.match(/\)\s+(\d+)/)?.[1]??0);
      if(major(result.dump)<18||major(result.restore)<18)throw Error('Select a folder containing pg_dump and pg_restore 18 or later.');
      result.available=true;
    }catch(error){result.message=error.message;}
    return result;
  }
  run(session,profileId,action){
    if(!session.info||session.profile?.id!==profileId)throw Error('Connect to the PhyDB profile that owns this tab.');
    return session.run(async client=>{
      if(session.state!=='I')throw Error('Commit or roll back before working with archives.');
      const current=session.profile;
      const env=toolEnv();
      Object.assign(env,{PGHOST:current.host.trim(),PGPORT:String(current.port),PGDATABASE:session.info.database,
        PGUSER:current.user.trim(),PGPASSWORD:session.password??'',PGSSLMODE:current.ssl,PGCONNECT_TIMEOUT:'6',PGAPPNAME:'PhyDB Studio Archive'});
      let tls;
      try{
        if(current.ssl==='verify-full'){
          if(current.ca){
            tls=await fs.mkdtemp(path.join(os.tmpdir(),'phydb-archive-ca-'));
            env.PGSSLROOTCERT=path.join(tls,'server-ca.pem');
            await fs.writeFile(env.PGSSLROOTCERT,current.ca,{mode:0o600});
          }else env.PGSSLROOTCERT='system';
        }
        return await action(env,client);
      }finally{if(tls){await fs.rm(path.join(tls,'server-ca.pem'),{force:true});await fs.rmdir(tls);}}
    });
  }
  backup(session,profileId,destination,options={}){
    const {format='custom',mode='complete',scope='database',schema,table}=options;
    if(!['custom','plain'].includes(format)||!['database','schema','table'].includes(scope))throw Error('Choose a valid backup format and scope.');
    const args=['--format='+format,'--no-password','--exclude-schema=phydb_evidence',
      '--exclude-extension=phydb','--exclude-extension=phydb_evidence',...modeArgs(mode)];
    if(format==='plain')args.push('--no-owner','--no-privileges');
    if(scope!=='database'){
      const chosenSchema=exact(schema);
      if(managed(schema))throw Error('Choose a business schema or table.');
      if(scope==='table')args.push('--table='+chosenSchema+'.'+exact(table));
      else args.push('--schema='+chosenSchema);
      args.push('--strict-names');
    }
    return this.run(session,profileId,async env=>{
      const temp=await fs.mkdtemp(path.join(path.dirname(destination),'.phydb-dump-'));
      const file=path.join(temp,'archive.tmp');
      try{
        const {message}=await this.command('pg_dump',[...args,'--file',file],env);
        const stat=await fs.stat(file);
        if(!stat.size)throw Error('The archive tool returned an empty file.');
        await fs.rename(file,destination);
        return {message,file:destination,name:path.basename(destination),bytes:stat.size,format,mode,scope,schema,table};
      }finally{await fs.rm(file,{force:true});await fs.rmdir(temp);}
    });
  }
  async inspect(file){
    const meta=await customArchive(file);
    const result=await this.command('pg_restore',['--list','--',file]);
    const toc=result.stdout;
    const entries=toc.split('\n').filter(line=>/^\d+;/.test(line));
    return {...meta,toc,entries:entries.length};
  }
  async verify(archive){
    const file=await this.unchanged(archive);
    const sink=process.platform==='win32'?'NUL':'/dev/null';
    const {message}=await this.command('pg_restore',['--file',sink,'--',file]);
    return {message};
  }
  async unchanged(archive){
    const meta=await customArchive(archive.file);
    if(meta.bytes!==archive.bytes||meta.modified!==archive.modified)throw Error('The archive changed. Open it again before continuing.');
    return meta.file;
  }
  restore(session,profileId,source,mode='complete'){
    const options=modeArgs(mode);
    return this.run(session,profileId,async env=>{
      const file=typeof source==='string'?(await customArchive(source)).file:await this.unchanged(source);
      const database=session.info.database.replace(/[\\']/g,match=>'\\'+match);
      const {message}=await this.command('pg_restore',['--dbname',"dbname='"+database+"'",'--single-transaction',
        '--no-owner','--no-privileges','--exclude-schema=phydb_evidence','--no-password',...options,'--',file],env);
      return {message};
    });
  }
}
module.exports={ArchiveTools};
