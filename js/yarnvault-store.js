const DB = 'yarnvault';
const VERSION = 1;
let connection;
function openDB() {
  if (!connection) connection = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('items', { keyPath: 'id' });
      db.createObjectStore('history', { keyPath: 'id', autoIncrement: true });
    };
    request.onsuccess = () => { request.result.onversionchange = () => { request.result.close(); connection = null; }; resolve(request.result); };
    request.onerror = () => { connection = null; reject(request.error); };
    request.onblocked = () => { connection = null; reject(new Error('数据库被另一个页面占用，请关闭其他页面后重试')); };
  });
  return connection;
}
function result(request) { return new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); }); }
function done(tx) { return new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = tx.onerror = () => reject(tx.error || new Error('数据库事务失败')); }); }
function newId() { return globalThis.crypto?.randomUUID?.() || `yv-${Date.now()}-${Math.random().toString(36).slice(2)}`; }
async function localList() {
  const db = await openDB(); const tx = db.transaction('items', 'readonly');
  return result(tx.objectStore('items').getAll());
}
// Traverse one record at a time so the gallery never holds every original photo.
async function localListSummary() {
  const db=await openDB(), tx=db.transaction('items','readonly'), store=tx.objectStore('items');
  return new Promise((resolve,reject)=>{const rows=[], req=store.openCursor();req.onerror=()=>reject(req.error);req.onsuccess=()=>{const cursor=req.result;if(!cursor){resolve(rows);return;}const {photo,originalPhoto,labelPhoto,...summary}=cursor.value;rows.push(summary);cursor.continue();};});
}
async function localGetItem(id) { const db=await openDB(),tx=db.transaction('items','readonly');return result(tx.objectStore('items').get(id)); }
async function localHistory() {
  const db = await openDB(); const tx = db.transaction('history', 'readonly');
  return (await result(tx.objectStore('history').getAll())).reverse();
}
async function localSave(item) { return (await localSaveMany([item]))[0]; }
async function localSaveMany(items) {
  if (!Array.isArray(items) || !items.length) return [];
  const db = await openDB(); const tx = db.transaction(['items', 'history'], 'readwrite'); const finished = done(tx);
  const store = tx.objectStore('items');
  const records = items.map(item => ({ ...item, id: item.id || newId() }));
  if (new Set(records.map(x => x.id)).size !== records.length) { tx.abort(); await finished; }
  const old = await Promise.all(records.map(item => result(store.get(item.id))));
  const now = new Date().toISOString();
  const saved = records.map((item, index) => ({ ...item, createdAt: old[index]?.createdAt || item.createdAt || now, updatedAt: now }));
  saved.forEach(item => store.put(item));
  tx.objectStore('history').add({ action: 'save', at: now, changes: saved.map((item, index) => ({ id: item.id, before: old[index] || null, after: item })) });
  await finished; return saved;
}
async function localRemove(id) {
  const db = await openDB(); const tx = db.transaction(['items', 'history'], 'readwrite'); const finished = done(tx); const store = tx.objectStore('items');
  const before = await result(store.get(id));
  if (before) { store.delete(id); tx.objectStore('history').add({ action: 'remove', at: new Date().toISOString(), changes: [{ id, before, after: null }] }); }
  await finished; return Boolean(before);
}
async function localUndo() {
  const db = await openDB(); const tx = db.transaction(['items', 'history'], 'readwrite'); const finished = done(tx); const log = tx.objectStore('history');
  const entries = await result(log.getAll());
  const entry = entries.reverse().find(x => !x.undone && x.action !== 'undo');
  if (!entry) { await finished; return false; }
  const store = tx.objectStore('items');
  for (const change of entry.changes) { if (change.before) store.put(change.before); else store.delete(change.id); }
  entry.undone = true; log.put(entry);
  log.add({ action: 'undo', at: new Date().toISOString(), target: entry.id, changes: entry.changes.map(change => ({ id: change.id, before: change.after, after: change.before })) });
  await finished; return true;
}
async function localExportBackup() { return { format: 'yarnvault', version: 1, exportedAt: new Date().toISOString(), items: await localList() }; }
async function validateBackup(backup) {
  const stringFields = ['id', 'colorName', 'colorCategory', 'hex', 'composition', 'labelNumber', 'brand', 'series', 'batch', 'yarnCount', 'ply', 'notes', 'photo', 'originalPhoto', 'labelPhoto', 'createdAt', 'updatedAt'];
  const validItem = item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || typeof item.id !== 'string' || !item.id.trim()) return false;
    if (stringFields.some(key => item[key] != null && typeof item[key] !== 'string')) return false;
    if (['count', 'remainingCount'].some(key => item[key] != null && (!Number.isInteger(item[key]) || item[key] < 0))) return false;
    if (item.count != null && item.remainingCount != null && item.remainingCount > item.count) return false;
    if (item.weight != null && (typeof item.weight !== 'number' || !Number.isFinite(item.weight) || item.weight < 0)) return false;
    if (item.locations != null && (!Array.isArray(item.locations) || item.locations.some(location => !location || typeof location !== 'object' || typeof location.box !== 'string' || (location.count != null && (!Number.isInteger(location.count) || location.count < 0))))) return false;
    if (Array.isArray(item.locations) && item.locations.length && item.remainingCount != null && item.locations.every(location => location.count != null) && item.locations.reduce((sum, location) => sum + location.count, 0) !== item.remainingCount) return false;
    return true;
  };
  if (backup?.format !== 'yarnvault' || backup.version !== 1 || !Array.isArray(backup.items) || backup.items.some(item => !validItem(item)) || new Set(backup.items.map(item => item.id)).size !== backup.items.length) throw new Error('备份格式无效');
  return backup.items;
}


// A 404 identifies the legacy static deployment; once this origin has been
// connected to the local computer, a network failure must never silently fall
// back to a different database.
let modePromise;
async function mode() {
  if (!modePromise) modePromise = (async () => {
    if (localStorage.getItem('yv-computer-mode') === '1') {
      const remote = await request('GET');
      const existing = await localList();
      const ids = new Set(existing.map(item => item.id));
      if (remote.items.some(item => ids.has(item.id))) throw new Error('手机和电脑存在相同库存 ID，请先核对并备份，避免覆盖');
      if (remote.items.length) await localSaveMany(remote.items);
      localStorage.removeItem('yv-computer-mode');
      localStorage.removeItem('yv-computer-key');
    }
    return 'legacy';
  })();
  modePromise = modePromise.catch(error => { modePromise = null; throw error; });
  return modePromise;
}
async function request(method, body, retry = true) {
  let key = localStorage.getItem('yv-computer-key');
  if (!key) { key = prompt('请输入电脑上 YarnVault 的访问码'); if (!key) throw new Error('需要访问码才能连接电脑库存'); }
  let response;
  try { response = await fetch('./api/state', {method, cache:'no-store', headers:{'X-YarnVault-Key':key,'Content-Type':'application/json'}, ...(body ? {body:JSON.stringify(body)} : {})}); }
  catch { throw new Error('无法连接电脑，修改尚未保存，请检查网络后重试'); }
  if (response.status === 401 || response.status === 403) { localStorage.removeItem('yv-computer-key'); if(retry) return request(method,body,false); throw new Error('访问码无效'); }
  if (response.status === 409) throw new Error('库存已在其他设备更新，请刷新后重试');
  if (!response.ok) throw new Error('电脑保存失败（HTTP '+response.status+'），请重试');
  localStorage.setItem('yv-computer-key',key);
  return response.json();
}
async function mutate(change) {
  const state=await request('GET');
  const value=change(state);
  if (value?.skip) return value.result;
  await request('PUT', state);
  return value?.result;
}
function addHistory(state, row) { state.history.push({...row,id:Math.max(0,...state.history.map(x=>Number(x.id)||0))+1}); }
export async function list() { return await mode()==='legacy' ? localList() : (await request('GET')).items; }
export async function listSummary() { return await mode()==='legacy' ? localListSummary() : (await request('GET')).items.map(({photo,originalPhoto,labelPhoto,...summary})=>summary); }
export async function getItem(id) { return await mode()==='legacy' ? localGetItem(id) : (await request('GET')).items.find(item=>item.id===id); }
export async function history() { return await mode()==='legacy' ? localHistory() : (await request('GET')).history.slice().reverse(); }
export async function save(item) { return (await saveMany([item]))[0]; }
export async function saveMany(items) {
  if (await mode()==='legacy') return localSaveMany(items);
  if (!Array.isArray(items)||!items.length) return [];
  return mutate(state=>{
    const records=items.map(item=>({...item,id:item.id||newId()}));
    if(new Set(records.map(x=>x.id)).size!==records.length) throw new Error('库存 ID 重复');
    const now=new Date().toISOString(), changes=[];
    const saved=records.map(item=>{const index=state.items.findIndex(x=>x.id===item.id);const before=index<0?null:state.items[index];const after={...item,createdAt:before?.createdAt||item.createdAt||now,updatedAt:now};if(index<0)state.items.push(after);else state.items[index]=after;changes.push({id:item.id,before,after});return after;});
    addHistory(state,{action:'save',at:now,changes});return {result:saved};
  });
}
export async function remove(id) {
  if(await mode()==='legacy') return localRemove(id);
  return mutate(state=>{const index=state.items.findIndex(x=>x.id===id);if(index<0)return {skip:true,result:false};const before=state.items.splice(index,1)[0];addHistory(state,{action:'remove',at:new Date().toISOString(),changes:[{id,before,after:null}]});return {result:true};});
}
export async function undo() {
  if(await mode()==='legacy') return localUndo();
  return mutate(state=>{const entry=state.history.slice().reverse().find(x=>!x.undone&&x.action!=='undo');if(!entry)return {skip:true,result:false};for(const change of entry.changes){const index=state.items.findIndex(x=>x.id===change.id);if(index>=0)state.items.splice(index,1);if(change.before)state.items.push(change.before);}entry.undone=true;addHistory(state,{action:'undo',at:new Date().toISOString(),target:entry.id,changes:entry.changes.map(x=>({id:x.id,before:x.after,after:x.before}))});return {result:true};});
}
export async function exportBackup() { return {format:'yarnvault',version:1,exportedAt:new Date().toISOString(),items:await list()}; }
export async function restoreBackup(backup) { return saveMany(await validateBackup(backup)); }
// Adds one record without a history entry, so restoring hundreds of photos
// does not duplicate each photo into the undo log.
export async function importItem(item) {
  const [record]=await validateBackup({format:'yarnvault',version:1,items:[item]});
  await mode();
  const db=await openDB(), tx=db.transaction('items','readwrite'), finished=done(tx), store=tx.objectStore('items');
  const exists=await result(store.getKey(record.id));
  if(!exists) store.add(record);
  await finished; return !exists;
}
export async function importMissing(backup) {
  const incoming=await validateBackup(backup);
  if(await mode()==='legacy') {
    const existing=await localList(); const ids=new Set(existing.map(item=>item.id));
    const fresh=incoming.filter(item=>!ids.has(item.id));
    if(fresh.length) await localSaveMany(fresh);
    return {added:fresh.length,skipped:incoming.length-fresh.length};
  }
  return mutate(state=>{
    const ids=new Set(state.items.map(x=>x.id));
    const fresh=incoming.filter(x=>!ids.has(x.id));
    if(!fresh.length)return {skip:true,result:{added:0,skipped:incoming.length}};
    const now=new Date().toISOString();
    for(const item of fresh)state.items.push(item);
    addHistory(state,{action:'save',at:now,changes:fresh.map(item=>({id:item.id,before:null,after:item}))});
    return {result:{added:fresh.length,skipped:incoming.length-fresh.length}};
  });
}
