import * as store from './yarnvault-store.js';
import { analyzeYarnPhoto, analyzeLabelPhoto, readPhoto, draftFromRegion } from './yarn-intake.js';
import { backupToComputer, restoreFromComputer } from './yarnvault-recovery.js';

const $ = s => document.querySelector(s);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let items = [], view = 'gallery', drafts = [], ai = { endpoint:'', apiKey:'', model:'' };
let filtersOpen = false;
let galleryPage = 0, renderVersion = 0;
const PAGE_SIZE = 12;
const categories = ['白色及米色','灰色及黑色','棕色','红色','粉色','橙色','黄色','绿色','蓝色','紫色','混色','待确认'];
const options = (arr, val) => arr.map(x => `<option ${x === val ? 'selected' : ''}>${esc(x)}</option>`).join('');
const number = x => Number.isFinite(Number(x)) ? Number(x) : 0;
const boxesOf = x => (x.locations || []).filter(l => l.box).map(l => `${l.box}${l.count != null ? ` · ${l.count}筒` : ''}`).join(' / ') || '箱号待确认';
const photo = (x, cls='card-photo') => x ? `<img class="${cls}" src="${esc(x)}" alt="毛线实物照片">` : `<div class="${cls} photo-placeholder">✳</div>`;
function toast(message) { const el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 3000); }
function showDialog(title, body, eyebrow='YARNVAULT') { $('#dialogTitle').textContent = title; $('#dialogEyebrow').textContent = eyebrow; $('#dialogBody').innerHTML = body; if (!$('#dialog').open) $('#dialog').showModal(); }
function closeDialog() { $('#dialog').close(); }
function failure(error) { console.error(error); toast(`操作失败：${error.message || error}`); }
async function refresh() { items = await store.listSummary(); render(); }
function hue(hex) { const m = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex || ''); if (!m) return 999; let [r,g,b] = m.slice(1).map(x => parseInt(x,16)/255); const max=Math.max(r,g,b), min=Math.min(r,g,b), d=max-min; if (!d) return -1; return ((max===r?(g-b)/d:max===g?(b-r)/d+2:(r-g)/d+4)*60+360)%360; }
function fiberMatches(value, fiber) {
  const comp=(value||'').toLowerCase(); if(!fiber)return true;
  if(fiber==='未知')return !comp || /^(未知|待确认)$/.test(comp);
  const aliases={'羊绒':['羊绒','cashmere'],'羊毛':['羊毛','wool'],'美利奴羊毛':['美利奴','merino'],'马海毛':['马海','mohair'],'羊驼毛':['羊驼','alpaca'],'棉':['棉','cotton'],'亚麻':['亚麻','linen','flax'],'蚕丝':['蚕丝','真丝','silk'],'化学纤维':['化纤','涤纶','腈纶','锦纶','聚酯','nylon','polyester','acrylic']};
  if(fiber==='混纺') return /混纺|blend/.test(comp) || Object.entries(aliases).filter(([name,words])=>name!=='美利奴羊毛' && words.some(word=>comp.includes(word))).length>1;
  return (aliases[fiber]||[fiber.toLowerCase()]).some(word=>comp.includes(word));
}
function render() {
  const version = ++renderVersion;
  $('#statTypes').innerHTML = `${items.length} <small>种</small>`;
  const total = items.reduce((sum,x) => sum + number(x.remainingCount),0); $('#statCount').innerHTML = `${total} <small>筒</small>`; $('#heroCount').textContent = total;
  const boxes = [...new Set(items.flatMap(x => (x.locations || []).map(l => l.box)).filter(Boolean))].sort(); $('#statBoxes').innerHTML = `${boxes.length} <small>个</small>`;
  const selectedBox = $('#boxFilter').value; $('#boxFilter').innerHTML = '<option value="">全部箱子</option>' + options(boxes,selectedBox); $('#boxFilter').value = boxes.includes(selectedBox) ? selectedBox : '';
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('active',b.dataset.view===view));
  $('.search-row').hidden = view !== 'gallery'; $('#filters').hidden = view !== 'gallery' || !filtersOpen;
  if (view === 'boxes') { $('#sectionTitle').innerHTML = '收纳箱 <span>'+boxes.length+'</span>'; $('#content').innerHTML = boxes.length ? `<div class="boxes">${boxes.map(box=>{const matching=items.filter(x => (x.locations||[]).some(l=>l.box===box));return `<button class="box-card" data-box="${esc(box)}"><strong>${esc(box)}</strong><p>${matching.length} 种毛线 · 查看箱内库存 →</p></button>`}).join('')}</div>` : '<div class="empty"><div class="empty-icon">▣</div><h3>还没有收纳箱</h3><p>入库时填写箱号，就能在这里找到它。</p></div>'; return; }
  if (view === 'history') { $('#sectionTitle').innerHTML = '修改记录'; $('#content').innerHTML = '<p class="hint">正在读取记录…</p>'; store.history().then(rows=>{if(view!=='history')return; $('#content').innerHTML = `<div class="actions"><button class="secondary" id="undo">↶ 撤销上一次操作</button></div>` + (rows.length ? rows.map(row=>`<div class="history-row">${row.action==='undo'?'撤销操作':row.action==='remove'?'删除毛线':'保存毛线'} · ${row.changes?.length || 0} 条${row.undone?'（已撤销）':''}<small>${esc(new Date(row.at).toLocaleString('zh-CN'))}</small></div>`).join('') : '<div class="empty"><h3>暂无修改记录</h3></div>'); $('#undo').onclick=undo;}).catch(failure); return; }
  $('#sectionTitle').innerHTML = '我的色卡墙 <span id="resultCount"></span>';
  const q=$('#search').value.trim().toLowerCase(), color=$('#colorFilter').value, fiber=$('#fiberFilter').value, box=$('#boxFilter').value;
  let found=items.filter(x=>{const hay=[x.colorName,x.colorCategory,x.composition,x.brand,x.series,x.labelNumber,x.notes,boxesOf(x)].join(' ').toLowerCase(); return (!q||hay.includes(q))&&(!color||x.colorCategory===color)&&fiberMatches(x.composition,fiber)&&(!box||(x.locations||[]).some(l=>l.box===box));});
  found.sort((a,b)=>$('#sort').value==='new'?(b.createdAt||'').localeCompare(a.createdAt||''):$('#sort').value==='name'?(a.colorName||'').localeCompare(b.colorName||'','zh-CN'):hue(a.hex)-hue(b.hex)); $('#resultCount').textContent=found.length;
  galleryPage=Math.min(galleryPage,Math.max(0,Math.ceil(found.length/PAGE_SIZE)-1));
  const visible=found.slice(galleryPage*PAGE_SIZE,(galleryPage+1)*PAGE_SIZE);
  $('#content').innerHTML=found.length?`<div class="actions" style="margin:0 0 18px"><button class="secondary" id="bulkEdit">批量修改当前 ${found.length} 条筛选结果</button></div><div class="gallery">${visible.map(x=>`<button class="card" data-id="${esc(x.id)}"><div class="card-photo photo-placeholder">✳</div><div class="card-top"><h3>${esc(x.colorName||'颜色待确认')}</h3><span class="count">${number(x.remainingCount)} 筒</span></div><p>${esc(x.composition||'成分待确认')}${x.weight!==''&&x.weight!=null?` · ${esc(x.weight)} g`:''}</p><span class="box">⌂ ${esc(boxesOf(x))}</span></button>`).join('')}</div>${found.length>PAGE_SIZE?`<div class="actions"><button class="secondary" id="prevPage" ${galleryPage===0?'disabled':''}>上一页</button><span>${galleryPage+1} / ${Math.ceil(found.length/PAGE_SIZE)}</span><button class="secondary" id="nextPage" ${(galleryPage+1)*PAGE_SIZE>=found.length?'disabled':''}>下一页</button></div>`:''}`:`<div class="empty"><div class="empty-icon">✳</div><h3>${items.length?'没有找到匹配的毛线':'为你的毛线建立档案'}</h3><p>${items.length?'试试调整搜索或筛选条件。':'拍一张照片，记录颜色、成分和它的箱号。<br>你的色卡墙会从这里慢慢生长。'}</p>${items.length?'':'<button class="secondary" id="emptyAdd">＋ 拍照入库</button>'}</div>`;
  (async()=>{for(const item of visible){if(version!==renderVersion)return;const full=await store.getItem(item.id);if(version!==renderVersion)return;const card=[...document.querySelectorAll('.card')].find(el=>el.dataset.id===item.id);if(card && full?.photo)card.firstElementChild.outerHTML=photo(full.photo);}})().catch(failure);
  $('#prevPage')?.addEventListener('click',()=>{galleryPage--;render();});
  $('#nextPage')?.addEventListener('click',()=>{galleryPage++;render();});
  $('#bulkEdit')?.addEventListener('click',()=>bulkEdit(found));
  $('#emptyAdd')?.addEventListener('click', intake);
}
function bulkEdit(found) {
  showDialog('批量修改',`<p class="notice">将修改当前筛选出的 ${found.length} 条毛线。只修改填写的字段；填写箱号会把每条毛线的全部剩余筒数移到该箱，覆盖原有分箱。保存后可一次撤销。</p><form id="bulkForm"><div class="form-grid">${field('箱号（留空则不修改）','box')}${field('支数（留空则不修改）','yarnCount')}${field('成分及比例（留空则不修改）','composition')}</div><div class="actions"><button class="primary" type="submit">保存 ${found.length} 条修改</button></div></form>`);
  $('#bulkForm').onsubmit=async e=>{e.preventDefault();const form=e.currentTarget, button=form.querySelector('button');const box=form.elements.box.value.trim().toUpperCase(), yarnCount=form.elements.yarnCount.value.trim(), composition=form.elements.composition.value.trim();if(!box&&!yarnCount&&!composition){toast('请至少填写一个字段');return;} if(box&&/[,，]/.test(box)){toast('批量移动请填写一个箱号');return;} if(!confirm(`确认修改当前筛选的 ${found.length} 条毛线？${box?'所有剩余筒数将移动至 '+box+'。':''}`))return;button.disabled=true;try{const full=[];for(const item of found){const record=await store.getItem(item.id);if(!record)throw Error('部分毛线记录已不存在，请刷新后重试');full.push(record)}await store.saveMany(full.map(x=>({...x,...(box?{locations:[{box,count:x.remainingCount}]}:{}),...(yarnCount?{yarnCount}:{}),...(composition?{composition}:{})})));closeDialog();await refresh();toast('批量修改已保存，可在修改记录中撤销');}catch(err){failure(err)}finally{button.disabled=false}};
}
async function undo(){ try { toast(await store.undo()?'已撤销上一次操作':'没有可撤销的操作'); await refresh(); } catch(e){failure(e);} }
function field(label,name,value='',type='text',extra=''){return `<label class="field ${extra}">${label}<input name="${name}" type="${type}" value="${esc(value)}" ${type==='number'?'min="0" step="any"':''}></label>`;}
function editorFields(x={}, prefix='') { return `<div class="form-grid">${field('颜色名称','colorName',x.colorName)}<label class="field">颜色分类<select name="colorCategory">${options(categories,x.colorCategory||'待确认')}</select></label>${field('近似颜色 HEX','hex',x.hex||'#b5b5aa','color')}${field('成分及比例','composition',x.composition)}${field('标签编号','labelNumber',x.labelNumber)}${field('品牌','brand',x.brand)}${field('产品系列','series',x.series)}${field('批次','batch',x.batch)}${field('支数','yarnCount',x.yarnCount)}${field('股数','ply',x.ply)}${field('总筒数','count',x.count??1,'number')}${field('剩余筒数','remainingCount',x.remainingCount??1,'number')}${field('剩余净重量（克）','weight',x.weight??'','number')}${field('箱号（多个用逗号分隔）','box', (x.locations||[]).map(l=>l.box).join(', '))}${field('各箱筒数（与箱号顺序一致）','boxCounts',(x.locations||[]).map(l=>l.count??'').join(', '))}<label class="field full">备注<textarea name="notes">${esc(x.notes||'')}</textarea></label></div>`; }
function formItem(form, base={}) { const d=new FormData(form); const get=k=>String(d.get(k)||'').trim(); const count=Number(get('count')), remainingCount=Number(get('remainingCount')); if(get('count')===''||get('remainingCount')===''||!Number.isInteger(count)||!Number.isInteger(remainingCount)||count<0||remainingCount<0||remainingCount>count) throw Error('请填写有效筒数，剩余筒数不能超过总筒数'); const names=get('box').split(/[,，]/).map(s=>s.trim().toUpperCase()).filter(Boolean); const counts=get('boxCounts').split(/[,，]/).map(s=>s.trim()); if((names.length>1 && counts.length!==names.length)||counts.some(x=>x!==''&&(!Number.isInteger(Number(x))||Number(x)<0))||(names.length>1&&counts.some(x=>x===''))) throw Error('多个箱号请分别填写各箱筒数'); if(get('weight')!==''&&(!Number.isFinite(Number(get('weight')))||Number(get('weight'))<0)) throw Error('\u8bf7\u586b\u5199\u6709\u6548\u7684\u975e\u8d1f\u91cd\u91cf'); const locations=names.map((box,i)=>({box,count:names.length===1 && !counts[i]?remainingCount:Number(counts[i])})); if(locations.length && locations.reduce((n,l)=>n+l.count,0)!==remainingCount) throw Error('各箱筒数之和须等于剩余筒数'); return {...base,...(form._labelMetadata||{}),colorName:get('colorName'),colorCategory:get('colorCategory'),hex:get('hex'),composition:get('composition'),labelNumber:get('labelNumber'),brand:get('brand'),series:get('series'),batch:get('batch'),yarnCount:get('yarnCount'),ply:get('ply'),count,remainingCount,weight:get('weight')===''?null:Number(get('weight')),locations,notes:get('notes')}; }
async function detail(id) {
  const x=await store.getItem(id); if(!x)return;
  showDialog(x.colorName||'毛线详情',`<div id="detailPhoto">${photo(x.photo,'preview')}</div><p class="notice">库存 ID：${esc(x.id)}<br>存放位置：${esc(boxesOf(x))}</p><form id="editForm"><div class="photo-replace"><p class="hint">更换毛线实物照片，保存后更新色卡。</p><label class="field">从相册选择<input type="file" name="yarnPhoto" accept="image/*"></label><label class="field">拍摄新照片<input type="file" name="yarnCamera" accept="image/*" capture="environment"></label></div>${editorFields(x)}<label class="field full" style="margin-top:15px">补充原始标签照片<input type="file" name="labelFile" accept="image/*" capture="environment"></label>${x.labelPhoto?`<p class="hint">原始标签照片</p><img class="detail-label" src="${esc(x.labelPhoto)}" alt="原始标签照片">`:''}<div class="actions"><button type="submit" class="primary">保存修改</button><button type="button" class="danger" id="deleteItem">删除</button></div></form>`,'YARN DETAILS');
  const form=$('#editForm');
  for (const input of [form.elements.yarnPhoto, form.elements.yarnCamera]) input.addEventListener('change', async () => {
    const file=input.files[0]; if (!file) return;
    form._photoFile=file;
    try {
      const data=await readPhoto(file);
      if (!form.isConnected || form._photoFile!==file) return;
      $('#detailPhoto').innerHTML=photo(data,'preview');
    } catch (err) { if(form._photoFile===file)form._photoFile=null; input.value=''; failure(err); }
  });
  form.insertAdjacentHTML('beforeend', labelRecognitionMarkup()); bindLabelRecognition(form, x);
  form.onsubmit=async e=>{e.preventDefault();const button=form.querySelector('[type=submit]');button.disabled=true;try{const update=formItem(form,x); if(form._photoFile)update.photo=await readPhoto(form._photoFile); const f=form.elements.labelFile.files[0];if(f)update.labelPhoto=await readPhoto(f);await store.save(update);closeDialog();await refresh();toast('已保存，可以在修改记录中撤销');}catch(err){failure(err)}finally{button.disabled=false}};
  $('#deleteItem').onclick=async()=>{if(!confirm('删除这条毛线记录？之后可在修改记录中撤销。'))return;try{await store.remove(id);closeDialog();await refresh();toast('已删除，可以撤销');}catch(e){failure(e)}};
}


const labelFields = {labelNumber:'标签编号',brand:'品牌',series:'产品系列',composition:'成分及比例',yarnCount:'支数',ply:'股数',batch:'批次',spec:'其他规格'};
function labelRecognitionMarkup() {
  return `<div class="label-recognition"><p class="hint">标签特写将发送至已配置的识别服务；请核对结果并选择应用。</p><button type="button" class="secondary recognize-label">识别标签特写</button><div class="label-results" aria-live="polite"></div></div>`;
}
function bindLabelRecognition(form, record) {
  const button=form.querySelector('.recognize-label'), results=form.querySelector('.label-results');
  button.onclick=async()=>{
    const file=form.elements.labelFile.files[0];
    if (!file) { results.textContent='请先选择标签特写照片。'; return; }
    button.disabled=true; results.textContent='正在识别标签，请稍候…';
    try {
      const suggestion=await analyzeLabelPhoto(file,ai);
      if (!form.isConnected) return;
      const values=Object.entries(labelFields).filter(([key])=>suggestion[key]);
      results.innerHTML=`<p class="hint">${suggestion.labelText?'识别原文：'+esc(suggestion.labelText):'未读取到标签文字，可重新拍摄或手动填写。'}</p>` + (values.length ? `<p class="hint">选择要应用的建议，请核对现有值。</p>${values.map(([key,label])=>`<label class="field"><span><input type="checkbox" data-label-field="${key}"> ${esc(label)}：${esc(suggestion[key])}</span><small>当前：${esc(form.elements[key]?.value || record[key] || '待确认')}</small></label>`).join('')}<button type="button" class="secondary apply-label">应用所选建议</button>` : '');
      results.querySelector('.apply-label')?.addEventListener('click',()=>{
        for (const input of results.querySelectorAll('[data-label-field]:checked')) {
          const key=input.dataset.labelField;
          if (form.elements[key]) form.elements[key].value=suggestion[key];
          else (form._labelMetadata ||= {})[key]=suggestion[key];
        }
        (form._labelMetadata ||= {}).labelText=suggestion.labelText;
        results.textContent='已应用所选建议，请核对后保存。';
      });
    } catch(error) { if(form.isConnected) results.textContent=error.message || '识别失败，请重试或手动填写。'; }
    finally { if(form.isConnected) button.disabled=false; }
  };
}

function mapDraft(d) { const family=categories.includes(d.colorFamily)?d.colorFamily:'待确认'; return {...d,colorCategory:family,colorType:d.colorStyle||'',composition:d.fiber||'',count:1,remainingCount:1,locations:[]}; }
let renderRegionMarks=()=>{};
function intake() { drafts=[]; showIntake(); }
function showIntake(warnings=[]) {
  showDialog('拍照入库',`<div class="upload"><strong>把毛线放进画面里</strong><p>可一次选择多张照片。识别结果请逐条检查，未知信息可留空。</p><label class="secondary">从相册选择 <input id="files" type="file" accept="image/*" multiple></label><p>或使用相机拍照</p><input id="camera" type="file" accept="image/*" capture="environment"></div><p class="hint">${ai.endpoint?'已配置远程识别：照片将发送至所配置的服务。':'未配置 AI 服务：将保留照片并提取近似颜色，标签及成分可手动填写。'} 可在设置中配置识别服务。</p><div id="intakeStatus" class="hint">${warnings.map(esc).join('<br>')}</div><div id="drafts"></div><div id="draftActions"></div>`,'NEW ARRIVALS');
  $('#intakeStatus').insertAdjacentHTML('beforebegin', `<div class="notice"><strong>手动框选多筒</strong><p>未配置识别服务时，可选择一张照片，在每筒毛线上拖出方框，逐筒加入待确认列表。</p><input id="regionFile" type="file" accept="image/*"><div id="regionArea" style="position:relative;touch-action:none;display:none;margin-top:12px"><img id="regionImage" alt="在照片上拖动框选毛线" style="display:block;width:100%;height:auto"><div id="regionRect" style="position:absolute;border:2px solid #fff;box-shadow:0 0 0 1px #293c34;pointer-events:none;display:none"></div></div></div>`);
  let regionFile=null, regionSource=null, start=null;
  const area=$('#regionArea'), rectangle=$('#regionRect');
  const marks=document.createElement('div'); marks.id='regionMarks'; marks.style.cssText='position:absolute;inset:0;pointer-events:none'; area.insertBefore(marks,rectangle);
  renderRegionMarks=()=>{marks.innerHTML=drafts.map((draft,i)=>draft._regionSource===regionSource && draft._regionBox ? `<div class="region-mark" style="position:absolute;left:${draft._regionBox[0]/10}%;top:${draft._regionBox[1]/10}%;width:${draft._regionBox[2]/10}%;height:${draft._regionBox[3]/10}%;border:2px solid #fff;box-shadow:0 0 0 1px #293c34"><span style="position:absolute;left:-1px;top:-1px;background:#285a45;color:white;font-size:12px;font-weight:bold;padding:2px 5px;border-radius:0 0 5px 0">${i+1}</span></div>` : '').join('');};
  $('#regionFile').onchange=async e=>{try{const file=e.target.files[0];if(!file)return;const photo=await readPhoto(file);regionFile=file;regionSource=crypto.randomUUID();$('#regionImage').src=photo;area.style.display='block';renderRegionMarks();}catch(err){failure(err)}};
  const point=e=>{const r=area.getBoundingClientRect();return {x:Math.max(0,Math.min(1,(e.clientX-r.left)/r.width)),y:Math.max(0,Math.min(1,(e.clientY-r.top)/r.height))}};
  area.onpointerdown=e=>{if(!regionFile)return;e.preventDefault();start=point(e);area.setPointerCapture(e.pointerId);rectangle.style.display='block';};
  area.onpointermove=e=>{if(!start)return;const p=point(e);rectangle.style.left=Math.min(start.x,p.x)*100+'%';rectangle.style.top=Math.min(start.y,p.y)*100+'%';rectangle.style.width=Math.abs(start.x-p.x)*100+'%';rectangle.style.height=Math.abs(start.y-p.y)*100+'%';};
  area.onpointerup=async e=>{if(!start)return;const p=point(e), a=start;start=null;rectangle.style.display='none';const box=[Math.min(a.x,p.x)*1000,Math.min(a.y,p.y)*1000,Math.abs(a.x-p.x)*1000,Math.abs(a.y-p.y)*1000];if(box[2]<10||box[3]<10){toast('请拖动框选一筒毛线');return;}try{const source=regionSource,file=regionFile;await syncDraftsWithLabels();const draft=mapDraft(await draftFromRegion(file,box));draft._regionSource=source;draft._regionBox=box;drafts.push(draft);renderDrafts();toast('已添加一筒，可继续框选');}catch(err){failure(err)}};
  area.onpointercancel=()=>{start=null;rectangle.style.display='none';};
  const handle=async e=>{const files=[...e.target.files]; if(!files.length)return; try { await syncDraftsWithLabels(); } catch(err) { failure(err); e.target.value=''; return; } $('#intakeStatus').textContent='正在读取照片并识别，请稍候…'; e.target.disabled=true; const warnings=[]; for(const file of files){try{if(!ai.endpoint || !ai.apiKey || !ai.model) { warnings.push('未配置识别服务，请使用下方手动框选。'); continue; } const result=await analyzeYarnPhoto(file,{...ai,tiles:2}); drafts.push(...result.drafts.map(mapDraft));warnings.push(...result.warnings);}catch(err){warnings.push(`${file.name}：${err.message}；请重试或使用手动框选。`)}} e.target.disabled=false; e.target.value=''; $('#intakeStatus').textContent=warnings.join('；')||`已生成 ${drafts.length} 条待确认记录。`; renderDrafts();};
  $('#files').onchange=handle; $('#camera').onchange=handle; renderDrafts();
}
function renderDrafts() {
  renderRegionMarks();
  $('#drafts').innerHTML=drafts.map((d,i)=>`<form class="draft" data-draft="${i}"><div class="draft-heading">${photo(d.photo,'draft-thumb')}<div><strong>待确认 ${i+1}</strong><small>${esc(d.colorName||'颜色待确认')} · 请检查识别结果</small></div><button type="button" class="round remove-draft" aria-label="移除草稿">×</button></div>${editorFields(d)}<label class="field full" style="margin-top:12px">补充标签特写<input type="file" name="labelFile" accept="image/*" capture="environment"></label>${d.labelPhoto?'<p class="hint">已附标签照片</p>':''}</form>`).join('');
  document.querySelectorAll('[data-draft]').forEach(form => { form.insertAdjacentHTML('beforeend', labelRecognitionMarkup()); bindLabelRecognition(form, drafts[Number(form.dataset.draft)]); });
  $('#draftActions').innerHTML=drafts.length?`<label class="field">批量指定箱号（可留空）<input id="batchBox" placeholder="例如 A03"></label><div class="actions"><button class="primary" id="confirmAll">确认并入库 ${drafts.length} 条</button></div>`:'';
  document.querySelectorAll('.remove-draft').forEach(b=>b.onclick=async()=>{try { await syncDraftsWithLabels(); drafts.splice(Number(b.closest('form').dataset.draft),1);renderDrafts(); }catch(e){failure(e)}});
  if($('#confirmAll')) $('#confirmAll').onclick=async()=>{const button=$('#confirmAll');button.disabled=true;try{syncDrafts(); const batch=$('#batchBox').value.trim().toUpperCase(); const forms=[...document.querySelectorAll('[data-draft]')]; for(let i=0;i<drafts.length;i++){const file=forms[i].elements.labelFile.files[0];if(file)drafts[i].labelPhoto=await readPhoto(file);if(batch)drafts[i].locations=[{box:batch,count:drafts[i].remainingCount}];} const duplicates=drafts.filter(d=>d.labelNumber&&items.some(x=>x.labelNumber===d.labelNumber)); if(duplicates.length&&!confirm(`有 ${duplicates.length} 条草稿的标签编号与已有库存相同。编号可能重复，请确认后继续。`)){button.disabled=false;return;} await store.saveMany(drafts.map(({_regionSource,_regionBox,...item})=>item));closeDialog();await refresh();toast(`已入库 ${drafts.length} 条，可撤销`);drafts=[];}catch(e){button.disabled=false;failure(e)}};
}
function syncDrafts(){document.querySelectorAll('[data-draft]').forEach(form=>{const i=Number(form.dataset.draft); drafts[i]=formItem(form,drafts[i]);});}
async function syncDraftsWithLabels(){syncDrafts(); for(const form of document.querySelectorAll('[data-draft]')) { const file=form.elements.labelFile.files[0]; if(file) drafts[Number(form.dataset.draft)].labelPhoto=await readPhoto(file); }}
function download(name, text, type) {const url=URL.createObjectURL(new Blob([text],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function settings() {showDialog('设置与数据',`<p class="notice">库存和照片保存在此设备的浏览器中。请定期备份；清除浏览器数据可能删除库存。</p><h3>AI 图片识别</h3><p class="hint">可选：配置兼容 OpenAI Chat Completions 的视觉模型接口。点击识别时照片会发送至该服务。密钥仅在当前页面内存中保存，关闭页面后需重新填写；请使用你信任的服务。</p><div class="form-grid">${field('完整接口地址','endpoint',ai.endpoint,'url','full')}${field('模型名称','model',ai.model)}${field('API 密钥','apiKey',ai.apiKey,'password')}</div><div class="actions"><button class="secondary" id="saveAi">保存本次会话设置</button></div><h3>数据备份</h3><p class="hint">照片较多时，请用「逐条备份到电脑」：每次只传一筒，不会因内存不足而闪退；备份保存在家中电脑，手机数据保持不变。「从电脑恢复」逐条加入电脑上最新的备份，跳过已有记录，不会覆盖。</p><div class="actions"><button class="primary" id="backupToComputer">逐条备份到电脑</button><button class="secondary" id="restoreFromComputer">从电脑恢复</button></div><p class="notice" id="transferStatus" role="status" hidden></p><p class="hint">JSON 文件备份包含原始照片，库存很多时可能导致手机闪退；CSV 用于查看，不包含照片。恢复 JSON 文件会按库存 ID 更新或添加记录，且可撤销。</p><div class="actions"><button class="secondary" id="backup">导出完整备份</button><button class="secondary" id="csv">导出 CSV</button></div><label class="field" style="margin-top:16px">恢复 JSON 备份<input id="restore" type="file" accept="application/json,.json"></label><div class="actions"><button class="secondary" id="undoSettings">↶ 撤销上一次操作</button></div>`,'YOUR LIBRARY');
  if(localStorage.getItem('yv-computer-mode')==='1') $('#dialogBody .notice').textContent='库存和照片保存在家中电脑上。电脑需开机并连接家庭网络；无法连接时修改不会保存。';
  $('#saveAi').onclick=()=>{ai={endpoint:document.querySelector('[name=endpoint]').value.trim(),model:document.querySelector('[name=model]').value.trim(),apiKey:document.querySelector('[name=apiKey]').value.trim()};toast('本次会话设置已保存');};
  const transfer=(run,done)=>async()=>{const status=$('#transferStatus'),buttons=[$('#backupToComputer'),$('#restoreFromComputer')];buttons.forEach(b=>b.disabled=true);status.hidden=false;status.textContent='正在准备…';try{const result=await run(text=>{status.textContent=text;});status.textContent=result?done(result):'已取消。';}catch(e){status.textContent=`未完成：${e.message||e}。手机原数据没有被删除，可以重试。`;}finally{buttons.forEach(b=>b.disabled=false);}};
  $('#backupToComputer').onclick=transfer(async progress=>{if(!confirm('将此手机应用内的库存和照片逐条保存到家中电脑。请保持页面打开，期间不要修改库存。继续吗？'))return null;return backupToComputer(progress);},r=>`已保存 ${r.count} 条记录到电脑（${r.name}）。手机原数据仍保留。`);
  $('#restoreFromComputer').onclick=transfer(restoreFromComputer,r=>{refresh().catch(failure);return `恢复完成：新增 ${r.added} 条，跳过已有 ${r.skipped} 条，共 ${r.total} 条。`;});
  $('#backup').onclick=async()=>{try{download('yarnvault-backup.json',JSON.stringify(await store.exportBackup()),'application/json');}catch(e){failure(e)}};
  if(location.origin === 'https://motels-hang-hand-lil.trycloudflare.com') {
    const button=document.createElement('button'); button.className='secondary'; button.textContent='迁移到家中电脑'; $('#backup').parentElement.appendChild(button);
    button.onclick=async()=>{
      const address=prompt('请输入家中电脑 YarnVault 的 HTTPS 地址，例如 https://192.168.1.10:4444/yarnvault.html'); if(!address)return;
      let target; try{target=new URL(address);if(target.protocol!=='https:' || target.pathname!=='/yarnvault.html')throw Error();}catch{toast('请输入完整的 HTTPS 局域网应用地址');return;}
      if(!confirm('将此手机上的库存和照片发送到输入的电脑地址，请确认地址属于你的电脑。'))return;
      const nonce=crypto.randomUUID(); target.hash='migration='+encodeURIComponent(nonce);
      const popup=window.open(target.href,'_blank'); if(!popup){toast('请允许弹出窗口后重试');return;}
      const receive=async event=>{if(event.source!==popup || event.origin!==target.origin || event.data?.nonce!==nonce)return;
        if(event.data.type==='yarnvault-ready'){try{const backup=await store.exportBackup();popup.postMessage({type:'yarnvault-transfer',nonce,backup},target.origin);}catch(err){failure(err)}}
        if(event.data.type==='yarnvault-complete'){window.removeEventListener('message',receive);alert(event.data.message);}
      };window.addEventListener('message',receive);
    };
  }
  $('#csv').onclick=()=>{const rows=[['库存 ID','标签编号','颜色','颜色分类','成分','品牌','批次','总筒数','剩余筒数','剩余重量(g)','箱号','备注'],...items.map(x=>[x.id,x.labelNumber,x.colorName,x.colorCategory,x.composition,x.brand,x.batch,x.count,x.remainingCount,x.weight,boxesOf(x),x.notes])];download('yarnvault.csv','\ufeff'+rows.map(r=>r.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\r\n'),'text/csv;charset=utf-8');};
  $('#restore').onchange=async e=>{try{const backup=JSON.parse(await e.target.files[0].text());if(!confirm(`将恢复 ${backup.items?.length??0} 条记录，同 ID 的记录会被覆盖。继续吗？`))return;await store.restoreBackup(backup);closeDialog();await refresh();toast('备份已恢复，可撤销');}catch(err){failure(err)}}; $('#undoSettings').onclick=async()=>{closeDialog();await undo();};
}
$('#closeDialog').onclick=closeDialog; $('#dialog').addEventListener('click',e=>{if(e.target===$('#dialog'))closeDialog();});
$('#addButton').onclick=intake; $('#navAdd').onclick=intake; $('#settingsButton').onclick=settings; $('#navSettings').onclick=settings;
$('#filterToggle').onclick=()=>{filtersOpen=!filtersOpen;$('#filters').hidden=!filtersOpen;}; ['search','colorFilter','fiberFilter','boxFilter','sort'].forEach(id=>$('#'+id).addEventListener(id==='search'?'input':'change',()=>{galleryPage=0;render();}));
document.querySelectorAll('[data-view]').forEach(b=>b.onclick=()=>{view=b.dataset.view;render();window.scrollTo({top:0,behavior:'smooth'});});
$('#content').addEventListener('click',e=>{const card=e.target.closest('[data-id]');if(card)detail(card.dataset.id).catch(failure);const box=e.target.closest('[data-box]');if(box){view='gallery';$('#boxFilter').value=box.dataset.box;render();}});
refresh().catch(failure);
if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
// Migration is initiated in the old top-level page, which alone can read its
// IndexedDB. Only its exact origin and the opening window may send records.
const migrationNonce=new URLSearchParams(location.hash.slice(1)).get('migration');
const oldOrigin='https://motels-hang-hand-lil.trycloudflare.com';
if(migrationNonce && window.opener && location.origin!==oldOrigin) {
  const source=window.opener;
  const receive=async event=>{
    if(event.source!==source || event.origin!==oldOrigin || event.data?.nonce!==migrationNonce || event.data?.type!=='yarnvault-transfer')return;
    window.removeEventListener('message',receive);
    try {
      if(!confirm(`从旧地址迁移 ${event.data.backup?.items?.length ?? 0} 条记录到这台电脑？已有相同库存 ID 的记录将保留。`)) throw Error('已取消迁移');
      const result=await store.importMissing(event.data.backup);
      await refresh();
      const message=`迁移完成：新增 ${result.added} 条，跳过已有 ID ${result.skipped} 条。请核对库存和照片。`;
      alert(message);source.postMessage({type:'yarnvault-complete',nonce:migrationNonce,message},oldOrigin);
      history.replaceState(null,'',location.pathname);
    } catch(error) {const message=`迁移未完成：${error.message}。旧地址的数据仍保留。`; alert(message);source.postMessage({type:'yarnvault-complete',nonce:migrationNonce,message},oldOrigin);}
  };
  window.addEventListener('message',receive);
  source.postMessage({type:'yarnvault-ready',nonce:migrationNonce},oldOrigin);
}
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./yarnvault-sw.js',{scope:'./yarnvault.html'}).catch(console.warn);
