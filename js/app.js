// KnitPilot — app controller (UI + persistence + voice + sensor wiring).
import { parseKifJson, sampleProject, opTypeTextZh } from './kif.js';
import {
  createEngine, advanceRow, confirmOperation, undoRow,
  activeNeedles, highlightedNeedles, pendingOps, nextOperation,
  completedRowsAll, totalRowsAll, currentSection,
  serializeProgress, restoreProgress,
} from './engine.js';
import {
  createAudioDetector, feedAudioFrame, calibrateAudioFloor, audioThreshold,
  createVisionDetector, feedVisionSample,
  createFusion, offerEvent, tickFusion,
} from './detectors.js';
import { AudioSensor, VisionSensor } from './sensors.js';

const STORE_KEY = 'knitpilot:v1';
const $ = (id) => document.getElementById(id);

const CHATGPT_PROMPT = `你是资深平针编织机（Silver Reed LK150）教程解析员。请把我接下来提供的教程 PDF/PDF 文本，转换成 KnitPilot 专用的 KIF v1.0 JSON。严格遵守：

【格式】只输出一个 JSON 对象，不要输出 Markdown、解释或代码围栏。结构：
{"kifVersion":"1.0","meta":{"titleZh":"项目中文名","title":"English title","machine":"Silver Reed LK150","needleCount":150,"source":"来源（文件名/页码范围）","notes":"总体说明"},"sections":[{"id":"sec1","nameZh":"区域中文名","nameEn":"Section name","totalRows":整数,"initialNeedles":{"from":起始针,"to":结束针},"operations":[{"id":"op1","type":"increase","afterRows":整数,"needles":{"from":x,"to":y} 或 {"list":[..]},"toNeedles":{"list":[..]},"params":{},"textZh":"面向LK150操作者的一句中文指令","requiresConfirmation":true,"sourceRef":"原文页码/段落"}]}]}

【类型 type 仅限】castOn 起针、bindOff 收针、selectNeedles 选针、increase 加针、decrease 减针、transfer 移针(必须同时给 needles=移出针 与 toNeedles=移入针，数量必须相等)、needlePosition 针位调整(A/B/C/D/E/H 位写进 params.position 与 textZh)、yarnChange 换线、tension 张力(params.tension)、hold 休针等待、partialKnit 部分编织、nonCountingPass 不计数云台移动、note 说明。

【行锚定】afterRows 表示“本区域已编织满该行数后”执行：0=开始前（如起针/张力），等于 totalRows=该区域最后一行后（如收针）。

【针号】1–150，操作者面对机器时从左到右编号。教程若用“中央40针”等描述，换算为绝对针号（150 针居中：55–94 等），在 notes 中说明换算依据。隔针编织用 initialNeedles {"from":..,"to":..,"step":2} 或 everyOther。

【铁律】绝不猜测。原文含糊、术语多义（如“两侧”指哪几针、张力数字口径、加针频率是每行还是隔行）、行数/针数自相矛盾时：照原文最直接读法填入，并在该操作上加 "ambiguity":{"question":"具体的待确认问题","sourceRef":"页码/段落"}，同时在顶层 ambiguities 数组汇总。每个操作尽量带 sourceRef 指回原文。
【术语标准化】加针/减针须注明在哪些针上、加减后针数变化；“推到工作位”写清原文针位；拉线/挂线/压块等手法保留原词到 textZh。
【完整性】区域顺序、每区 totalRows、重复指令（如“重复X行3次”）必须展开或明确记录在 textZh 中，不许遗漏行数。若教程只给图案行不给总行数，在 notes 注明，并以最后一行操作行数之上的整数暂定 totalRows 并标 ambiguity。`;

// ---------------------------------------------------------------- state
let project = null;
let engine = null;
let logEntries = [];
let settings = {
  sensorMode: 'manual',
  voiceOn: true,
  mirror: false,
  boundLeft: 8,
  boundRight: 92,
  sensitivity: 1.0,
  wakeLock: true,
};
let pendingImport = null; // validated project awaiting explicit start
let askQueue = [];
let announcedKey = '';

const audioDet = createAudioDetector();
const visionDet = createVisionDetector({ left: settings.boundLeft / 100, right: settings.boundRight / 100 });
const fusion = createFusion({ mode: 'manual' });

let audioSensor = null;
let visionSensor = null;
let audioRunning = false;
let visionRunning = false;
let ttsMutedUntil = 0;
let wakeLockObj = null;
let saveTimer = null;
let lastBlob = null;
let simAutoTimer = null;

function nowStr(t = Date.now()) {
  return new Date(t).toLocaleTimeString('zh-CN', { hour12: false });
}

function addLog(msg) {
  logEntries.unshift({ t: nowStr(), msg });
  if (logEntries.length > 120) logEntries.length = 120;
  renderLog();
  scheduleSave();
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 250);
}

function saveNow() {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      project,
      progress: engine ? serializeProgress(engine) : null,
      settings,
      fusionCounts: fusion.counts,
      log: logEntries.slice(0, 80),
    }));
  } catch { /* storage full/blocked: keep running in-memory */ }
}

function restore() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (data.project) {
      // Re-validate stored project so schema fixes stay safe.
      const r = parseKifJson(JSON.stringify(data.project));
      project = r.ok ? r.project : data.project;
    }
    if (data.settings) settings = { ...settings, ...data.settings };
    if (data.fusionCounts) fusion.counts = { ...fusion.counts, ...data.fusionCounts };
    if (Array.isArray(data.log)) logEntries = data.log;
    if (project && data.progress) engine = restoreProgress(project, data.progress);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------- voice
function speak(text) {
  if (!settings.voiceOn || !text) return;
  try {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'zh-CN';
    u.rate = 0.95;
    const estMs = Math.max(1400, text.length * 115);
    ttsMutedUntil = performance.now() + estMs;
    u.onend = () => { ttsMutedUntil = Math.max(ttsMutedUntil, performance.now() + 600); };
    synth.speak(u);
  } catch { /* voice is best-effort */ }
}

// ---------------------------------------------------------------- wakelock
async function refreshWakeLock() {
  const want = settings.wakeLock && engine && !engine.paused && !engine.finished;
  try {
    if (want && !wakeLockObj && 'wakeLock' in navigator) {
      wakeLockObj = await navigator.wakeLock.request('screen');
      wakeLockObj.addEventListener?.('release', () => { wakeLockObj = null; });
    } else if (!want && wakeLockObj) {
      await wakeLockObj.release();
      wakeLockObj = null;
    }
  } catch { wakeLockObj = null; }
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshWakeLock(); });

// ---------------------------------------------------------------- rendering
const NEEDLE_COUNT_UI = 150;
let needleEls = [];

function buildNeedleBed() {
  const bed = $('needleBed');
  bed.innerHTML = '';
  needleEls = [];
  const frag = document.createDocumentFragment();
  for (let i = 1; i <= NEEDLE_COUNT_UI; i++) {
    const d = document.createElement('div');
    d.className = 'needle';
    d.title = `${i}号针`;
    needleEls.push(d);
    frag.appendChild(d);
  }
  bed.appendChild(frag);
}

function render() {
  if (!engine || !project) return;
  const sec = currentSection(engine);
  const doneAll = completedRowsAll(engine);
  const totAll = totalRowsAll(project);
  $('projectTitle').textContent = project.meta.titleZh;
  $('sectionName').textContent = engine.finished
    ? '🎉 全部完成'
    : `${sec.nameZh}（第 ${engine.sectionIndex + 1}/${project.sections.length} 区）`;
  $('rowNow').textContent = `第 ${engine.completedInSection} 行`;
  $('rowTotal').textContent = engine.finished
    ? `共 ${totAll} 行 · 已完成`
    : `本区共 ${sec.totalRows} 行 · 全局 ${doneAll}/${totAll}`;
  $('progressBar').style.width = totAll ? `${(doneAll / totAll) * 100}%` : '0%';

  // checkpoint
  const pend = pendingOps(engine);
  const cp = $('checkpointBanner');
  if (pend.length && !engine.finished) {
    cp.classList.remove('hidden');
    $('checkpointText').textContent = pend[0].textZh + (pend.length > 1 ? `（还有 ${pend.length - 1} 个操作紧随其后，逐个确认）` : '');
  } else {
    cp.classList.add('hidden');
  }

  // next op card
  const nx = nextOperation(engine);
  if (engine.finished) {
    $('nextOpRows').textContent = '🎉 编织完成！';
    $('nextOpText').textContent = '全部行数已编织完毕，可以收尾下机了。';
  } else if (pend.length) {
    $('nextOpRows').textContent = '现在就要操作！';
    $('nextOpText').textContent = pend[0].textZh;
  } else if (nx) {
    $('nextOpRows').textContent = nx.rowsUntil === 0
      ? '下一步操作：'
      : `还剩 ${nx.rowsUntil} 行到下一次操作`;
    $('nextOpText').textContent = `${opTypeTextZh(nx.op.type)} · ${nx.op.textZh}`;
  } else {
    $('nextOpRows').textContent = '没有更多操作了';
    $('nextOpText').textContent = '继续匀速编织到目标行数即可。';
  }

  // needles
  const active = new Set(activeNeedles(engine));
  const hl = highlightedNeedles(engine);
  const n = project.meta.needleCount || NEEDLE_COUNT_UI;
  needleEls.forEach((el, i) => {
    const needleNo = i + 1;
    el.classList.toggle('on', active.has(needleNo));
    el.classList.toggle('hl', hl.has(needleNo));
    el.style.display = needleNo <= n ? '' : 'none';
  });

  // buttons / pause labels
  const paused = engine.paused;
  $('pauseBtn').textContent = paused ? '▶ 继续' : '⏸ 暂停';
  $('pauseBtnTop').textContent = paused ? '▶' : '⏸';
  $('plusBtn').disabled = engine.finished;
  $('plusBtn').textContent = engine.finished ? '✓ 完成' : '＋1 行';
  $('sensorChip').textContent = {
    manual: '✋ 手动模式', audio: '🎤 麦克风模式', vision: '📷 摄像头模式', fusion: '🎤📷 融合模式',
  }[settings.sensorMode] + ((audioRunning || visionRunning) ? ' · 运行中' : ' · 未启动');
  renderStats();
  refreshWakeLock();
}

function renderStats() {
  const c = fusion.counts;
  const done = engine ? completedRowsAll(engine) : 0;
  const tot = engine ? totalRowsAll(engine) : 0;
  const items = [
    [done, '已编织行数'],
    [tot ? `${Math.round((done / tot) * 100)}%` : '—', '总体进度'],
    [c.rows, '传感器计行'],
    [c.suppressedDuplicates, '重复抑制'],
    [c.loneCounts, '单传感器计行'],
    [c.uncertain, '不确定询问'],
    [c.partials, '半行(不计)'],
    [c.clicks, '咔哒忽略'],
  ];
  $('statsGrid').innerHTML = items.map(([v, l]) =>
    `<div class="stat-card"><div class="stat-num">${v}</div><div class="stat-label">${l}</div></div>`).join('');
}

function renderLog() {
  const el = $('logList');
  if (!el) return;
  el.innerHTML = logEntries.map((e) => `<li><span style="color:var(--ink-dim)">${e.t}</span> ${escapeHtml(e.msg)}</li>`).join('');
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer = null;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------------------------------------------------------------- engine actions
function maybeAnnounce() {
  if (!engine || engine.finished) return;
  const pend = pendingOps(engine);
  const doneAll = completedRowsAll(engine);
  if (pend.length) {
    const key = `cp:${pend[0].id}:${engine.sectionIndex}:${engine.completedInSection}`;
    if (announcedKey !== key) {
      announcedKey = key;
      speak(`请注意，针操作：${pend[0].textZh} 完成后点确认继续。`);
    }
    return;
  }
  const nx = nextOperation(engine);
  if (nx && (nx.rowsUntil === 3 || nx.rowsUntil === 1)) {
    const key = `cd:${nx.op.id}:${nx.rowsUntil}`;
    if (announcedKey !== key) {
      announcedKey = key;
      speak(`还剩 ${nx.rowsUntil} 行，下一次操作：${nx.op.textZh}`);
    }
  }
  if (doneAll > 0 && doneAll % 10 === 0) {
    const key = `ms:${doneAll}`;
    if (announcedKey !== key) {
      announcedKey = key;
      const sec = currentSection(engine);
      speak(`已完成第 ${doneAll} 行。当前区域 ${sec.nameZh}，第 ${engine.completedInSection} 行，共 ${sec.totalRows} 行。`);
    }
  }
}

function attemptAdvance(sourceLabel) {
  if (!engine) return;
  if (engine.paused) { addLog(`${sourceLabel}: 已暂停，忽略`); return; }
  const before = completedRowsAll(engine);
  const r = advanceRow(engine);
  if (!r.ok) {
    if (r.reason === 'checkpoint') {
      addLog(`${sourceLabel}: 到达确认点，停住等待操作确认（不自动计入下一行）`);
      render(); maybeAnnounce();
      toast('⚠️ 请先完成针操作并确认');
    }
    return;
  }
  addLog(`${sourceLabel}: 计 1 行（全局 ${completedRowsAll(engine)}/${totalRowsAll(project)}）`);
  render();
  if (engine.finished) speak('全部编织完成，恭喜！');
  else maybeAnnounce();
  scheduleSave();
  void before;
}

function doUndo() {
  if (!engine) return;
  const r = undoRow(engine);
  if (!r.ok) { toast('已经在第 0 行，无可撤销'); return; }
  render(); scheduleSave();
  if (r.crossedConfirmedOps.length) {
    const names = r.crossedConfirmedOps.map((id) => {
      for (const s of project.sections) for (const o of s.operations) if (o.id === id) return o.textZh;
      return id;
    }).join('；');
    const w = $('warnBanner');
    w.textContent = `⚠️ 撤销跨过了已确认的物理操作：${names}。请把对应针位/张力恢复到该操作之前的状态，再继续。`;
    w.classList.remove('hidden');
    speak('注意，撤销跨过了已确认的针操作，请先恢复对应针位。');
    addLog(`撤销跨过已确认操作：${r.crossedConfirmedOps.join(', ')}（需手动还原针位）`);
    setTimeout(() => w.classList.add('hidden'), 12000);
  } else {
    addLog('手动撤销 1 行');
    speak('已撤销一行。');
  }
}

function doConfirmOp() {
  if (!engine) return;
  const r = confirmOperation(engine);
  if (!r.ok) return;
  addLog(`确认操作：${r.op.textZh}`);
  render(); scheduleSave();
  speak(`已确认：${r.op.textZh}`);
  if (engine.finished) speak('全部编织完成，恭喜！');
}

function togglePause() {
  if (!engine) return;
  engine.paused = !engine.paused;
  addLog(engine.paused ? '已暂停（传感器忽略事件）' : '已继续编织');
  render(); scheduleSave();
  toast(engine.paused ? '⏸ 已暂停' : '▶ 继续编织');
}

// ---------------------------------------------------------------- uncertain ask
function showAsk(detail) {
  askQueue.push(detail);
  pumpAsk();
}

function pumpAsk() {
  const modal = $('askModal');
  if (!askQueue.length) { modal.classList.add('hidden'); return; }
  $('askDetail').textContent = askQueue[0];
  modal.classList.remove('hidden');
}

function resolveAsk(counted) {
  askQueue.shift();
  if (counted) {
    addLog('不确定事件经人工确认：计 1 行');
    attemptAdvance('人工确认');
  } else {
    addLog('不确定事件经人工确认：不计');
  }
  pumpAsk();
  scheduleSave();
}

// ---------------------------------------------------------------- decisions
function handleDecisions(decisions, sourceLabel) {
  for (const d of decisions) {
    if (d.action === 'count') {
      attemptAdvance(`${sourceLabel}${d.lone ? '(单传感器)' : ''}${d.source === 'fusion' ? '(双传感互证)' : ''}`);
    } else if (d.action === 'ask') {
      const reasonZh = {
        'marker-lost-mid-pass': '摄像头标记在云台移动中途丢失（可能被手遮挡）。',
        'near-complete-reversal': '云台接近走满又折返，无法确定是否完成一行。',
        'audio-long-burst': '麦克风持续大声较久（说话或环境噪声），不像一次完整滑行。',
        'audio-short-burst': '麦克风短促声响，无法确定是完整滑行还是误触。',
      }[d.reason] || d.reason;
      addLog(`不确定(${d.source}/${d.reason}) → 询问用户`);
      showAsk(`${reasonZh}刚才那一下，算编织了完整一行吗？`);
      speak('检测到不确定情况，刚才那一下算一行吗？请在屏幕上确认。');
    }
  }
}

// ---------------------------------------------------------------- sensors wiring
function onAudioFrame(frame) {
  // meter always reflects raw level when mic live
  const pct = Math.min(100, frame.rms * 250);
  const meter = $('audioMeter');
  if (meter) meter.style.width = `${pct}%`;
  const thr = audioThreshold(audioDet);
  const line = $('audioThreshLine');
  if (line) line.style.left = `${Math.min(100, thr * 250)}%`;
  $('audioLevelText').textContent = `音量 RMS ${frame.rms.toFixed(3)} · 阈值 ${thr.toFixed(3)} · 噪声底 ${audioDet.noiseFloor.toFixed(3)}`;

  const muted = performance.now() < ttsMutedUntil || (engine && engine.paused);
  const evs = feedAudioFrame(audioDet, { ...frame, muted });
  for (const ev of evs) handleDecisions(offerEvent(fusion, 'audio', ev), '🎤音频');
}

function onVisionSample(sample) {
  if (engine && engine.paused) {
    // Do not carry a partial traverse across a pause. Resume from a known end.
    visionDet.state = 'unknown'; visionDet.origin = null; visionDet.peakProgress = 0;
    visionDet.lostSince = null; visionDet.confidence = 1;
    return;
  }
  const evs = feedVisionSample(visionDet, sample);
  for (const ev of evs) handleDecisions(offerEvent(fusion, 'vision', ev), '📷视觉');
}

function drawOverlay(blob) {
  const video = $('camVideo');
  const canvas = $('camOverlay');
  const box = canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const W = Math.round(box.width * dpr), H = Math.round(box.height * dpr);
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  const g = canvas.getContext('2d');
  g.clearRect(0, 0, W, H);
  // object-fit: cover transform from frame fractions to canvas pixels
  const vw = video.videoWidth || 16, vh = video.videoHeight || 9;
  const scale = Math.max(W / vw, H / vh);
  const offX = (W - vw * scale) / 2, offY = (H - vh * scale) / 2;
  const X = (fx) => fx * vw * scale + offX;
  const Y = (fy) => fy * vh * scale + offY;
  const norm = (rawX) => (visionDet.mirror ? 1 - rawX : rawX);

  // boundary lines (normalized space)
  g.lineWidth = 3 * dpr;
  g.strokeStyle = '#f5a623';
  g.setLineDash([10 * dpr, 8 * dpr]);
  for (const bx of [visionDet.left, visionDet.right]) {
    g.beginPath(); g.moveTo(X(bx), Y(0)); g.lineTo(X(bx), Y(1)); g.stroke();
  }
  g.setLineDash([]);
  g.fillStyle = '#f5a623';
  g.font = `${13 * dpr}px sans-serif`;
  g.fillText('左边界', X(visionDet.left) + 4 * dpr, 18 * dpr);
  g.fillText('右边界', X(visionDet.right) - 52 * dpr, 18 * dpr);

  if (blob) {
    const x0 = X(norm(blob.minX)), x1 = X(norm(blob.maxX));
    const y0 = Y(blob.minY), y1 = Y(blob.maxY);
    g.strokeStyle = '#3ddc84'; g.lineWidth = 3 * dpr;
    g.strokeRect(Math.min(x0, x1), y0, Math.abs(x1 - x0), Math.max(6 * dpr, y1 - y0));
    g.fillStyle = '#3ddc84';
    g.beginPath();
    g.arc(X(norm(blob.x)), Y(blob.y), 6 * dpr, 0, Math.PI * 2);
    g.fill();
    $('markerStatus').textContent = `标记：检测到（画面位置 ${(norm(blob.x) * 100).toFixed(0)}%，左界 ${(visionDet.left * 100).toFixed(0)}% ～ 右界 ${(visionDet.right * 100).toFixed(0)}%）`;
  } else {
    $('markerStatus').textContent = '标记：未检测到红色胶带（检查光线/距离，或把更亮更红的胶带贴正对镜头）';
  }
}

function onBlob(blob) {
  lastBlob = blob;
  drawOverlay(blob);
}

async function startSensors(sourceLabel = '启动') {
  stopSimAuto();
  const mode = settings.sensorMode;
  fusion.mode = mode;
  const errors = [];
  try {
    if (mode === 'manual') {
      toast('当前为手动模式：用「＋1 行」按钮计数即可');
      setSensorStatus('手动模式（传感器未启动）');
      return;
    }
    if (mode === 'audio' || mode === 'fusion') {
      if (!audioSensor) {
        audioSensor = new AudioSensor({ onFrame: onAudioFrame });
      }
      if (!audioRunning) {
        await audioSensor.start();
        audioRunning = true;
        addLog('🎤 麦克风已启动（已关闭回声消除/降噪以保留云台声）');
      }
    }
    if (mode === 'vision' || mode === 'fusion') {
      if (!visionSensor) {
        visionSensor = new VisionSensor({ onSample: onVisionSample, onBlob,
          markerCalibration: { ...(settings.markerHue == null ? {} : { hue: settings.markerHue }),
            ...(settings.markerY == null ? {} : { y: settings.markerY }) },
          bounds: { left: settings.boundLeft / 100, right: settings.boundRight / 100 } });
      }
      if (!visionRunning) {
        $('camPlaceholder').style.display = 'none';
        await visionSensor.start($('camVideo'));
        visionRunning = true;
        addLog('📷 前置摄像头已启动，红色标记追踪中');
      }
    }
    setSensorStatus(`${sourceLabel}成功：${modeLabel()}运行中`);
    addLog(`传感器${sourceLabel}：${modeLabel()}`);
    toast(`✓ ${modeLabel()}已启动`);
  } catch (e) {
    errors.push(e);
    const denied = e?.name === 'NotAllowedError' || /denied|permission/i.test(String(e?.message || e));
    $('sensorError').innerHTML = denied
      ? `⚠️ 权限被拒绝：请在 Safari 中允许麦克风/摄像头（设置 → Safari → 相机与麦克风），或继续用手动模式 —— 手动计数完全可用，不受影响。`
      : `⚠️ 传感器启动失败：${escapeHtml(String(e?.message || e))}。已自动保持手动模式可用。`;
    $('sensorError').classList.remove('hidden');
    setSensorStatus('启动失败（可继续手动计数）');
    addLog(`传感器启动失败：${e?.name || e}（已降级手动）`);
  }
  render();
}

function stopSensors() {
  stopSimAuto();
  audioSensor?.stop(); audioRunning = false;
  visionSensor?.stop(); visionRunning = false;
  $('camPlaceholder').style.display = '';
  $('sensorError').classList.add('hidden');
  setSensorStatus('已停止');
  addLog('传感器已停止（手动模式仍可用）');
  render();
}

function modeLabel() {
  return { manual: '手动', audio: '麦克风', vision: '摄像头融合', fusion: '融合' }[settings.sensorMode] || settings.sensorMode;
}

function setSensorStatus(t) { $('sensorStatus').textContent = t; }

function applySensorMode() {
  fusion.mode = settings.sensorMode;
  document.querySelectorAll('input[name="sensorMode"]').forEach((r) => { r.checked = r.value === settings.sensorMode; });
  if (settings.sensorMode === 'audio' && visionRunning) { visionSensor?.stop(); visionRunning = false; $('camPlaceholder').style.display = ''; }
  if (settings.sensorMode === 'vision' && audioRunning) { audioSensor?.stop(); audioRunning = false; }
  if (settings.sensorMode === 'manual') stopSensors();
  render();
}

// ---------------------------------------------------------------- simulation
function simOffer(source, ev) {
  if (settings.sensorMode === 'manual') {
    if (ev.kind === 'pass') attemptAdvance('🧪模拟');
    else if (ev.kind === 'uncertain') showAsk('【模拟】传感器不确定，刚才那一下算编织了完整一行吗？');
    else addLog(`🧪模拟 ${source} ${ev.kind}：不计数`);
    return;
  }
  const modeForFusion = settings.sensorMode === 'fusion' ? 'fusion' : settings.sensorMode;
  const saved = fusion.mode;
  fusion.mode = modeForFusion;
  handleDecisions(offerEvent(fusion, source, ev), '🧪模拟');
  fusion.mode = saved;
}

function simFullPass() {
  const t = performance.now();
  if (settings.sensorMode === 'vision') {
    simOffer('vision', { kind: 'pass', t, confidence: 0.9 });
  } else if (settings.sensorMode === 'audio') {
    simOffer('audio', { kind: 'pass', t, confidence: 0.8 });
  } else {
    simOffer('audio', { kind: 'pass', t, confidence: 0.8 });
    setTimeout(() => simOffer('vision', { kind: 'pass', t: performance.now(), confidence: 0.9 }), 350);
  }
}

function stopSimAuto() {
  if (simAutoTimer) { clearInterval(simAutoTimer); simAutoTimer = null; }
}

// ---------------------------------------------------------------- import flow
function showImportResult(ok, errors = [], warnings = []) {
  const box = $('importResult');
  if (ok) {
    box.innerHTML = `<div class="result-ok">✅ 验证通过：${escapeHtml(pendingImport.meta.titleZh)} · ${pendingImport.sections.length} 个区域 · 共 ${totalRowsAll(pendingImport)} 行。确认无误后点下方「开始编织」。</div>`;
  } else {
    box.innerHTML = `<div class="result-err">❌ 验证未通过，请按提示修改后重试：<ul>${errors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul></div>`;
  }
  const amb = pendingImport?.ambiguities || [];
  const ambBox = $('ambiguityBox');
  if (ok && amb.length) {
    ambBox.classList.remove('hidden');
    $('ambiguityList').innerHTML = amb.map((a) =>
      `<div class="ambig-item">❓ ${escapeHtml(a.question)}${a.sourceRef ? `<div style="color:var(--ink-dim)">原文出处：${escapeHtml(a.sourceRef)}</div>` : ''}</div>`).join('');
    $('ambiguityAck').checked = false;
  } else {
    ambBox.classList.add('hidden');
  }
  if (warnings.length && ok) {
    box.innerHTML += `<div class="hint">${warnings.map(escapeHtml).join('<br>')}</div>`;
  }
  updateStartBtn();
}

function updateStartBtn() {
  const hasAmb = (pendingImport?.ambiguities?.length || 0) > 0;
  $('startProjectBtn').disabled = !pendingImport || (hasAmb && !$('ambiguityAck').checked);
}

function loadProject(p, label) {
  project = p;
  engine = createEngine(p);
  announcedKey = '';
  $('warnBanner').classList.add('hidden');
  render(); saveNow();
  addLog(`载入项目：${p.meta.titleZh}（${label}）`);
  switchView('knit');
  toast(`✓ 已载入：${p.meta.titleZh}`);
  speak(`项目已载入：${p.meta.titleZh}，从第 0 行开始。`);
}

// ---------------------------------------------------------------- tabs
function switchView(name) {
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === name));
  if (name === 'diag') renderLog();
}

// ---------------------------------------------------------------- calibration UI sync
function syncCalibrationUI() {
  $('boundLeft').value = Math.round(settings.boundLeft);
  $('boundRight').value = Math.round(settings.boundRight);
  $('boundLeftVal').textContent = `${Math.round(settings.boundLeft)}%`;
  $('boundRightVal').textContent = `${Math.round(settings.boundRight)}%`;
  visionDet.left = settings.boundLeft / 100;
  visionDet.right = settings.boundRight / 100;
  visionDet.mirror = settings.mirror;
  if (visionSensor) visionSensor.setBounds(settings.boundLeft / 100, settings.boundRight / 100);
  $('mirrorToggle').checked = settings.mirror;
  $('camVideo').style.transform = settings.mirror ? 'scaleX(-1)' : '';
  $('audioSens').value = Math.round(settings.sensitivity * 100);
  $('audioSensVal').textContent = `${settings.sensitivity.toFixed(1)}×`;
  audioDet.sensitivity = settings.sensitivity;
  $('wakeLockToggle').checked = settings.wakeLock;
  $('voiceToggle').checked = settings.voiceOn;
}

// ---------------------------------------------------------------- init
function init() {
  buildNeedleBed();
  const restored = restore();
  if (!project) {
    project = sampleProject();
    engine = createEngine(project);
  }
  visionDet.left = settings.boundLeft / 100;
  visionDet.right = settings.boundRight / 100;
  visionDet.mirror = settings.mirror;
  fusion.mode = settings.sensorMode;
  audioDet.sensitivity = settings.sensitivity;

  $('promptText').textContent = CHATGPT_PROMPT;

  // tabs
  document.querySelectorAll('.tab').forEach((t) => {
    t.addEventListener('click', () => switchView(t.dataset.view));
  });

  // knit controls
  $('plusBtn').addEventListener('click', () => attemptAdvance('✋手动'));
  $('undoBtn').addEventListener('click', doUndo);
  $('confirmOpBtn').addEventListener('click', doConfirmOp);
  $('pauseBtn').addEventListener('click', togglePause);
  $('pauseBtnTop').addEventListener('click', togglePause);
  $('askYesBtn').addEventListener('click', () => resolveAsk(true));
  $('askNoBtn').addEventListener('click', () => resolveAsk(false));
  $('voiceBtn').addEventListener('click', () => {
    settings.voiceOn = !settings.voiceOn;
    $('voiceBtn').textContent = settings.voiceOn ? '🔊' : '🔇';
    $('voiceToggle').checked = settings.voiceOn;
    if (!settings.voiceOn) { try { window.speechSynthesis?.cancel(); } catch {} }
    scheduleSave();
    toast(settings.voiceOn ? '语音提醒开' : '语音提醒关');
  });
  $('voiceBtn').textContent = settings.voiceOn ? '🔊' : '🔇';

  // import
  $('loadSampleBtn').addEventListener('click', () => {
    $('kifInput').value = JSON.stringify(sampleProjectRaw(), null, 2);
    doValidateImport();
  });
  $('validateBtn').addEventListener('click', doValidateImport);
  $('kifFile').addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    $('kifInput').value = await f.text();
    doValidateImport();
  });
  $('ambiguityAck').addEventListener('change', updateStartBtn);
  $('startProjectBtn').addEventListener('click', () => {
    if (!pendingImport) return;
    loadProject(pendingImport, '导入');
    pendingImport = null;
  });
  $('resetProgressBtn').addEventListener('click', () => {
    if (!project) return;
    engine = createEngine(project);
    announcedKey = '';
    $('warnBanner').classList.add('hidden');
    render(); saveNow();
    addLog('进度已重置为第 0 行');
    toast('进度已重置，从第 0 行开始');
  });

  // sensors
  document.querySelectorAll('input[name="sensorMode"]').forEach((r) => {
    r.addEventListener('change', () => {
      settings.sensorMode = r.value;
      scheduleSave();
      applySensorMode();
      addLog(`计数模式切换为：${modeLabel()}`);
      if (r.value !== 'manual' && (audioRunning || visionRunning)) startSensors('重启');
    });
  });
  $('sensorStartBtn').addEventListener('click', () => startSensors());
  $('sensorStopBtn').addEventListener('click', stopSensors);

  $('boundLeft').addEventListener('input', (e) => {
    settings.boundLeft = Math.min(Number(e.target.value), settings.boundRight - 5);
    if (visionDet.state === 'traversing') { visionDet.state = 'unknown'; visionDet.origin = null; visionDet.peakProgress = 0; }
    syncCalibrationUI(); scheduleSave();
  });
  $('boundRight').addEventListener('input', (e) => {
    settings.boundRight = Math.max(Number(e.target.value), settings.boundLeft + 5);
    if (visionDet.state === 'traversing') { visionDet.state = 'unknown'; visionDet.origin = null; visionDet.peakProgress = 0; }
    syncCalibrationUI(); scheduleSave();
  });
  $('mirrorToggle').addEventListener('change', (e) => {
    settings.mirror = e.target.checked;
    syncCalibrationUI(); scheduleSave();
    addLog(`镜像坐标：${settings.mirror ? '开' : '关'}`);
  });
  $('calibLeftBtn').addEventListener('click', () => calibrateEnd('left'));
  $('calibRightBtn').addEventListener('click', () => calibrateEnd('right'));
  $('calibMarkerBtn').addEventListener('click', () => {
    if (!visionSensor || !lastBlob) { toast('先启动摄像头并让标记出现在画面中'); return; }
    const calibration = visionSensor.calibrateMarkerAt(lastBlob.x, lastBlob.y);
    if (!calibration || calibration.minS > 0.75) { toast('当前像素不够鲜艳，请让镜头对准粉/洋红标记再试'); return; }
    settings.markerHue = calibration.hue;
    settings.markerY = calibration.y;
    visionSensor.previousBlob = null;
    addLog(`摄像头标记颜色已校准：HSV 色相 ${calibration.hue.toFixed(0)}°`);
    scheduleSave();
    toast('标记颜色已校准');
  });
  $('audioSens').addEventListener('input', (e) => {
    settings.sensitivity = Number(e.target.value) / 100;
    syncCalibrationUI(); scheduleSave();
  });
  $('calibNoiseBtn').addEventListener('click', calibrateNoise);
  $('wakeLockToggle').addEventListener('change', (e) => {
    settings.wakeLock = e.target.checked; scheduleSave(); refreshWakeLock();
  });
  $('voiceToggle').addEventListener('change', (e) => {
    settings.voiceOn = e.target.checked;
    $('voiceBtn').textContent = settings.voiceOn ? '🔊' : '🔇';
    scheduleSave();
  });

  // simulation
  $('simFullBtn').addEventListener('click', () => { simFullPass(); addLog('🧪模拟完整一行'); });
  $('simPartialBtn').addEventListener('click', () => {
    simOffer('vision', { kind: 'partial', t: performance.now(), progress: 0.4 });
    addLog('🧪模拟半行（应不计数）');
  });
  $('simOccludedBtn').addEventListener('click', () => {
    simOffer('vision', { kind: 'uncertain', t: performance.now(), reason: 'marker-lost-mid-pass', progress: 0.55 });
    addLog('🧪模拟遮挡（应弹窗询问）');
  });
  $('simClickBtn').addEventListener('click', () => {
    simOffer('audio', { kind: 'click', t: performance.now(), durationMs: 90 });
    addLog('🧪模拟调针咔哒（应不计数）');
  });
  $('simAutoBtn').addEventListener('click', () => {
    stopSimAuto();
    let n = 0;
    addLog('🧪自动模拟开始：10 行');
    simFullPass(); n++;
    simAutoTimer = setInterval(() => {
      if (n >= 10) { stopSimAuto(); addLog('🧪自动模拟结束'); return; }
      simFullPass(); n++;
    }, 1300);
  });

  // diagnostics
  $('exportLogBtn').addEventListener('click', exportLog);
  $('clearLogBtn').addEventListener('click', () => { logEntries = []; renderLog(); scheduleSave(); });
  $('factoryResetBtn').addEventListener('click', () => {
    if (confirm('确定恢复出厂？本机项目、进度与设置将被清空。')) {
      localStorage.removeItem(STORE_KEY);
      location.reload();
    }
  });

  // help
  $('copyPromptBtn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(CHATGPT_PROMPT);
      toast('✓ 提示词已复制，去粘贴给 ChatGPT 并附上 PDF');
    } catch {
      toast('复制失败，请长按下方文字手动复制');
    }
  });

  // fusion lone-timeout ticker
  setInterval(() => {
    if (settings.sensorMode === 'fusion') {
      handleDecisions(tickFusion(fusion, performance.now()), '⏱融合超时');
    }
  }, 250);

  applySensorMode();
  syncCalibrationUI();
  render();
  renderLog();
  if (restored) addLog('已恢复本机进度');
  else addLog('首次启动：已载入内置示例围巾，可直接试编织或先点「＋1 行」');
  saveNow();

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => { /* offline cache is progressive enhancement */ });
    });
  }
}

function sampleProjectRaw() {
  // raw sample JSON for the import box (validated copy lives in kif.js)
  return JSON.parse(JSON.stringify({
    kifVersion: '1.0',
    meta: { titleZh: '示例围巾（两片平针）', title: 'Sample scarf', machine: 'Silver Reed LK150', needleCount: 150, source: 'KnitPilot 内置示例（虚构，仅供试用）' },
    sections: [
      {
        id: 'body', nameZh: '围巾主体', totalRows: 40, initialNeedles: { from: 36, to: 115 },
        operations: [
          { id: 'cast-on', type: 'castOn', afterRows: 0, needles: { from: 36, to: 115 }, textZh: '起针：36–115 号针全部推到工作位（B位），挂线起针' },
          { id: 'tension-5', type: 'tension', afterRows: 0, params: { tension: 5 }, textZh: '张力拨盘拨到 5' },
          { id: 'inc-20', type: 'increase', afterRows: 20, needles: { list: [35, 116] }, params: { description: '在两侧各加 1 针（35 号与 116 号），新针推到工作位' }, textZh: '加针：第 20 行后，在 35 号与 116 号各加 1 针' },
        ],
      },
      {
        id: 'finish', nameZh: '收针结束', totalRows: 2, initialNeedles: { from: 35, to: 116 },
        operations: [
          { id: 'bind-off', type: 'bindOff', afterRows: 2, needles: { from: 35, to: 116 }, textZh: '收针：编织 2 行后，按说明书方法收针下机' },
        ],
      },
    ],
  }));
}

function doValidateImport() {
  const text = $('kifInput').value.trim();
  if (!text) { showImportResult(false, ['请先粘贴 KIF JSON，或点击「载入内置示例」']); return; }
  const r = parseKifJson(text);
  pendingImport = r.ok ? r.project : null;
  showImportResult(r.ok, r.errors, r.warnings);
  addLog(r.ok ? `导入验证通过：${r.project.meta.titleZh}` : `导入验证失败：${r.errors[0] || ''}`);
}

function calibrateEnd(side) {
  if (!lastBlob) { toast('还没检测到红色标记，先启动摄像头并对准标记'); return; }
  const normX = visionDet.mirror ? 1 - lastBlob.x : lastBlob.x;
  const pct = Math.round(normX * 100);
  if (side === 'left') settings.boundLeft = Math.max(0, Math.min(pct, settings.boundRight - 5));
  else settings.boundRight = Math.min(100, Math.max(pct, settings.boundLeft + 5));
  syncCalibrationUI(); scheduleSave();
  addLog(`标定${side === 'left' ? '左' : '右'}边界：${pct}%（当前标记位置）`);
  toast(`✓ ${side === 'left' ? '左' : '右'}边界已标定为 ${pct}%`);
}

async function calibrateNoise() {
  try {
    if (!audioSensor) audioSensor = new AudioSensor({ onFrame: onAudioFrame });
    const wasRunning = audioRunning;
    if (!audioRunning) { await audioSensor.start(); audioRunning = true; }
    toast('🎙️ 录制环境噪声 3 秒，请保持安静…');
    const frames = await audioSensor.calibrateFloor(3000);
    const floor = calibrateAudioFloor(audioDet, frames);
    addLog(`环境噪声标定完成：噪声底 RMS ${floor.toFixed(3)}，阈值 ${audioThreshold(audioDet).toFixed(3)}（${frames.length} 帧）`);
    toast(`✓ 噪声底 ${floor.toFixed(3)}，阈值 ${audioThreshold(audioDet).toFixed(3)}`);
    if (!wasRunning && settings.sensorMode !== 'audio' && settings.sensorMode !== 'fusion') {
      audioSensor.stop(); audioRunning = false;
    }
    render();
  } catch (e) {
    toast(`麦克风启动失败：${e?.name || '未知错误'}，请检查权限`);
    addLog(`环境噪声标定失败：${e?.name || e}`);
  }
}

function exportLog() {
  const payload = {
    exportedAt: new Date().toISOString(),
    project: project?.meta,
    progress: engine ? { ...serializeProgress(engine), completedAll: completedRowsAll(engine) } : null,
    fusionCounts: fusion.counts,
    settings,
    log: logEntries,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `knitpilot-diagnostics-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
}

init();
