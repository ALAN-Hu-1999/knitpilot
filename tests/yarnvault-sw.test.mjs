import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

for (const [file, obsolete, keep] of [
  ['sw.js', 'knitpilot-v1', 'yarnvault-v1'],
  ['yarnvault-sw.js', 'yarnvault-v0', 'knitpilot-v2'],
]) {
  test(`${file} activation preserves the other app's offline cache`, async () => {
    const handlers = {}, deleted = [];
    const self = { addEventListener: (type, fn) => { handlers[type] = fn; }, clients: { claim: async () => {} } };
    const caches = { keys: async () => [obsolete, keep, 'another-app'], delete: async key => deleted.push(key) };
    vm.runInNewContext(await readFile(file, 'utf8'), { self, caches, Promise });
    let promise;
    handlers.activate({ waitUntil: value => { promise = value; } });
    await promise;
    assert.deepEqual(deleted, [obsolete]);
  });
}
