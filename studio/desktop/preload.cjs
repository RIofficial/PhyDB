const {contextBridge,ipcRenderer}=require('electron');
const names=['localServer','documentOpen','documentSave','documentReveal','documentList','documentRemove','preview','bootstrap','workspace','profiles','connect','test','forget','disconnect','catalog','tableMetadata','tablePage','tableRow','tableExport','tableImportPreview','tableImport','designSql','designApply','run','next','cancel','tx','historyLog','clipboardWrite','clipboardRead','archiveToolsStatus','archiveToolsChoose','archiveOpen','archiveInspect','archiveVerify','archiveHistory','backup','restore','openFile','saveFile','sample','solve','verify','publish','models','versions','floor','objects','object','historical','audit','compare','monitor'];
const api={};
for(const name of names)api[name]=(payload)=>ipcRenderer.invoke('studio:call',name,payload);
api.onState=(callback)=>{const listener=(_e,m)=>callback(m);ipcRenderer.on('studio:state',listener);return ()=>ipcRenderer.off('studio:state',listener);};
api.onMenu=(callback)=>{const listener=(_e,m)=>callback(m);ipcRenderer.on('studio:menu',listener);return ()=>ipcRenderer.off('studio:menu',listener);};
contextBridge.exposeInMainWorld('studio',api);
