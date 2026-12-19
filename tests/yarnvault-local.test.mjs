import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createYarnVaultServer } from '../tools/yarnvault-local.mjs';

test('local server authenticates, preserves changes, rejects stale writes and creates backup', async () => {
  const dir=await mkdtemp(join(tmpdir(),'yarnvault-local-test-'));
  const {server,keyPath}=await createYarnVaultServer({dataDir:dir});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`, key=(await readFile(keyPath,'utf8')).trim();
  const headers={'X-YarnVault-Key':key,'Content-Type':'application/json'};
  try {
    assert.equal((await fetch(base+'/api/state')).status,401);
    assert.equal((await fetch(base+'/api/state',{headers:{...headers,Origin:'https://attacker.example'}})).status,403);
    assert.equal((await fetch(base+'/.git/config')).status,404);
    assert.deepEqual(await (await fetch(base+'/api/state',{headers})).json(),{revision:0,items:[],history:[]});
    const save=async revision=>fetch(base+'/api/state',{method:'PUT',headers,body:JSON.stringify({revision,items:[{id:'one',photo:'data:image/png;base64,AA=='}],history:[]})});
    assert.equal((await save(0)).status,200);
    assert.equal((await save(0)).status,409);
    assert.equal((await save(1)).status,200);
    assert.equal((await (await fetch(base+'/api/state',{headers})).json()).items[0].id,'one');
    assert.equal((await readdir(join(dir,'backups'))).length,1);
    const competing=await Promise.all([save(2),save(2)]);
    assert.deepEqual(competing.map(response=>response.status).sort(),[200,409]);
    assert.equal(JSON.parse(await readFile(join(dir,'inventory.json'),'utf8')).revision,3);
  } finally { await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
});

test('recovery transfers individual records to a separate complete JSON backup', async () => {
  const dir=await mkdtemp(join(tmpdir(),'yarnvault-recovery-test-'));
  const {server,keyPath}=await createYarnVaultServer({dataDir:dir});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base=`http://127.0.0.1:${server.address().port}`, key=(await readFile(keyPath,'utf8')).trim();
  const headers={'X-YarnVault-Key':key,'Content-Type':'application/json'};
  const post=(path,body,extra={})=>fetch(base+path,{method:'POST',headers:{...headers,...extra},...(body===undefined?{}:{body:JSON.stringify(body)})});
  try {
    assert.equal((await fetch(base+'/api/recovery/start',{method:'POST'})).status,401);
    assert.equal((await post('/api/recovery/start',undefined,{Origin:'https://attacker.example'})).status,403);
    const {id}=await (await post('/api/recovery/start')).json();
    assert.equal((await post(`/api/recovery/${id}/item`,{id:'one',photo:'data:image/png;base64,AA=='})).status,200);
    assert.equal((await post(`/api/recovery/${id}/item`,{id:'one'})).status,409);
    assert.equal((await post(`/api/recovery/${id}/item`,{id:'two',composition:'棉'})).status,200);
    assert.equal((await post(`/api/recovery/${id}/finish`,{count:1})).status,409);
    assert.deepEqual((await readdir(join(dir,'recovery'))).map(x=>x.endsWith('.partial')),[true]);
    const response=await post(`/api/recovery/${id}/finish`,{count:2}); assert.equal(response.status,200);
    const {name,count}=await response.json(); assert.equal(count,2);
    const backup=JSON.parse(await readFile(join(dir,'recovery',name),'utf8'));
    assert.equal(backup.format,'yarnvault'); assert.equal(backup.version,1);
    assert.deepEqual(backup.items.map(x=>x.id),['one','two']);
    assert.equal(backup.items[0].photo,'data:image/png;base64,AA==');
    assert.deepEqual(await (await fetch(base+'/api/state',{headers})).json(),{revision:0,items:[],history:[]});
    assert.equal((await post(`/api/recovery/${id}/item`,{id:'late'})).status,404);
    assert.equal((await fetch(base+'/api/recovery/files')).status,401);
    const {files}=await (await fetch(base+'/api/recovery/files',{headers})).json();
    assert.deepEqual(files.map(f=>[f.name,f.count]),[[name,2]]);
    assert.equal((await (await fetch(`${base}/api/recovery/files/${name}/1`,{headers})).json()).id,'two');
    assert.equal((await fetch(`${base}/api/recovery/files/${name}/2`,{headers})).status,404);
    assert.equal((await fetch(`${base}/api/recovery/files/missing.json/0`,{headers})).status,404);
  } finally { await new Promise(resolve=>server.close(resolve)); await rm(dir,{recursive:true,force:true}); }
});
