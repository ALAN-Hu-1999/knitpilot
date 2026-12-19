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
