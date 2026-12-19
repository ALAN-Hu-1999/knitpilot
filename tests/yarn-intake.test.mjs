import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeYarnPhoto, classifyColor, rgbHex } from '../js/yarn-intake.js';

test('classifies approximate colors and formats hex', () => {
  assert.equal(classifyColor(20, 80, 200), '蓝色');
  assert.equal(classifyColor(245, 245, 245), '白色及米色');
  assert.equal(classifyColor(30, 30, 30), '灰色及黑色');
  assert.equal(rgbHex(1, 16, 255), '#0110ff');
});

test('tile failures are reported and no-service fallback does not classify the floor', async () => {
  const old = { FileReader:globalThis.FileReader, Image:globalThis.Image, document:globalThis.document, fetch:globalThis.fetch };
  try {
    globalThis.FileReader=class {readAsDataURL(){this.result='data:image/jpeg;base64,AA==';this.onload()}};
    globalThis.Image=class {naturalWidth=1314;naturalHeight=1644;set src(v){this.onload()}};
    globalThis.document={createElement:()=>({width:0,height:0,getContext:()=>({drawImage(){},getImageData:()=>({data:new Uint8ClampedArray([150,90,40,255])})}),toDataURL:()=> 'data:image/jpeg;base64,crop'})};
    const manual=await analyzeYarnPhoto({type:'image/jpeg'},{});
    assert.equal(manual.drafts[0].colorFamily,''); assert.equal(manual.drafts[0].hex,'');
    let calls=0;
    globalThis.fetch=async()=>{calls++; if(calls===2) return {ok:false,status:500}; return {ok:true,json:async()=>({choices:[{message:{content:JSON.stringify({items:[{box:[100,100,100,100]}]})}}]})}};
    const result=await analyzeYarnPhoto({type:'image/jpeg'},{endpoint:'https://example.test',apiKey:'test',model:'vision',tiles:2});
    assert.equal(calls,4); assert.equal(result.drafts.length,3); assert.match(result.warnings.join(' '),/1 个区域识别失败/);
  } finally { Object.assign(globalThis,old); }
});

test('requires label text before accepting model-provided fiber and crops each item', async () => {
  const old = { FileReader: globalThis.FileReader, Image: globalThis.Image, document: globalThis.document, fetch: globalThis.fetch };
  try {
    globalThis.FileReader = class { readAsDataURL() { this.result = 'data:image/jpeg;base64,AA=='; this.onload(); } };
    globalThis.Image = class { naturalWidth = 100; naturalHeight = 100; set src(value) { this.onload(); } };
    globalThis.document = { createElement: () => ({ width: 0, height: 0, getContext: () => ({ drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray([20, 80, 200, 255]) }) }), toDataURL: () => 'data:image/jpeg;base64,crop' }) };
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({ items: [
      { box: [0, 0, 500, 1000], fiber: '100% 羊绒', labelText: '' },
      { box: [500, 0, 500, 1000], fiber: '100% 棉', labelText: '100% 棉' },
      { box: [0, 0, 100, 100], fiber: '100% 羊绒', labelText: '品牌 ABC' },
    ] }) } }] }) });
    const result = await analyzeYarnPhoto({ type: 'image/jpeg' }, { endpoint: 'https://example.test/chat/completions', apiKey: 'test', model: 'vision' });
    assert.equal(result.drafts.length, 3);
    assert.equal(result.drafts[0].fiber, '');
    assert.equal(result.drafts[1].fiber, '100% 棉');
    assert.equal(result.drafts[2].fiber, '');
    assert.equal(result.drafts[0].photo, 'data:image/jpeg;base64,crop');
    assert.equal(result.drafts[0].colorFamily, '蓝色');
  } finally { Object.assign(globalThis, old); }
});

 test('label close-up requires a service and only proposes fiber backed by transcription', async () => {
  const { analyzeLabelPhoto } = await import('../js/yarn-intake.js');
  await assert.rejects(() => analyzeLabelPhoto({ type:'image/jpeg' }, {}), /配置/);
  const old = { FileReader: globalThis.FileReader, Image: globalThis.Image, document: globalThis.document, fetch: globalThis.fetch };
  try {
    globalThis.FileReader = class { readAsDataURL() { this.result='data:image/jpeg;base64,label'; this.onload(); } };
    globalThis.Image = class { naturalWidth=100; naturalHeight=100; set src(value) { this.onload(); } };
    globalThis.document = { createElement: () => ({width:0,height:0,getContext:()=>({drawImage(){}}),toDataURL:()=> 'data:image/jpeg;base64,crop'}) };
    let item={labelText:'ACME 100% cotton',brand:'ACME',fiber:'100% 羊绒',labelNumber:'28'};
    globalThis.fetch = async () => ({ok:true,json:async()=>({choices:[{message:{content:JSON.stringify(item)}}]})});
    const options={endpoint:'https://example.test/chat/completions',apiKey:'test',model:'vision'};
    let result=await analyzeLabelPhoto({type:'image/jpeg'},options);
    assert.equal(result.brand,'ACME'); assert.equal(result.composition,''); assert.equal(result.labelPhoto,'data:image/jpeg;base64,label');
    item={labelText:'100% 棉',fiber:'100% 棉',brand:'ACME'};
    result=await analyzeLabelPhoto({type:'image/jpeg'},options);
    assert.equal(result.composition,'100% 棉');
    item={labelText:'',fiber:'100% 棉',brand:'ACME'};
    result=await analyzeLabelPhoto({type:'image/jpeg'},options);
    assert.equal(result.composition,''); assert.equal(result.brand,'');
  } finally { Object.assign(globalThis,old); }
});
