const {execFile}=require('node:child_process');
const path=require('node:path');
const {existsSync}=require('node:fs');
const directory=path.join(process.resourcesPath,'Server');
const win=process.platform==='win32';
const available=existsSync(path.join(directory,'server.sh'))&&existsSync(path.join(directory,'engine.tgz'));
const errors={
  'need-regular-x64-user':'Start with a regular Ubuntu 22.04 x64 account, not root.',
  'init-schema':'Setup stopped. Check service.log in the local instance directory.',
  'init-failed':'Setup stopped. Check service.log in the local instance directory.',
  'incomplete':'Incomplete setup. Your data was left intact. See the recovery section in README.',
  'start-failed':'Cannot start the service. Check port 55483 and server.log.',
  'already-initialized':'The instance already exists. Refresh its status.',
  'damaged-package':'The server package is damaged. Extract a fresh copy.',
  'missing-library':'Use Ubuntu 22.04 x64 with the dependencies listed in README.'
};
function control({action,password},connected){
  if(!available||!['status','setup','start','stop'].includes(action))throw Error('Local service unavailable.');
  if(action!=='status'&&connected)throw Error('Disconnect before managing the local server.');
  if(action==='setup'&&(typeof password!=='string'||/[\0\r\n]/.test(password)||[...password].length<12||[...password].length>128))throw Error('Use 12 to 128 characters.');
  const env={...process.env};
  const testing=!!env.PHYDB_STUDIO_TEST_DATA;
  const instance=testing?env.PHYDB_INSTANCE||'studio-test':'main';
  const exe=win?path.join(process.env.SystemRoot,'System32','wsl.exe'):'/usr/bin/env';
  const args=win?[...(testing&&env.STUDIO_WSL_DISTRO?['-d',env.STUDIO_WSL_DISTRO,'-u',env.STUDIO_WSL_USER]:[]),'--cd',directory,'--exec','/usr/bin/env']:[];
  args.push('PHYDB_INSTANCE='+instance,'/bin/bash','./server.sh',action);
  return new Promise((resolve,reject)=>{
    const child=execFile(exe,args,{cwd:directory,env,windowsHide:true,timeout:90000,maxBuffer:65536},(error,stdout,stderr)=>{
      const result=/^PHYDB (new|stopped|running) 55483\r?$/m.exec(stdout);
      if(!error&&result)return resolve(result[1]);
      const code=/PHYDB_ERROR ([\w-]+)/.exec(stderr)?.[1];
      reject(Error(errors[code]||(code?'Local service error. See README.':win?'Check WSL 2 and the default Ubuntu 22.04 distribution.':'Use Ubuntu 22.04 x64 with the dependencies listed in README.')));
    });
    child.stdin.on('error',()=>{});
    child.stdin.end(action==='setup'?password+'\n':'');
  });
}
module.exports={available,control};
