// Private, allowlisted LAN server. No API is added to the public tunnel server.
import { createServer as httpServer } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, appendFile, rename, copyFile, readdir, unlink, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const files = new Map(Object.entries({
  '/': ['yarnvault.html','text/html; charset=utf-8'], '/yarnvault.html':['yarnvault.html','text/html; charset=utf-8'],
  '/yarnvault.webmanifest':['yarnvault.webmanifest','application/manifest+json'], '/yarnvault-sw.js':['yarnvault-sw.js','text/javascript; charset=utf-8'],
  '/css/yarnvault.css':['css/yarnvault.css','text/css; charset=utf-8'], '/js/yarnvault-ui.js':['js/yarnvault-ui.js','text/javascript; charset=utf-8'],
  '/js/yarnvault-recovery.js':['js/yarnvault-recovery.js','text/javascript; charset=utf-8'],
  '/js/yarnvault-store.js':['js/yarnvault-store.js','text/javascript; charset=utf-8'], '/js/yarn-intake.js':['js/yarn-intake.js','text/javascript; charset=utf-8'],
  '/icons/icon-192.png':['icons/icon-192.png','image/png'], '/icons/icon-512.png':['icons/icon-512.png','image/png'], '/icons/apple-touch-icon.png':['icons/apple-touch-icon.png','image/png'],
  '/yarnvault-local-ca.cer':['knitpilot-local-ca.cer','application/x-x509-ca-cert'],
}));
const limit = 512 * 1024 * 1024;
const json = (res, status, value) => { res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}); res.end(JSON.stringify(value)); };
export async function createYarnVaultServer({dataDir, tls} = {}) {
  if (!dataDir) throw new Error('dataDir required');
  await mkdir(dataDir, {recursive:true});
  const statePath = join(dataDir, 'inventory.json'), keyPath = join(dataDir,'access-key.txt'), backupDir = join(dataDir,'backups');
  let key;
  try { key = (await readFile(keyPath,'utf8')).trim(); } catch (e) { if(e.code!=='ENOENT') throw e; key=randomBytes(24).toString('base64url'); await writeFile(keyPath,key+'\n',{flag:'wx',mode:0o600}); }
  if (!key) throw new Error('Empty access key');
  async function readState() {
    try { const state=JSON.parse(await readFile(statePath,'utf8')); if (!Number.isSafeInteger(state.revision)||!Array.isArray(state.items)||!Array.isArray(state.history)) throw new Error('Invalid inventory file'); return state; }
    catch(e) { if (e.code==='ENOENT') return {revision:0,items:[],history:[]}; throw e; }
  }
  async function persist(state, previous) {
    await mkdir(backupDir,{recursive:true});
    if (previous.revision > 0) {
      const day = new Date().toISOString().slice(0,10), backup=join(backupDir,`${day}.json`);
      try { await copyFile(statePath,backup,1); } catch(e) { if(e.code!=='EEXIST') throw e; }
      const names=(await readdir(backupDir)).filter(n=>/^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort();
      for(const name of names.slice(0,-14)) await unlink(join(backupDir,name));
    } else {
      // The very first save also gets an automatic snapshot.
      const backup=join(backupDir,`${new Date().toISOString().slice(0,10)}.json`);
      try { await writeFile(backup,JSON.stringify(state),{flag:'wx',mode:0o600}); } catch(e) { if(e.code!=='EEXIST') throw e; }
    }
    const tmp=join(dataDir,`inventory-${randomBytes(8).toString('hex')}.tmp`);
    try { await writeFile(tmp,JSON.stringify(state),{mode:0o600,flag:'wx'}); await rename(tmp,statePath); }
    finally { await unlink(tmp).catch(()=>{}); }
  }
  let queue=Promise.resolve();
  // Recovery is intentionally separate from the computer inventory. A partial
  // transfer never modifies inventory.json or replaces an existing backup.
  const recoveryDir=join(dataDir,'recovery'), sessions=new Map(), parsed=new Map();
  async function recoveryFile(name) {
    const path=join(recoveryDir,name), {mtimeMs}=await stat(path), cached=parsed.get(name);
    if(cached?.mtimeMs===mtimeMs) return cached.backup;
    const backup=JSON.parse(await readFile(path,'utf8'));
    if(backup?.format!=='yarnvault' || backup.version!==1 || !Array.isArray(backup.items)) throw Object.assign(new Error('invalid backup'),{status:422});
    parsed.set(name,{mtimeMs,backup}); return backup;
  }
  async function readBody(req, max) {
    let size=0; const chunks=[];
    for await(const chunk of req) { size+=chunk.length; if(size>max) throw Object.assign(new Error('request too large'),{status:413}); chunks.push(chunk); }
    return Buffer.concat(chunks).toString('utf8');
  }
  async function handler(req,res) {
    try {
      const pathname=new URL(req.url,'http://localhost').pathname;
      const fileMatch=/^\/api\/recovery\/files(?:\/([\w.-]+\.json)\/(\d+))?$/.exec(pathname);
      if(pathname==='/api/state' || pathname==='/api/recovery/start' || fileMatch || /^\/api\/recovery\/[a-f0-9]{32}\/(item|finish)$/.test(pathname)) {
        const origin=req.headers.origin;
        const expected=`${tls?'https':'http'}://${req.headers.host}`;
        if(origin && origin!==expected) return json(res,403,{error:'origin forbidden'});
        const provided=Buffer.from(String(req.headers['x-yarnvault-key']||'')), correct=Buffer.from(key);
        if(provided.length!==correct.length || !timingSafeEqual(provided,correct)) return json(res,401,{error:'authentication required'});
        if(fileMatch) {
          if(req.method!=='GET') return json(res,405,{error:'method not allowed'});
          if(!fileMatch[1]) {
            const names=(await readdir(recoveryDir).catch(e=>{if(e.code==='ENOENT')return [];throw e;})).filter(n=>n.endsWith('.json'));
            const files=[];
            for(const name of names) { try { const backup=await recoveryFile(name); files.push({name,count:backup.items.length,exportedAt:backup.exportedAt||null}); } catch {} }
            files.sort((a,b)=>String(b.exportedAt).localeCompare(String(a.exportedAt)));
            return json(res,200,{files});
          }
          let backup; try {backup=await recoveryFile(fileMatch[1])} catch(e) {if(e.code==='ENOENT')return json(res,404,{error:'backup not found'});throw e;}
          const item=backup.items[Number(fileMatch[2])];
          return item ? json(res,200,item) : json(res,404,{error:'item not found'});
        }
        if(pathname.startsWith('/api/recovery/')) {
          if(req.method!=='POST') return json(res,405,{error:'method not allowed'});
          if(pathname==='/api/recovery/start') {
            await mkdir(recoveryDir,{recursive:true});
            const id=randomBytes(16).toString('hex'), partial=join(recoveryDir,`yarnvault-${id}.partial`);
            const prefix=JSON.stringify({format:'yarnvault',version:1,exportedAt:new Date().toISOString()}).slice(0,-1)+',"items":[';
            await writeFile(partial,prefix,{flag:'wx',mode:0o600});
            sessions.set(id,{partial,count:0,busy:false,ids:new Set()});
            return json(res,200,{id});
          }
          const [, , ,id,action]=pathname.split('/'), session=sessions.get(id);
          if(!session) return json(res,404,{error:'recovery session not found'});
          if(session.busy) return json(res,409,{error:'recovery session busy'});
          session.busy=true;
          try {
            if(action==='item') {
              const raw=await readBody(req,128*1024*1024); let item;
              try {item=JSON.parse(raw)} catch {return json(res,400,{error:'invalid item'})}
              if(!item || typeof item!=='object' || Array.isArray(item) || typeof item.id!=='string' || !item.id) return json(res,400,{error:'invalid item'});
              if(session.ids.has(item.id)) return json(res,409,{error:'duplicate item'});
              await appendFile(session.partial,(session.count?',':'')+raw,{encoding:'utf8'}); session.ids.add(item.id); session.count++;
              return json(res,200,{count:session.count});
            }
            let body; try {body=JSON.parse(await readBody(req,4096))} catch {return json(res,400,{error:'invalid count'})}
            if(!Number.isSafeInteger(body?.count) || body.count!==session.count) return json(res,409,{error:'count mismatch',count:session.count});
            await appendFile(session.partial,']}',{encoding:'utf8'});
            const name=`yarnvault-${id}.json`; await rename(session.partial,join(recoveryDir,name)); sessions.delete(id);
            return json(res,200,{count:body.count,name});
          } finally {session.busy=false;}
        }
        if(req.method==='GET') return json(res,200,await readState());
        if(req.method!=='PUT') return json(res,405,{error:'method not allowed'});
        let size=0,chunks=[];
        for await(const chunk of req) { size+=chunk.length; if(size>limit) return json(res,413,{error:'payload too large'}); chunks.push(chunk); }
        let incoming; try {incoming=JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {return json(res,400,{error:'invalid JSON'});}
        if(!incoming || !Number.isSafeInteger(incoming.revision) || incoming.revision<0 || !Array.isArray(incoming.items) || !Array.isArray(incoming.history)) return json(res,400,{error:'invalid state'});
        const operation=queue.then(async()=>{const previous=await readState(); if(previous.revision!==incoming.revision) return {conflict:true,revision:previous.revision}; const state={revision:previous.revision+1,items:incoming.items,history:incoming.history}; await persist(state,previous); return {revision:state.revision};});
        queue=operation.catch(()=>{});
        const result=await operation; return json(res,result.conflict?409:200,result);
      }
      const entry=files.get(pathname); if(!entry||!['GET','HEAD'].includes(req.method)) return json(res,404,{error:'not found'});
      const data=await readFile(join(root,entry[0])); res.writeHead(200,{'Content-Type':entry[1],'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Service-Worker-Allowed':'/'}); res.end(req.method==='HEAD'?undefined:data);
    } catch(err) { console.error('YarnVault server error:',err.message); if(!res.headersSent) json(res,err.status||500,{error:err.status===413?'request too large':'server error'}); else res.end(); }
  }
  return {server:tls?httpsServer(tls,handler):httpServer(handler),keyPath};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const base=process.env.LOCALAPPDATA || process.env.APPDATA;
  if(!base) throw new Error('LOCALAPPDATA not set');
  const certDir=join(base,'KnitPilot','tls');
  const tls={key:await readFile(join(certDir,'server.key')),cert:await readFile(join(certDir,'server.crt'))};
  const {server,keyPath}=await createYarnVaultServer({dataDir:process.env.YARNVAULT_DATA_DIR || join(base,'YarnVault'),tls});
  server.listen(Number(process.env.YARNVAULT_LOCAL_PORT||4444),'0.0.0.0',()=>console.log(`YarnVault HTTPS listening on port ${process.env.YARNVAULT_LOCAL_PORT||4444}; access key file: ${keyPath}`));
}
