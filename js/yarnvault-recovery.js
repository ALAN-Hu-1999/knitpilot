// Move inventory between the phone and the home computer one record at a time,
// so no step holds every photo in memory at once.
import * as store from './yarnvault-store.js';

function openInventory() {
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('yarnvault');
    req.onupgradeneeded=()=>{req.transaction.abort();};
    req.onsuccess=()=>resolve(req.result);
    req.onerror=()=>reject(new Error('无法打开当前应用的库存。请勿清除网站数据。'));
  });
}
function readRequest(req) { return new Promise((resolve,reject)=>{req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);}); }
function accessKey() {
  const key=(localStorage.getItem('yv-computer-key') || prompt('请输入电脑上的 YarnVault 访问码') || '').trim();
  if(!key) throw new Error('需要访问码');
  return key;
}
async function request(path,key,body) {
  let response;
  try { response=await fetch(path,{method:body===undefined?'GET':'POST',headers:{'X-YarnVault-Key':key,'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),cache:'no-store'}); }
  catch { throw new Error('无法连接电脑，请确认电脑开机且手机连接家庭 Wi‑Fi'); }
  if(response.status===401 || response.status===403) { localStorage.removeItem('yv-computer-key'); throw new Error('访问码不正确'); }
  if(!response.ok) throw new Error(`电脑返回错误 ${response.status}`);
  return response.json();
}

export async function backupToComputer(progress) {
  const key=accessKey();
  const db=await openInventory();
  try {
    if(!db.objectStoreNames.contains('items')) throw new Error('当前应用没有找到库存表，请确认打开的是原来的主屏幕应用。');
    const keys=await readRequest(db.transaction('items','readonly').objectStore('items').getAllKeys());
    if(!keys.length) throw new Error('此处没有库存；请回到之前能看到库存的主屏幕应用。');
    const session=await request('./api/recovery/start',key,{});
    for(let i=0;i<keys.length;i++) {
      const item=await readRequest(db.transaction('items','readonly').objectStore('items').get(keys[i]));
      if(!item) throw new Error('备份期间库存发生变化，请停止其他修改后重试。');
      await request(`./api/recovery/${encodeURIComponent(session.id)}/item`,key,item);
      progress(`正在保存到电脑：${i+1} / ${keys.length} 条，请保持页面打开。`);
    }
    const currentKeys=await readRequest(db.transaction('items','readonly').objectStore('items').getAllKeys());
    if(currentKeys.length!==keys.length || currentKeys.some((k,i)=>k!==keys[i])) throw new Error('备份期间库存发生变化，请停止其他修改后重试。');
    const result=await request(`./api/recovery/${encodeURIComponent(session.id)}/finish`,key,{count:keys.length});
    localStorage.setItem('yv-computer-key',key);
    return result;
  } finally {db.close();}
}

export async function restoreFromComputer(progress) {
  const key=accessKey();
  const {files}=await request('./api/recovery/files',key);
  if(!files.length) throw new Error('电脑上没有找到备份文件，请先把备份放入电脑的 YarnVault\\recovery 文件夹。');
  const file=files[0];
  if(!confirm(`将从电脑备份 ${file.name}（${file.count} 条）恢复。已存在的同 ID 记录会跳过，不会被覆盖。继续吗？`)) return null;
  localStorage.setItem('yv-computer-key',key);
  let added=0;
  for(let i=0;i<file.count;i++) {
    const item=await request(`./api/recovery/files/${encodeURIComponent(file.name)}/${i}`,key);
    if(await store.importItem(item)) added++;
    progress(`正在从电脑恢复：${i+1} / ${file.count} 条，请保持页面打开。`);
  }
  return {added,skipped:file.count-added,total:file.count};
}
