// Photo intake. All results are suggestions and must be confirmed by the user.
// The optional vision endpoint receives the selected photos; credentials are never stored here.

const families = ['白色及米色', '灰色及黑色', '棕色', '红色', '粉色', '橙色', '黄色', '绿色', '蓝色', '紫色', '混色'];

export function classifyColor(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), delta = max - min;
  const light = (max + min) / 2;
  const sat = delta ? delta / (1 - Math.abs(2 * light - 1)) : 0;
  let hue = 0;
  if (delta) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
    hue = (hue + 360) % 360;
  }
  if (sat < 0.13) return light > 0.78 ? '白色及米色' : '灰色及黑色';
  if (light > 0.82 && hue >= 25 && hue < 75) return '白色及米色';
  if (hue < 18 || hue >= 345) return light > 0.64 ? '粉色' : '红色';
  if (hue < 45) return light < 0.42 ? '棕色' : '橙色';
  if (hue < 70) return '黄色';
  if (hue < 165) return '绿色';
  if (hue < 255) return '蓝色';
  if (hue < 315) return '紫色';
  return '粉色';
}

export function rgbHex(r, g, b) {
  return '#' + [r, g, b].map(n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')).join('');
}

export function readPhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith('image/')) return reject(new Error('请选择图片文件。'));
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('无法读取图片，请重新选择。'));
    reader.readAsDataURL(file);
  });
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('无法打开图片；请尝试使用 JPEG 或 PNG。'));
    image.src = url;
  });
}

function canvasFor(image, box = [0, 0, 1000, 1000], maxSide = 1600) {
  // Bounding boxes are in 0–1000 image coordinates. Refuse invalid boxes.
  let [x, y, w, h] = box.map(Number);
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > 1000 || y + h > 1000) {
    [x, y, w, h] = [0, 0, 1000, 1000];
  }
  const sx = image.naturalWidth * x / 1000, sy = image.naturalHeight * y / 1000;
  const sw = image.naturalWidth * w / 1000, sh = image.naturalHeight * h / 1000;
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  canvas.getContext('2d').drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function sampleColor(image, box) {
  const canvas = canvasFor(image, box, 64);
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const pixels = [];
  // A median is more resistant to isolated highlights than an average. This is
  // only a coarse estimate: backgrounds and lighting can still affect it.
  for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 127) pixels.push([data[i], data[i + 1], data[i + 2]]);
  if (!pixels.length) return [128, 128, 128];
  return [0, 1, 2].map(channel => {
    const values = pixels.map(p => p[channel]).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  });
}

const prompt = `你是毛线照片入库助手。找出照片中每一筒可见毛线，给出每筒在第一张图里的矩形范围。标签可能是中文或英文，第二张图（若有）是此毛线的标签特写。只抄录清楚可见的标签文字；绝不能根据毛线外观推测纤维成分、比例、重量、品牌、支数、股数或批次。模糊或不可见的内容用空字符串。不要推断数量。只返回 JSON：{"items":[{"box":[x,y,width,height],"colorName":"","colorFamily":"","colorStyle":"","labelText":"","labelNumber":"","brand":"","series":"","fiber":"","yarnCount":"","ply":"","batch":"","spec":"","confidence":0.0}]}。box 坐标为 0 到 1000，左上角 x、y 和宽高；colorFamily 只能是白色及米色、灰色及黑色、棕色、红色、粉色、橙色、黄色、绿色、蓝色、紫色、混色之一，colorStyle 只能是纯色、混色、渐变色或空。labelText 是可见标签原文；没有标签原文时所有标签字段必须为空。没有可见毛线时 items 为空。`;

function parseVision(content) {
  if (typeof content !== 'string') throw new Error('识别服务未返回可解析的文字结果。');
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let parsed;
  try { parsed = JSON.parse(trimmed); } catch { throw new Error('识别服务返回的格式无效，请重试或手动录入。'); }
  if (!Array.isArray(parsed.items)) throw new Error('识别服务没有返回毛线列表，请重试或手动录入。');
  return parsed.items.slice(0, 200);
}

function validBox(box) {
  return Array.isArray(box) && box.length === 4 && box.every(n => Number.isFinite(Number(n))) && +box[0] >= 0 && +box[1] >= 0 && +box[2] > 0 && +box[3] > 0 && +box[0] + +box[2] <= 1000 && +box[1] + +box[3] <= 1000;
}
function overlapRatio(a, b) {
  const area = Math.max(0, Math.min(a[0]+a[2],b[0]+b[2])-Math.max(a[0],b[0])) * Math.max(0, Math.min(a[1]+a[3],b[1]+b[3])-Math.max(a[1],b[1]));
  return area / Math.min(a[2]*a[3],b[2]*b[3]);
}

function text(value) { return typeof value === 'string' ? value.trim().slice(0, 1000) : ''; }

function supportedFiber(value, label) {
  if (!value || !label) return '';
  const raw = label.toLowerCase();
  const claim = value.toLowerCase();
  const groups = [
    /羊绒|cashmere/i, /美利奴|merino/i, /马海毛|mohair/i,
    /羊驼|alpaca/i, /羊毛|wool/i, /棉|cotton/i, /亚麻|linen|flax/i,
    /蚕丝|真丝|silk/i, /腈纶|acrylic/i, /涤纶|polyester/i,
    /锦纶|尼龙|nylon|polyamide/i, /粘胶|viscose|rayon/i,
  ];
  const claimed = groups.filter(group => group.test(claim));
  const percentages = claim.match(/\d+(?:\.\d+)?\s*%/g) || [];
  if (percentages.some(p => !raw.replace(/\s/g, '').includes(p.replace(/\s/g, '')))) return '';
  if (claimed.length && claimed.every(group => group.test(raw))) return value;
  // Preserve uncommon fibers only when the transcription itself contains them.
  return raw.includes(claim) ? value : '';
}

// User-drawn bounds provide a fallback when no vision service is available.
export async function draftFromRegion(file, box) {
  if (!validBox(box)) throw new Error('请选择有效的毛线范围。');
  const originalPhoto = await readPhoto(file);
  const image = await loadImage(originalPhoto);
  const [r,g,b] = sampleColor(image, box);
  return { photo: canvasFor(image,box).toDataURL('image/jpeg',0.85), originalPhoto, colorFamily: classifyColor(r,g,b), hex: rgbHex(r,g,b), colorName:'', fiber:'', labelNumber:'' };
}

export async function analyzeYarnPhoto(file, options = {}) {
  const originalPhoto = await readPhoto(file);
  const image = await loadImage(originalPhoto);
  const labelPhoto = options.labelFile ? await readPhoto(options.labelFile) : '';
  const warnings = [];
  let items = [{}];
  if (options.endpoint && options.apiKey && options.model) {
    const endpoint = new URL(options.endpoint);
    if (endpoint.protocol !== 'https:' && endpoint.hostname !== 'localhost' && endpoint.hostname !== '127.0.0.1') {
      throw new Error('识别服务必须使用 HTTPS（本机服务除外）。');
    }
    const tiles = options.tiles === 2 ? [[0,0,550,550],[450,0,550,550],[0,450,550,550],[450,450,550,550]] : [[0,0,1000,1000]];
    items = [];
    let failedTiles = 0;
    for (const tile of tiles) {
    const content = [{ type: 'text', text: prompt }, { type: 'image_url', image_url: { url: canvasFor(image,tile).toDataURL('image/jpeg', 0.85) } }];
    if (labelPhoto) {
      const labelImage = await loadImage(labelPhoto);
      content.push({ type: 'image_url', image_url: { url: canvasFor(labelImage).toDataURL('image/jpeg', 0.85) } });
    }
    let response;
    try {
      response = await fetch(endpoint.href, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify({ model: options.model, messages: [{ role: 'user', content }], temperature: 0 }),
        signal: options.signal,
      });
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      if (tiles.length > 1) { failedTiles++; continue; }
      throw new Error('无法连接识别服务。请检查网络、服务地址及跨域设置，或手动录入。');
    }
    if (!response.ok) { if (tiles.length > 1) { failedTiles++; continue; } throw new Error(`识别服务请求失败（HTTP ${response.status}）。请检查配置或手动录入。`); }
    let result;
    try { result = await response.json(); } catch { if (tiles.length > 1) { failedTiles++; continue; } throw new Error('识别服务返回了无效响应，请手动录入。'); }
    let found;
    try { found = parseVision(result.choices?.[0]?.message?.content); } catch (error) { if (tiles.length > 1) { failedTiles++; continue; } throw error; }
    const priorItems = items.slice();
    for (const item of found) {
      if (!validBox(item.box)) { warnings.push('识别到无效裁剪范围，已跳过，请检查是否遗漏。'); continue; }
      const [x,y,w,h] = item.box.map(Number);
      const box = [tile[0]+x*tile[2]/1000,tile[1]+y*tile[3]/1000,w*tile[2]/1000,h*tile[3]/1000];
      if (!priorItems.some(existing => overlapRatio(existing.box,box)>0.65)) items.push({...item,box});
    }
    }
    if (failedTiles === tiles.length) throw new Error('所有区域识别失败，请检查识别服务或手动录入。');
    if (failedTiles) warnings.push(`${failedTiles} 个区域识别失败，结果不完整，请重试或补拍。`);
    if (!items.length) warnings.push('未识别到毛线；可以手动创建记录。');
    warnings.push('识别结果及裁剪范围可能有误，请逐项核对；照片光线会影响颜色。');
  } else {
    warnings.push('未配置视觉识别服务：无法自动分割多筒毛线，先生成一条待确认记录；颜色、标签和成分需手动填写。');
  }
  const drafts = items.map(item => {
    const box = Array.isArray(item.box) && item.box.length === 4 ? item.box : [0, 0, 1000, 1000];
    const hasBox = validBox(item.box);
    const [r, g, b] = hasBox ? sampleColor(image, box) : [128,128,128];
    const hasLabel = !!text(item.labelText);
    const labelValue = key => hasLabel ? text(item[key]) : '';
    return {
      photo: canvasFor(image, box).toDataURL('image/jpeg', 0.85), originalPhoto, labelPhoto,
      colorName: text(item.colorName), colorFamily: families.includes(item.colorFamily) ? item.colorFamily : hasBox ? classifyColor(r, g, b) : '',
      hex: hasBox ? rgbHex(r, g, b) : '', colorStyle: ['纯色', '混色', '渐变色'].includes(item.colorStyle) ? item.colorStyle : '',
      labelText: text(item.labelText), labelNumber: labelValue('labelNumber'), brand: labelValue('brand'),
      series: labelValue('series'), fiber: supportedFiber(labelValue('fiber'), text(item.labelText)), yarnCount: labelValue('yarnCount'),
      ply: labelValue('ply'), batch: labelValue('batch'), spec: labelValue('spec'),
      confidence: Number.isFinite(Number(item.confidence)) && item.confidence !== '' && item.confidence != null ? Math.max(0, Math.min(1, Number(item.confidence))) : null,
    };
  });
  return { drafts, warnings };
}

// Label close-ups are analyzed separately so that no visual guess about yarn is
// mistaken for a printed specification. Callers explicitly apply suggestions.
export async function analyzeLabelPhoto(file, options = {}) {
  if (!options.endpoint || !options.apiKey || !options.model) throw new Error('请先在设置中配置完整的视觉识别服务。');
  const endpoint = new URL(options.endpoint);
  if (endpoint.protocol !== 'https:' && endpoint.hostname !== 'localhost' && endpoint.hostname !== '127.0.0.1') throw new Error('识别服务必须使用 HTTPS（本机服务除外）。');
  const labelPhoto = await readPhoto(file);
  const image = await loadImage(labelPhoto);
  const instruction = `读取这张毛线标签特写，只抄录明确可见的文字，中英文均可。不推测模糊、未显示的内容。只返回 JSON 对象：{"labelText":"标签原文","labelNumber":"编号","brand":"品牌","series":"系列","fiber":"纤维及百分比","yarnCount":"支数","ply":"股数","batch":"批次","spec":"其他规格"}。无法读取的字段用空字符串，不要推断重量。`;
  let response;
  try {
    response = await fetch(endpoint.href, {method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${options.apiKey}`},body:JSON.stringify({model:options.model,messages:[{role:'user',content:[{type:'text',text:instruction},{type:'image_url',image_url:{url:canvasFor(image).toDataURL('image/jpeg',0.85)}}]}],temperature:0}),signal:options.signal});
  } catch (error) {
    if (error.name === 'AbortError') throw error;
    throw new Error('无法连接识别服务。请检查网络、服务地址及跨域设置，或手动录入。');
  }
  if (!response.ok) throw new Error(`识别服务请求失败（HTTP ${response.status}）。`);
  let payload;
  try { payload = await response.json(); } catch { throw new Error('识别服务返回了无效响应。'); }
  const content = payload.choices?.[0]?.message?.content;
  let item;
  try { item = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); } catch { throw new Error('识别服务返回的格式无效，请重试或手动录入。'); }
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('识别服务没有返回标签结果。');
  const labelText = text(item.labelText);
  const get = key => labelText ? text(item[key]) : '';
  return {labelPhoto, labelText, labelNumber:get('labelNumber'),brand:get('brand'),series:get('series'),composition:supportedFiber(get('fiber'),labelText),yarnCount:get('yarnCount'),ply:get('ply'),batch:get('batch'),spec:get('spec')};
}
