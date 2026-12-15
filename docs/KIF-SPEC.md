# KIF — Knitting Instruction Format（针织指令格式）v1.0

KIF 是 KnitPilot 使用的版本化 JSON 格式，把教程 PDF 里的自然语言针织指令
转换成机器可执行、无歧义的步骤序列。设计原则：**不许猜测** —— 原文含糊处
必须显式标记 `ambiguity`，由用户确认后才可开始编织。

## 顶层结构

```json
{
  "kifVersion": "1.0",
  "meta": {
    "titleZh": "项目中文名",
    "title": "English title",
    "machine": "Silver Reed LK150",
    "needleCount": 150,
    "source": "来源：文件名 / 页码范围",
    "notes": "总体说明（含针号换算依据）"
  },
  "sections": [ /* 至少一个区域 */ ],
  "ambiguities": [ /* 可选：顶层汇总，与各操作内的 ambiguity 二选一或并存 */ ]
}
```

## 区域（section）

| 字段 | 说明 |
|---|---|
| `id` | 区域唯一 id（必填建议） |
| `nameZh` / `nameEn` | 区域名（界面主显示中文） |
| `totalRows` | 本区域总行数，整数 1–100000（必填） |
| `initialNeedles` | 初始针：`{"from":36,"to":115}`、`{"list":[..]}` 或隔针 `{"from":..,"to":..,"step":2}` |
| `operations` | 操作数组（可为空）；按 `afterRows` 排序执行 |

## 操作（operation）

| 字段 | 说明 |
|---|---|
| `id` | 操作唯一 id |
| `type` | 见下表（必填） |
| `afterRows` | **本区域已编织满该行数后**执行。`0` = 区域开始前（如起针、张力）；`= totalRows` = 最后一行之后（如收针）。范围 0–totalRows |
| `needles` | 涉及针号：`{"from","to"}` / `{"list":[...]}` / `{"everyOther":true,"from","to"}` |
| `toNeedles` | 移针的目标针（仅 `transfer`，与 `needles` 数量必须相等），同样支持 range/list |
| `params` | 类型相关参数，如 `{"tension":5}`、`{"position":"B"}`、`{"description":"..."}` |
| `textZh` | 面向操作者的大字中文指令（缺省时由类型+针号自动生成） |
| `textEn` | 英文版（可选） |
| `requiresConfirmation` | 是否需人工确认才可继续计数。缺省：物理操作（起针/收针/选针/加针/减针/移针/针位/换线/张力/休针）为 `true`，`note`/`partialKnit`/`nonCountingPass` 为 `false` |
| `sourceRef` | 原文出处，如 `"p.12 第3段"` / `"PDF 第5页表格第2行"` |
| `ambiguity` | `{"question":"待确认问题","sourceRef":"出处"}` —— 存在则导入后必须由用户勾选确认 |

### type 取值

| type | 中文 | 对针床的影响（引擎回放） |
|---|---|---|
| `castOn` | 起针 | needles 加入工作针 |
| `bindOff` | 收针 | needles 移出 |
| `selectNeedles` | 选针 | needles 加入工作针 |
| `increase` | 加针 | needles 加入新针 |
| `decrease` | 减针 | needles 移出 |
| `transfer` | 移针 | needles 移出，toNeedles 加入 |
| `needlePosition` | 针位调整 | 无针集合变化（params.position 记录 A/B/C/D/E/H） |
| `yarnChange` | 换线 | 无 |
| `tension` | 张力调整 | 无（params.tension） |
| `hold` | 休针等待 | 无集合变化；界面高亮涉及针 |
| `partialKnit` | 部分编织 | 无（仅提示；云台行程判定按当前区域边界） |
| `nonCountingPass` | 不计数云台移动 | 无；明确告诉用户此趟不计行 |
| `note` | 说明 | 无 |

## 针号约定（LK150）

- 针号 1–150，**操作者面对机器时从左到右**编号（与机身刻度一致）。
- “中央 N 针”需换算为绝对针号，依据写入区域或 `meta.notes`（150 针居中：如中央 40 针 = 56–95）。
- 换算口径有歧义时（如含不含边针）必须标 `ambiguity`，不许自行决定。

## 校验规则（KnitPilot 导入时执行）

- `kifVersion` 必须为 `"1.0"`；`needleCount` 必须为 1–400 整数（LK150 默认 150）。
- 针号必须在 1–needleCount 内，range 起始 ≤ 结束；`transfer` 源/目标数量相等。
- `afterRows` 必须为 0–totalRows 整数；`type` 必须为上表 13 种之一。
- 校验失败返回逐条可行动的中文错误（含出错区域/操作序号与期望范围）。
- 含 `ambiguity` 时导入成功但界面强制人工确认（勾选后才能开始）。

## 执行语义（引擎）

- 状态 = 区域序号 + 区内已完成行 + 已确认操作集；针床状态由初始针 +
  已确认操作**回放推导**，因此撤销天然一致。
- 到达确认型操作的 `afterRows` 边界时，计数冻结（手动＋1 与自动传感器都停），
  界面红色确认条 + 中文语音念出指令，确认后继续。
- 撤销（Undo）若跨过已确认的物理操作，引擎撤销该操作并**警告用户在机器上
  手动恢复对应针位/张力**；重新走到该边界时确认点会再次出现。
- 区域在 `totalRows` 行完成且行尾操作确认后自动切换下一区域；
  全部区域完成则结束（语音祝贺，见界面）。

## 示例

见 [`../samples/sample-scarf.kif.json`](../samples/sample-scarf.kif.json)
（与 App 内置示例一致：两区域、42 行、起针/张力/加针/收针确认点）。
完整转换提示词见 [`CHATGPT-PROMPT.md`](./CHATGPT-PROMPT.md)。
