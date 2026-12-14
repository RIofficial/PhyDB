// The renderer receives opaque ids. Only native dialogs grant file access.
const path=require('node:path');
const fs=require('node:fs/promises');
const {createHash,randomUUID}=require('node:crypto');
const fingerprint=bytes=>createHash('sha256').update(bytes).digest('hex');
const changed='File changed outside Studio. Reload it or use Save As.';
const key=file=>process.platform==='win32'?file.toLowerCase():file;
const limit=12e6;
async function readDocument(file){
  const stat=await fs.lstat(file);
  if(!stat.isFile()||stat.size>limit)throw Error('Choose a regular SQL or JSON file under 12 MB.');
  const bytes=await fs.readFile(file);
  return {text:new TextDecoder('utf-8',{fatal:true}).decode(bytes),digest:fingerprint(bytes)};
}
class Documents{
  constructor(store){this.store=store;this.writing=false;}
  list(){return this.store.get('recentDocuments',[]);}
  lookup(id){
    const row=this.list().find(d=>d.id===id);
    if(!row)throw Error('Reopen this file with the file picker.');
    return row;
  }
  remove(id){this.store.set('recentDocuments',this.list().filter(d=>d.id!==id));}
  remember(file,digest){
    const recent=this.list();
    const old=recent.find(d=>key(d.path)===key(file));
    const doc={id:old?.id??randomUUID(),name:path.basename(file),path:file};
    this.store.set('recentDocuments',[doc,...recent.filter(d=>d.id!==doc.id)].slice(0,100));
    return {...doc,digest};
  }
  async open(file){
    if(!/\.(json|sql)$/i.test(file))throw Error('Choose an SQL or JSON file.');
    const {text,digest}=await readDocument(file);
    return {text,file:this.remember(file,digest)};
  }
  async save({id,digest,content,kind,openIds=[]},selected){
    if(this.writing)throw Error('Another operation is still running');
    if(typeof content!=='string'||Buffer.byteLength(content)>limit||!['sql','model'].includes(kind))throw Error('Invalid export payload');
    const file=selected||this.lookup(id).path;
    if(path.extname(file).toLowerCase()!==(kind==='sql'?'.sql':'.json'))throw Error('The extension must match the document type.');
    const known=this.list().find(d=>key(d.path)===key(file));
    if(known&&known.id!==id&&openIds.includes(known.id))throw Error('This file is open in another tab.');
    this.writing=true;
    const temp=path.join(path.dirname(file),'.studio-'+randomUUID()+'.tmp');
    let created=false;
    try{
      let stat;
      try{stat=await fs.lstat(file);}catch(e){if(e.code!=='ENOENT')throw e;}
      if(stat&&!stat.isFile())throw Error('Choose a regular SQL or JSON file under 12 MB.');
      const handle=await fs.open(temp,'wx',stat?stat.mode&0o777:0o600);
      created=true;
      try{await handle.writeFile(content,'utf8');await handle.sync();}finally{await handle.close();}
      if(!selected||(known&&known.id===id)){
        if(!stat||(await readDocument(file)).digest!==digest)throw Error(changed);
      }
      await fs.rename(temp,file);
      created=false;
      return this.remember(file,fingerprint(content));
    }finally{
      this.writing=false;
      if(created)await fs.unlink(temp).catch(()=>{});
    }
  }
}
module.exports={Documents};
