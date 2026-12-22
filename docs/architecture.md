# 架构说明

## 1. 总体结构

```
┌─────────────────────────────────────────────────────────────┐
│                        安卓 APK（Capacitor 8）                │
│  ┌───────────────────────────────────────────────────────┐  │
│  │  WebView（https://localhost，加载 assets/public）       │  │
│  │  ┌─────────────────────────────────────────────────┐  │  │
│  │  │ index.html + src/main.js（界面状态机）           │  │  │
│  │  │   ├─ src/ui/          图标、裁剪画布控件          │  │  │
│  │  │   └─ src/lib/         纯逻辑：warp / ocr / tts /  │  │  │
│  │  │                        history / settings / updater│  │  │
│  │  └──────────────┬───────────────────────┬──────────┘  │  │
│  │                 │ fetch（直连）          │ IndexedDB    │  │
│  └─────────────────┼───────────────────────┼─────────────┘  │
│                    │                       ▼                 │
│   @capgo/capacitor-updater                      设备本地存储  │
└────────────────────┼─────────────────────────────────────────┘
                     ▼
        MiniMax 国内站 https://api.minimaxi.com
          POST /v1/chat/completions   （识字 OCR / 检测连接）
          POST /v1/t2a_v2             （语音合成，返回 hex 编码 MP3）
```

### 为什么是“Web 核心 + Capacitor 外壳”

- 业务全部在 Web 层：裁剪算法（Canvas）、识字请求、TTS 播放、IndexedDB 历史、设置与更新调度都是与平台无关的 JS。
- 安卓只需一个壳：`android/` 由 `npx cap add android` 生成，只做 WebView 容器 + 系统桥接（文件选择由 Capacitor 默认机制处理，WebView 内 `<input type="file">` 自动接到系统相机/相册）。
- 同一份 `dist/` 既能作为 PWA 部署，也能打进 APK；热更新包也是同一份 `dist/` 的 zip。
- 未来 iOS 可直接 `npx cap add ios` 复用；小程序需要另写界面，但 `src/lib/` 里除 DOM 外的纯逻辑（`warp.js`、`text.js`、`prompts.js`、`format.js`、`errors.js`）与请求形状、存储字段都可照搬。

## 2. 界面状态机（`src/main.js`）

`PhotoReaderApp` 单类驱动全部界面。状态字段：`screen`（home / crop / result / history / detail / settings）、`current`（当前阅读：照片、文字、分片音频）、`detail`、`crop`、`player`、`settings`、`updateStatus`、`connectionTest`。

- `go(screen)` 切换屏幕并重新渲染；`render()` → `renderScreen()` → `renderHome/renderCrop/renderResult/renderHistory/renderDetail/renderSettings`。
- 所有按钮与控件通过 `data-action` 委托到 `handleAction(action, target)`（`pick-camera`、`pick-gallery`、`crop-submit`、`crop-resubmit`、`crop-reset`、`crop-retake`、`cycle-theme`、`player-toggle`、`player-speed`、`player-restart`、`speed-fine-down`、`speed-fine-up`、`retry-ocr`、`retry-tts`、`open-detail`、`detail-delete`、`detail-synth`、`detail-resynth`、`save-settings`、`test-connection`、`check-update`、`clear-history` 等）。
- 每次任务用 `runToken` 与 `AbortController` 控制取消：点“重新拍摄/返回”会中断在途的识字或语音请求。
- 页面栈与返回键：进入 crop / result / detail 时 `pushHistory`（`history.pushState`），监听 `popstate` → `handleBack`，依次关闭弹层 → 语速面板 → 裁剪回首页 → 结果回裁剪（有裁剪上下文时）→ 详情回历史 → 设置 / 历史回首页。
- 主题：`applyTheme` 把 `settings.theme`（`system / light / dark`）写到 `<html data-theme>`；`system` 用 `matchMedia('(prefers-color-scheme: dark)')` 并监听变化；`cycle-theme` 按钮循环三态 `system → light → dark`。

### 一次完整流程

1. **选图**（`handleFile`）：`loadImageFile` 解码图片 → `createSourceCanvas` 缩到最长边 ≤ 2400 → `detectDocumentQuad` 自动找书页 / 展板边框（找不到退回 5.5% 内缩）→ 进入裁剪屏（背景图 + 自动四角）；**同时立刻**按自动四角裁剪并进入后台识别（`beginRecognition(crop, { reveal:false })`），不等用户确认。
2. **裁剪**（`CropView` + `handleCropSubmit` / `crop-resubmit`）：拖动角点，`isConvexQuad` 校验不自交且边长 ≥ 24px → `cropQuadToCanvas` 单应变换拉正，输出最长边限制在 2000px 内、最短不低于 900px → `canvasToJpegBlob`（0.88）与 `canvasToJpegDataUrl`（0.9）。裁剪页显示后台状态（已识别 / 合成中 / 就绪），拖动后标脏；点“重新识别”按当前边框重跑，点“重置”恢复自动边框。
3. **识字**（`runOcr`）：先把照片、缩略图与占位文字写入历史，再按精度档位调 MiniMax-M3：`auto` 先 1400px，结果不可靠（字数过少 / ≥2 个〔?〕 /〔无文字〕）自动改 2000px 重跑；`fast` 1400px、`hd` 2000px。成功则清洗文本、生成标题摘要、更新历史并累计用量；无文字提示重拍；失败保留记录并可重试（`retry-ocr`）。
4. **语音**（`runTts`）：`readingSegments` 把正文按句切成每句 ≤ 120 字 → 逐句调 `t2a_v2`（`speech-2.8-hd`，44.1kHz/128kbps）→ 每句返回即 `player.beginStream / appendChunk` 追加分片（带 `text` 与 `sentenceIndex`），首句到即自动朗读（受 `settings.autoRead` 控制）→ 全部完成后 `finishStream` 并 `saveAudio` 保存分片、时长与用量到历史。正文按句渲染 `span[data-sentence]`，`syncTextHighlight` 跟随 `player.activeSentenceIndex` 高亮当前句。
5. **回看**（`openDetail`）：从 IndexedDB 读完整记录，可直接重听、逐句高亮、切换识字精度 / 模型 / 音色并重新生成、查看用量、取消/确认删除。

## 3. 模块依赖

```
main.js
 ├── @capacitor/core            Capacitor.isNativePlatform()
 ├── ui/icons.js, ui/crop-view.js
 ├── lib/minimax.js  ← errors.js, prompts.js, text.js
 ├── lib/image.js    ← errors.js, warp.js
 ├── lib/detect.js   ← 纯像素启发式（自动找书页边框）
 ├── lib/warp.js     ← errors.js
 ├── lib/history.js  ← errors.js
 ├── lib/player.js   ← format.js
 ├── lib/settings.js ← minimax.js
 ├── lib/updater.js  ← errors.js, @capgo/capacitor-updater（仅原生懒加载）
 └── lib/format.js, lib/errors.js
```

约定：`src/lib/` 中的 `warp.js`、`text.js`、`format.js`、`errors.js`、`prompts.js`、`player.js`、`updater.js` 不直接依赖 DOM（`image.js`、`history.js`、`minimax.js` 仅在运行时用浏览器 API，测试用 fake-indexeddb 与 stub 替代），因此 Vitest 在 node 环境即可覆盖。

## 4. 数据模型

### 设置（localStorage，键 `photo-reader.settings.v1`）

```json
{
  "apiKey": "",
  "baseUrl": "https://api.minimaxi.com",
  "ocrModel": "MiniMax-M3",
  "ocrQuality": "auto",
  "ttsModel": "speech-2.8-hd",
  "voiceId": "Chinese (Mandarin)_News_Anchor",
  "voiceVersion": 2,
  "speed": 1.0,
  "autoRead": true,
  "theme": "system",
  "updateManifestUrl": "https://gentlepirate.github.io/photo-reader/updates/latest.json",
  "autoUpdate": true
}
```

`normalizeSettings` 会校正越界值、丢弃未知枚举、拒绝带查询参数的 `baseUrl`；未知 http(s) 地址会被保留（便于本地联调）。

### 历史记录（IndexedDB，库名 `photo-reader`，版本 1）

`readings` 仓库（keyPath `id`，索引 `createdAt`）字段：
`id`、`createdAt`（毫秒时间戳）、`text`、`thumbBlob`（JPEG，最长边 360）、`charCount`、`photoWidth`、`photoHeight`、`ocrModel`、`ocrQuality`、`voiceId`、`ttsModel`、`durationMs`、`audioBytes`、`hasAudio`、`title`（≤18 字）、`snippet`（≤56 字）、`usage`（`{ ocr: { calls, tokens, ms, quality }, tts: { calls, segments, chars, ms, model, voiceId } }`）。

`media` 仓库（keyPath `id`）字段：`id`、`photoBlob`（拉正后的 JPEG）、`audioChunks`（数组 `[{ blob, durationMs, text, sentenceIndex }]`，按朗读顺序；句级分片可逐句高亮与定位）。

- 列表页只读 `readings`，避免把大图与大音频全部载入内存；打开详情才读 `media`。
- 超过 `HISTORY_LIMIT = 40` 时自动删除最旧记录；写入遇到配额错误映射为 `STORAGE_FULL` 并提示先清空历史。

## 5. 错误处理

`src/lib/errors.js` 定义 17 个错误码。所有面向用户的提示都是中文、可操作、不含 Key。

- HTTP 401/403 或业务码 2049/1004 → `AUTH`：“API Key 无效或没有权限……确认区域选择正确”。
- HTTP 429 或业务码 1002 → `RATE_LIMIT`（可重试）。
- 余额/额度类关键词 → `QUOTA`。
- 5xx → `SERVER`（可重试）；其余 → `API`，附带截断（160 字）的服务端说明。
- 请求被取消 → `ABORTED`，界面静默处理。
- 网络不可用 → `NETWORK`；超时 → `TIMEOUT`。

## 6. 更新通道

`src/lib/updater.js` 的 `UpdateService` 在原生平台通过 `@capgo/capacitor-updater` 工作，网页版直接返回 `{status:'web'}` 并在设置页提示“刷新即可”。详细机制见 [updates.md](updates.md)。
