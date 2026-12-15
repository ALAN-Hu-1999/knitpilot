// KnitPilot — KIF (Knitting Instruction Format) v1.0
// Pure module: schema validation + normalization. No DOM/browser APIs.
// Spec: docs/KIF-SPEC.md

export const KIF_VERSION = '1.0';
export const DEFAULT_NEEDLE_COUNT = 150; // Silver Reed LK150

export const OP_TYPES = new Set([
  'castOn', 'bindOff', 'selectNeedles', 'increase', 'decrease', 'transfer',
  'needlePosition', 'yarnChange', 'tension', 'hold', 'partialKnit',
  'nonCountingPass', 'note',
]);

// Ops that physically change the machine and therefore block counting until confirmed.
export const CONFIRM_OP_TYPES = new Set([
  'castOn', 'bindOff', 'selectNeedles', 'increase', 'decrease', 'transfer',
  'needlePosition', 'yarnChange', 'tension', 'hold', 'bindOff',
]);

const OP_TEXT_ZH = {
  castOn: '起针',
  bindOff: '收针',
  selectNeedles: '选针',
  increase: '加针',
  decrease: '减针',
  transfer: '移针',
  needlePosition: '针位调整',
  yarnChange: '换线',
  tension: '张力调整',
  hold: '休针/等待',
  partialKnit: '部分编织',
  nonCountingPass: '不计数云台移动',
  note: '说明',
};

export function opTypeTextZh(type) {
  return OP_TEXT_ZH[type] || type;
}

function isInt(v) { return Number.isInteger(v); }

function needleRangeToList(spec, needleCount, errs, where) {
  if (Array.isArray(spec?.list)) {
    for (const n of spec.list) {
      if (!isInt(n) || n < 1 || n > needleCount) {
        errs.push(`${where}: 针号 ${n} 超出范围 1–${needleCount}`);
      }
    }
    return [...new Set(spec.list.filter((n) => isInt(n) && n >= 1 && n <= needleCount))].sort((a, b) => a - b);
  }
  if (isInt(spec?.from) && isInt(spec?.to)) {
    const { from, to } = spec;
    if (from < 1 || to > needleCount || from > to) {
      errs.push(`${where}: 针范围 ${from}–${to} 无效（超出范围，应为 1–${needleCount} 且起始 ≤ 结束）`);
      return [];
    }
    const out = [];
    for (let n = from; n <= to; n++) out.push(n);
    return out;
  }
  if (spec?.everyOther === true && isInt(spec?.from) && isInt(spec?.to)) {
    const out = [];
    for (let n = spec.from; n <= spec.to; n += 2) out.push(n);
    return out;
  }
  errs.push(`${where}: 需要 list 数组，或 from/to 范围`);
  return [];
}

/**
 * Validate + normalize a parsed KIF object.
 * Returns { ok, errors:[], warnings:[], project|null }
 * project has needle lists materialized for fast engine use.
 */
export function validateKif(input) {
  const errors = [];
  const warnings = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['顶层必须是 JSON 对象'], warnings, project: null };
  }
  if (input.kifVersion !== KIF_VERSION) {
    errors.push(`kifVersion 必须是 "${KIF_VERSION}"，当前为 ${JSON.stringify(input.kifVersion)}`);
  }
  const needleCount = input.meta?.needleCount ?? DEFAULT_NEEDLE_COUNT;
  if (!isInt(needleCount) || needleCount < 1 || needleCount > 400) {
    errors.push(`meta.needleCount 必须是 1–400 的整数，当前为 ${JSON.stringify(input.meta?.needleCount)}`);
  }
  if (!Array.isArray(input.sections) || input.sections.length === 0) {
    return { ok: false, errors: [...errors, 'sections 必须是非空数组'], warnings, project: null };
  }

  const sections = [];
  const ambiguities = [];

  input.sections.forEach((rawSec, si) => {
    const where = `第 ${si + 1} 个区域「${rawSec?.nameZh || rawSec?.id || si + 1}」`;
    if (!rawSec || typeof rawSec !== 'object') { errors.push(`${where}: 必须是对象`); return; }
    const totalRows = rawSec.totalRows;
    if (!isInt(totalRows) || totalRows < 1 || totalRows > 100000) {
      errors.push(`${where}: totalRows 必须是 1–100000 的整数，当前为 ${JSON.stringify(totalRows)}`);
    }
    const initErrs = [];
    let initialNeedles = [];
    if (rawSec.initialNeedles) {
      initialNeedles = needleRangeToList(rawSec.initialNeedles, needleCount, initErrs, `${where}.initialNeedles`);
      errors.push(...initErrs);
      if (rawSec.initialNeedles.from !== undefined && rawSec.initialNeedles.to !== undefined
          && rawSec.initialNeedles.step !== undefined && rawSec.initialNeedles.step !== 1
          && rawSec.initialNeedles.step !== 2) {
        errors.push(`${where}.initialNeedles.step 只支持 1 或 2`);
      }
      if (rawSec.initialNeedles.step === 2 && !initialNeedles.length) {
        const out = [];
        for (let n = rawSec.initialNeedles.from; n <= rawSec.initialNeedles.to; n += 2) out.push(n);
        initialNeedles = out;
      }
    }

    const rawOps = Array.isArray(rawSec.operations) ? rawSec.operations : [];
    const ops = [];
    rawOps.forEach((rawOp, oi) => {
      const opWhere = `${where} 操作 ${oi + 1}`;
      if (!rawOp || typeof rawOp !== 'object') { errors.push(`${opWhere}: 必须是对象`); return; }
      const type = rawOp.type;
      if (!OP_TYPES.has(type)) {
        errors.push(`${opWhere}: type "${type}" 不支持。支持：${[...OP_TYPES].join('、')}`);
        return;
      }
      const afterRows = rawOp.afterRows;
      if (!isInt(afterRows) || afterRows < 0 || (isInt(totalRows) && afterRows > totalRows)) {
        errors.push(`${opWhere}: afterRows 必须是 0–${totalRows} 的整数，当前为 ${JSON.stringify(afterRows)}`);
        return;
      }
      const opErrs = [];
      let needles = null;
      if (rawOp.needles !== undefined && rawOp.needles !== null) {
        needles = needleRangeToList(
          Array.isArray(rawOp.needles) ? { list: rawOp.needles } : rawOp.needles,
          needleCount, opErrs, `${opWhere}.needles`);
      }
      errors.push(...opErrs);

      let toNeedles = null;
      if (rawOp.toNeedles !== undefined && rawOp.toNeedles !== null) {
        const toErrs = [];
        toNeedles = needleRangeToList(
          Array.isArray(rawOp.toNeedles) ? { list: rawOp.toNeedles } : rawOp.toNeedles,
          needleCount, toErrs, `${opWhere}.toNeedles`);
        errors.push(...toErrs);
      }
      if (type === 'transfer') {
        if (!needles?.length) errors.push(`${opWhere}: 移针操作必须指定 needles（移出针号）`);
        if (!toNeedles?.length) errors.push(`${opWhere}: 移针操作必须指定 toNeedles（移入针号）`);
        if (needles?.length && toNeedles?.length && needles.length !== toNeedles.length) {
          errors.push(`${opWhere}: 移针源与目标数量不一致（${needles.length} → ${toNeedles.length}）`);
        }
      }
      const ambiguity = rawOp.ambiguity && typeof rawOp.ambiguity === 'object'
        ? { question: String(rawOp.ambiguity.question || '此操作存在歧义，请确认'), sourceRef: rawOp.ambiguity.sourceRef || null }
        : null;
      if (ambiguity) {
        ambiguities.push({
          sectionId: rawSec.id || `section-${si + 1}`,
          opId: rawOp.id || `${rawSec.id || 's'}-op${oi + 1}`,
          question: ambiguity.question,
          sourceRef: ambiguity.sourceRef || rawOp.sourceRef || null,
        });
        warnings.push(`${opWhere}: 存在歧义未决（${ambiguity.question}）`);
      }
      const requiresConfirmation = rawOp.requiresConfirmation ?? CONFIRM_OP_TYPES.has(type);
      ops.push({
        id: rawOp.id || `${rawSec.id || 's'}-op${oi + 1}`,
        type,
        afterRows,
        needles,
        toNeedles,
        params: rawOp.params && typeof rawOp.params === 'object' ? rawOp.params : {},
        textZh: rawOp.textZh || defaultOpTextZh(type, needles, rawOp.params),
        textEn: rawOp.textEn || null,
        requiresConfirmation: Boolean(requiresConfirmation),
        sourceRef: rawOp.sourceRef || null,
        ambiguity,
      });
    });

    ops.sort((a, b) => a.afterRows - b.afterRows);
    sections.push({
      id: rawSec.id || `section-${si + 1}`,
      nameZh: rawSec.nameZh || rawSec.nameEn || `区域 ${si + 1}`,
      nameEn: rawSec.nameEn || null,
      totalRows: isInt(totalRows) ? totalRows : 0,
      initialNeedles,
      operations: ops,
    });
  });

  if (Array.isArray(input.ambiguities)) {
    for (const a of input.ambiguities) {
      if (a && typeof a === 'object' && a.question) {
        ambiguities.push({ sectionId: a.sectionId || null, opId: a.opId || null, question: String(a.question), sourceRef: a.sourceRef || null });
      }
    }
  }

  const ok = errors.length === 0;
  const project = ok ? {
    kifVersion: KIF_VERSION,
    meta: {
      title: input.meta?.title || '未命名项目',
      titleZh: input.meta?.titleZh || input.meta?.title || '未命名项目',
      machine: input.meta?.machine || 'Silver Reed LK150',
      needleCount,
      source: input.meta?.source || null,
      notes: input.meta?.notes || null,
    },
    sections,
    ambiguities,
  } : null;
  return { ok, errors, warnings, project };
}

export function defaultOpTextZh(type, needles, params = {}) {
  const range = needles && needles.length
    ? (needles.length === 1 ? `${needles[0]}号针` : `${needles[0]}–${needles[needles.length - 1]}号针`)
    : '';
  switch (type) {
    case 'castOn': return `起针：${range || params.description || '按说明起针'}`;
    case 'bindOff': return `收针：${range || params.description || '按说明收针'}`;
    case 'selectNeedles': return `选针：${range} 推到工作位`;
    case 'increase': return `加针：${params.description || range}`;
    case 'decrease': return `减针：${params.description || range}`;
    case 'transfer': return `移针：${range}`;
    case 'needlePosition': return `针位调整：${params.description || ''}`;
    case 'yarnChange': return `换线：${params.description || ''}`;
    case 'tension': return `张力：${params.description || ''}`;
    case 'hold': return `休针等待：${range}`;
    case 'partialKnit': return `部分编织：${params.description || range}`;
    case 'nonCountingPass': return `云台移动（不计数）：${params.description || ''}`;
    case 'note': return params.description || '说明';
    default: return OP_TEXT_ZH[type] || type;
  }
}

/** Parse JSON text → validate. Returns { ok, errors, warnings, project } */
export function parseKifJson(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { ok: false, errors: [`JSON 解析失败：${e.message}。请检查括号、引号是否完整。`], warnings: [], project: null };
  }
  return validateKif(data);
}

/** Built-in sample: simple scarf, completable end-to-end. */
export const SAMPLE_KIF = {
  kifVersion: '1.0',
  meta: {
    titleZh: '示例围巾（两片平针）',
    title: 'Sample scarf',
    machine: 'Silver Reed LK150',
    needleCount: 150,
    source: 'KnitPilot 内置示例（虚构，仅供试用计数与确认流程）',
    notes: '针号从操作者左侧 1 到右侧 150。区域 1 起针 80 针编织 40 行，中途加针；区域 2 收针。',
  },
  sections: [
    {
      id: 'body',
      nameZh: '围巾主体',
      nameEn: 'Scarf body',
      totalRows: 40,
      initialNeedles: { from: 36, to: 115 },
      operations: [
        {
          id: 'cast-on', type: 'castOn', afterRows: 0,
          needles: { from: 36, to: 115 },
          textZh: '起针：36–115 号针全部推到工作位（B位），挂线起针',
          sourceRef: '示例说明',
        },
        {
          id: 'tension-5', type: 'tension', afterRows: 0,
          params: { tension: 5 },
          textZh: '张力拨盘拨到 5',
        },
        {
          id: 'inc-20', type: 'increase', afterRows: 20,
          needles: { list: [35, 116] },
          params: { description: '在两侧各加 1 针（35 号与 116 号），新针推到工作位' },
          textZh: '加针：第 20 行后，在 35 号与 116 号各加 1 针',
        },
      ],
    },
    {
      id: 'finish',
      nameZh: '收针结束',
      nameEn: 'Bind-off',
      totalRows: 2,
      initialNeedles: { from: 35, to: 116 },
      operations: [
        {
          id: 'every-other', type: 'note', afterRows: 0,
          requiresConfirmation: false,
          textZh: '提示：每隔一针编织时，把其余针先推到休针位（E 附近），注意张力拨号 10 以上时为隔针编织',
        },
        {
          id: 'bind-off', type: 'bindOff', afterRows: 2,
          needles: { from: 35, to: 116 },
          textZh: '收针：编织 2 行后，按说明书方法收针下机',
        },
      ],
    },
  ],
};

export function sampleProject() {
  const r = validateKif(JSON.parse(JSON.stringify(SAMPLE_KIF)));
  return r.project;
}
