<img src="assets/icon.svg" width="64" height="64" alt="">

# KnitPilot

Created in [T3 Code](https://t3.codes).

面向 Silver Reed LK150 平针机的无手编织助手（iPhone PWA）：导入教程指令 →
自动计数行数 → 针操作确认点 + 中文语音 → 进度自动保存。摄像头（红胶带标记）+
麦克风（云台滑行声）双传感融合，也可全手动。所有数据只在本机处理，无账号、无云同步、无付费服务。

## 在 iPhone 上用（演示）

1. 用 iPhone Safari 打开演示 URL（交付报告中的地址）。
2. 分享按钮 →「添加到主屏幕」→ 从主屏幕图标打开（全屏、图标为纱线球）。
3. 横放手机立在针床对面支架上：屏幕大字、自动计数；首次请按下面顺序：
   - 「编织」页先手动 ＋1 试一遍确认点流程；
   - 「传感器」页标定（红标记左右端、环境噪声 3 秒），再逐项切到音频/摄像头/融合。

## 本地运行（可复现）

零构建、零依赖（Node ≥ 18 仅用于静态服务器与测试）：

```bash
node tools/serve.mjs            # http://localhost:4173 （或 PORT=8080 node tools/serve.mjs）
node --test tests/engine.test.mjs tests/detectors.test.mjs   # 逻辑回归测试（24 项）
```

> 摄像头/麦克风需要 HTTPS 或 localhost 安全上下文：`localhost` 可直接测权限；
> 局域网 IP 的 http 访问会被浏览器拒绝，部署到 HTTPS 静态托管即可。

## 永久部署（任选其一，均为免费静态托管）

```bash
# Surge（需免费账号，免卡）：npm i -g surge && surge .
# Vercel（需账号）：npm i -g vercel && vercel --prod
# 或把本目录推到任意 HTTPS 静态主机（Cloudflare Pages / GitHub Pages / Netlify Drop）
```

## 项目结构

```
index.html              PWA 外壳与四个视图（编织/导入/传感器/诊断/帮助）
css/styles.css          大字高对比样式
js/kif.js               KIF v1.0 校验/归一化 + 内置示例
js/engine.js            执行引擎（回放推导针床状态，撤销一致）
js/detectors.js         纯逻辑：音频/视觉/融合判定状态机（可单测）
js/sensors.js           浏览器适配：麦克风帧 + 摄像头红标记检测
js/app.js               UI 装配、持久化、语音、WakeLock、标定与模拟
tools/serve.mjs         零依赖静态服务器
tools/make-icons.mjs    零依赖 PNG 图标生成
tools/analyze_audio.py  离线真实录音包络分析（见 docs/RESEARCH.md）
tests/                  Node 逻辑测试（引擎 + 检测器 + 融合）
samples/sample-scarf.kif.json   示例项目（粘贴到导入页即可试）
docs/KIF-SPEC.md        KIF 格式规范
docs/CHATGPT-PROMPT.md  ChatGPT 转换提示词
docs/RESEARCH.md        LK150 调研与真实音频评测（含局限）
docs/VALIDATION-CHECKLIST.md  真机验证清单
research/audio/         参考视频音频与自动标定片段（大文件已 gitignore）
```

## 使用流程（完整版）

1. 教程 PDF 上传 ChatGPT，附《docs/CHATGPT-PROMPT.md》提示词 → 得到 KIF JSON。
2. JSON 粘贴到「导入」页 → 验证（错误逐条定位；含糊处以歧义清单强制人工确认）。
3. 「开始编织」→ 大字看板：当前行/总量、距下个操作还剩几行、针床高亮、确认点大按钮。
4. 自动模式（可选）：传感器页标定后启动；不确定时 App 停下询问，绝不默默改错行。
5. 进度自动存本机；关页重开继续；诊断页可导出日志。

## 诚实边界

- 手动模式完整可用（发布门槛）；自动计数为实验功能，真机表现以
  `docs/VALIDATION-CHECKLIST.md` 实测为准。
- 未在真实 iPhone / LK150 上验证过（机器明天到位）；真实录音评测见 RESEARCH.md，
  其中标签为自动包络生成、无真值，不存在“准确率”虚报。
