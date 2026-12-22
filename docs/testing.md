# 测试报告

本项目按三层组织测试：**单元测试**（纯逻辑，Vitest，node 环境）→ **端到端测试**（真实界面交互，Playwright，移动视口）→ **真实接口冒烟**（真实 MiniMax Key，消耗少量额度）。另有一次**真实 Key 的人工走查**记录。

## 1. 单元测试

命令：`npx vitest run`　结果：**9 个文件，154 个用例全部通过**。

| 文件 | 用例数 | 覆盖内容 |
| --- | --- | --- |
| `tests/unit/format-errors.test.js` | 12 | `formatTime`、`formatDurationLong`、`formatBytes`、`formatDateTime`、`escapeHtml`、语速档位循环 `nextPlaybackSpeed`/`formatSpeed`、`AppError` 与 `friendlyMessage`、`isAbortError`、`briefDetail` 截断 |
| `tests/unit/text.test.js` | 22 | `cleanOcrText`（去 think 块、去代码围栏、空行压缩）、`isNoText` 各种变体、`countChars`、`makeTitle`（18 字截断 + 省略号）、`makeSnippet`（去〔?〕）、`prepareTtsText`、`splitForTts`（1200 字分片、不丢非空白字符、句读边界、超长无标点硬切、分段合并、替换〔?〕） |
| `tests/unit/warp.test.js` | 13 | `solveHomography`（单位变换、平移、梯形）、`applyHomography`、`defaultQuad`、`clampPoint`、`isConvexQuad`（凸四边形/自交/反向顺序/过短边）、`computeOutputSize`（上限 2000、下限 900、无效值）、`warpRgba`（纯色、梯形中线、越界采样、输出尺寸校验） |
| `tests/unit/settings.test.js` | 11 | 默认值、`normalizeSettings` 对非法枚举/越界语速/URL 的处理、`saveSettings`/`loadSettings` 往返、损坏 JSON 兜底、`hasApiKey`、`regionIdForBaseUrl` |
| `tests/unit/minimax.test.js` | 33 | `normalizeBaseUrl`（拒绝查询参数/非 http）、`hexToBytes`、`extractProviderMessage`/`extractContent` 两种内容形式、`errorFromHttp`（401/403/429/余额/5xx/其他）、`errorFromBaseResp`（2049、1004、1002、余额、未知）、客户端 `testConnection`、`transcribe`、`synthesize`、`synthesizeText`（分片、进度回调、中止）、请求头与请求体形状（`thinking:{type:"disabled"}`、`output_format:"hex"`）、Key 缺失 `CONFIG_MISSING`、网络失败与超时映射 |
| `tests/unit/history.test.js` | 14 | 使用 `fake-indexeddb`：`addReading` 元数据与标题/摘要兜底、`list` 按时间倒序、`get` 读 `media`、`updateReadingMeta` 白名单字段、`saveAudio` 时长与字节统计、`delete`、`clear`、超过上限自动删除最旧、配额错误映射为 `STORAGE_FULL` |
| `tests/unit/player.test.js` | 21 | 使用假 `Audio`：`load`、`play`（状态 loading→playing）、暂停/继续、`restart`、0.1×–5× 调速与 `playbackRate` 同步、多段 `ended` 自动接下一段、`NotAllowedError` → `blocked`、`AbortError` 不置错、空列表拒绝；`seekTo` 同段跳转、跨分片跳转（暂停不自动播放、播放中继续播放）、`seekBy(±10000)` 边界、跳到末尾与从末尾重播、`ended` 后回到开头 |
| `tests/unit/v11.test.js` | 9 | 1.1.0 新增：自动边框检测 `detectQuadFromRgba`（纯白页命中、全暗/过小/细条不误检）、`splitSentences` 与 `readingSegments`（句界切分、长句硬切、保护 〔?〕）、`readingSegments` 每句 ≤ 120 字、对数滑块 `speedToSlider`/`sliderToSpeed` 往返、1.0× 位于中点、`stepSpeed` 微调、主题与识字精度设置校正、13 档位校验 |
| `tests/unit/updater.test.js` | 19 | `compareVersions`（1.10.0 > 1.9.0、v 前缀、beta 后缀）、`isValidManifestUrl`、`normalizeUpdateManifest`（缺字段、相对地址解析、非法协议、notes 截断）、`UpdateService`：非原生直接返回 web；未配置地址；下载成功后可 `next`/`set`；`autoCheck` 静默失败；清单拉取失败提示；`notifyAppReady` 失败不阻塞；`currentBundleVersion` 回退 |

运行环境：Node 22.19.0，Vitest 5.1.2。

## 2. 端到端测试（Playwright）

命令（本环境需要指定 Chromium 可执行文件，Playwright 1.66.1 默认查找的 chromium-1260 未安装，实际可用的是 chromium-1255）：

```bash
cd /workspace/photo-reader
npm run build
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome npx playwright test
```

结果：**17 个用例全部通过**（约 80 秒）。配置：视口 390×844、`isMobile/hasTouch`、`--autoplay-policy=no-user-gesture-required`、`webServer` 为 `npm run preview`（127.0.0.1:4173）。测试用 `page.route` 拦截 `https://api.minimaxi.com/**` 返回可控的假响应（含 CORS 头），不消耗额度；夹具为 `tests/fixtures/sample-page.png` 与 `tests/fixtures/sample-tts.mp3`。

| # | 用例 | 验证点 |
| --- | --- | --- |
| 1 | 首页、导航与 PWA 资源正常 | 首页标题与两个拍摄入口渲染；底部双标签；`manifest.webmanifest`、`sw.js`、图标可访问；无 console/page error |
| 2 | 设置：没有 Key 时提示、保存后生效、检测连接并跨刷新保留 | 空 Key 保存被拦截并提示；保存后写 localStorage；检测连接显示成功及模型名；刷新后设置仍在 |
| 3 | 检测连接：错误 Key 给出明确提示，不误报成功 | 401 → 显示“API Key 无效…”，不显示“连接正常” |
| 4 | 完整链路：选图 → 四角裁剪 → 识字 → 自动朗读 → 历史回看 | 裁剪屏出现且默认四角内缩；提交后结果页显示文字 4 段；player 自动进入 playing；暂停/继续；拖动进度到 3 秒；前进 10 秒到末尾（ended）、后退 10 秒回开头；语速面板选档 1.25×、滑块拖到 3.5× 并写入设置、再选回 1.25×；播放中拖动进度继续播放；重听回到开头且保留语速；历史页出现 1 条；打开详情自动播放并显示“音色：博物馆讲解员” |
| 5 | 四角裁剪：拖动圆点改变输出尺寸；交叉时禁用提交；重置可恢复 | 拖动右上角后输出尺寸变化；把角点拖成交叉后提交按钮 disabled 并出现提示；点“重置四角”恢复可提交 |
| 6 | 关闭自动朗读：识字并合成语音后保持待播 | autoRead=false 时 player 状态为 ready/blocked 而非 playing；点播放后才 playing |
| 7 | 识字失败（Key 无效）：显示可操作错误、不写入历史、可直接去设置 | 401 后显示错误卡片与“重试识字”“去设置”；不合成语音；历史为空 |
| 8 | 书页没有文字：提示重拍/调整裁剪，不合成语音也不保存 | OCR 返回 〔无文字〕时显示空页提示；无 TTS 请求；历史为空 |
| 9 | 语音合成失败：文字仍保留并已保存历史，点击重试后恢复朗读 | TTS 业务码 1004 时显示重试按钮；文字与历史仍在；重试后进入播放 |
| 10 | 历史详情：重听、取消删除与确认删除 | 详情重听；删除弹确认框，取消保留；确认后返回历史页且列表为空 |
| 11 | 设置页清空历史：取消保留、确认后清空并更新统计 | 有 1 条记录时清空，取消保留；确认后记录数变为 0 |
| 12 | 长文本分片朗读：超过 1200 字时按段多次合成并顺序播放 | 造 2500+ 字文本，断言 >1 次 TTS 请求、每次请求 text ≤1200 字、player chunkCount >1、结尾进入 ended |
| 13 | 网页版更新入口：提示刷新即可，不误触发原生热更新 | 网页版点“检查更新”提示刷新页面，不出现原生下载 |

### 已知测试细节（避免重新踩坑）

- `trackErrors` 会过滤浏览器对 401 响应自动打印的 `Failed to load resource` 控制台消息（这是 Chromium 的正常网络日志）。
- `page.reload()` 后应用回到默认首页，测试需要重新点进设置屏。
- 裁剪画布的坐标换算依赖 `getBoundingClientRect()`，鼠标拖动坐标按 canvas 的 CSS 尺寸算（默认角点在 0.055 比例处）。
- e2e 测试里 `TTS_HEX` 为样例 MP3 的十六进制，用于模拟 `data.audio`。

## 3. 真实接口冒烟（`scripts/live-smoke.mjs`）

需要环境变量 `MINIMAX_API_KEY`（本仓库不保存 Key；该变量在受控环境中以加密 secret 形式提供）。脚本直接复用 `src/lib/minimax.js` 的客户端，依次执行：

1. **检测连接**：`testConnection()`，打印回复与耗时。
2. **文字识别**：把 `tests/fixtures/sample-page.png` 转 data URL 调 `transcribe()`，打印输出字数、段数、耗时与用量。
3. **语音合成**：`synthesizeText()` 合成一句约 30 字的文本，打印分片数、MP3 大小、时长，并把音频样例写到 `test-results/live-smoke-tts.mp3`。

可选参数：`--only=chat|ocr|tts`、`--image <路径>`、`--text "<文本>"`。脚本不会打印或写入 Key；出错时只输出中文错误信息与错误码。缺少 Key 时以退出码 2 跳过。

### 真实 Key 人工走查记录（Playwright 驱动真实页面）

在一次真实的桌面 Chromium 走查中（Key 由环境注入，不落盘）：

| 步骤 | 结果 |
| --- | --- |
| 设置真实 Key 并点“检测连接” | 成功，显示“连接正常（MiniMax-M3）” |
| 选择 `tests/fixtures/sample-page.png` 并提交默认裁剪 | 输出约 1460×1922 的拉正矩形 |
| 识字 | 正确输出 4 段正文（标题 + 3 段），耗时数秒 |
| 自动朗读 | player 状态变为 playing，进度 0:01 / 0:40 |
| 控制台与页面错误 | 无 page error、无 console error |

> 真实接口测试会消耗少量额度（一次约 24 tokens 的连接检测 + 一页识字 + 一句语音），不要高频重复跑。

## 4. 安卓 APK 构建与静态校验

构建见 [android-build.md](android-build.md)。本环境实测结果（2026-12-22）：

| 项 | 结果 |
| --- | --- |
| 构建命令 | `./gradlew assembleDebug --no-daemon`（首次 13 分 5 秒，含下载依赖；增量约 1 分钟） |
| 产物 | `android/app/build/outputs/apk/debug/app-debug.apk`，6.3 MB（6,558,768 字节）；已复制到 `release/photo-reader-1.0.0-debug.apk` |
| SHA-256 | `4bd32c4366f99e5ed91c011c08e785ccb10b1641fabab52ff9b2fdc915bd2993` |
| 包名 / 版本 | `com.photoreader.app`，versionCode 1，versionName 1.0.0 |
| SDK | minSdk 24，targetSdk 36，compileSdk 36 |
| 应用名 / 启动 Activity | 拍读 / `com.photoreader.app.MainActivity` |
| 签名 | debug 签名，`apksigner verify` 通过（APK Signature Scheme v2；v1/v3 未启用属 debug 默认） |
| 权限 | Manifest 只声明 `INTERNET`；合并后额外出现 `WAKE_LOCK`、`ACCESS_NETWORK_STATE`、`RECEIVE_BOOT_COMPLETED`、`FOREGROUND_SERVICE` 与 `DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`，来自 Capacitor 及更新插件的 Android 库清单（未新增相机/存储权限，选图走系统选择器） |
| 内置 Web 资源 | `assets/public/index.html`、`manifest.webmanifest`、`sw.js`、`icons/*` 与 `assets/public/assets/` 下的 JS/CSS 均在包内，且与当前 `dist/` 的哈希文件名一致（如 `index-D4kWmLab.js`） |
| 图标与启动图 | `res/mipmap-*/ic_launcher*.png`（含自适应前景）、`res/drawable*/splash.png` 均为脚本生成的拍读图标，非 Capacitor 默认图标 |
| 密钥扫描 | 解包 APK 的 `assets/` 目录，搜索 `sk-[A-Za-z0-9]{16,}` 与 `MINIMAX_API_KEY` 均无命中；构建产物不含任何 Key |
| 热更新包 | `release/photo-reader-web-1.0.0.zip`（14 个条目，327.5 KB，根目录含 `index.html`，不含 `dist/` 外层）与 `release/latest.json`（version 1.0.0、notes 正常）由 `npm run pack:update` 生成并自检通过 |

**未做的校验**：未在真机或模拟器安装运行（环境无 KVM），因此签名校验通过只说明 APK 结构完整、可被 Android 接受，不代表已在设备上跑通界面。

### 1.0.2 白屏修复排查版（2026-12-22）

1.0.0 在真机安装后白屏，1.0.2 做了以下调整（详见 `decisions.md` D-14）：

| 项 | 结果 |
| --- | --- |
| 产物 | `release/photo-reader-1.0.2-debug.apk`，4.76 MB（4,761,745 字节） |
| SHA-256 | `5f129fda2aa22c4b66b49bab8da6980d986a01c480b7bae8e9acbdc4180ec59f` |
| 包名 / 版本 | `com.photoreader.app`，versionCode 3，versionName 1.0.2 |
| 签名 | debug 签名，证书 SHA-256 `79ccbb6c00792ef790e6e07d92475f13d7b62d3e3be401cfb890ade43515007e`（与 1.0.0 不同，1.0.0 的调试密钥已丢失；升级需先卸载旧版） |
| 脚本语法 | Vite target 降为 `es2017`；产物扫描不含 `?.`、`??`、`||=`、`&&=`、`class 字段` 等，仅剩 `import.meta`（最低 Chrome/WebView 64+） |
| 启动兜底 | `index.html` 内联 ES5 诊断脚本：Playwright 模拟 JS 分块 404 时 8.6 秒后显示“拍读没有正常启动”+ UA + 失败资源地址；正常加载时不出现 |
| 内置资源 | APK 内 `index.html` 与 `dist/index.html` SHA-256 一致；JS 分块为 `index-BPUdQDFY.js` / `esm-KvFXM3xC.js` / `web-Crh8TFCy.js` |
| 热更新插件 | `capacitor.plugins.json` 为 `[]`（本版临时不注册 Capgo 原生插件） |
| 测试 | Vitest 137 通过；Playwright 13 通过 |

**未做的校验**：仍未在真机安装运行——白屏根因（旧 WebView 语法不兼容 / 热更新插件启动干扰 / 其他原生问题）尚未被真机日志确认。

### 1.0.3 朗读控制升级（2026-12-23）

- 单元测试 145 通过（新增/调整：播放器进度跳转与跨分片定位 6 例、0.1×–5× 语速与 9 档循环、设置语速范围与旧默认音色迁移、默认音色校验）。
- 端到端测试 15 通过：完整链路新增进度拖动、±10 秒跳转、语速无级滑块与档位选择、播放中跳转、设置页档位高亮与默认讲解员音色断言；截图人工检查了 390×844 下的播放器卡片（进度条、10 秒按钮、调速面板）与设置页语速区。
- 真实接口：用 `Chinese (Mandarin)_News_Anchor`、`female-chengshu`、`Chinese (Mandarin)_Wise_Women`、`female-yujie` 各合成一段 56 字文本，均返回 `status_code: 0` 与 6–8 秒 MP3。

## 5. 尚未覆盖 / 已知缺口

1. **真机 / 模拟器运行**：本沙箱无 `/dev/kvm`，Android 模拟器不可用；APK 的安装与真机行为（系统相机/相册选择、WebView 自动播放策略、IndexedDB 持久性、Capgo 热更新下载与回滚）尚未在设备上验证。建议拿到 APK 后按“安装 → 填 Key → 检测连接 → 拍一页 → 听朗读 → 看历史 → 配更新源检查更新”的顺序走一遍。
2. **热更新真机链路**：单元测试覆盖了 `UpdateService` 的清单校验与下载/应用调用；网页端验证了非原生分支的提示；Capgo 原生侧的 zip 下载、`next`/`set`、失败回滚需要真机加一个 HTTPS 更新源验证。
3. **提示词回归**：提示词变更目前靠真实接口人工走查，没有自动化的“识别准确率”基线。
4. **性能与长文本上限**：2500 字的分片已验证；更大篇幅（如整章几千字）未压测，注意 TTS 逐片请求的总耗时与额度消耗。
5. **历史容量**：数据上限 40 条；写满后的淘汰、以及 IndexedDB 配额不足提示有单元测试与界面提示，但未在真机低存储场景实测。
6. **应用内诊断日志（下一版，用户 2026-12-22 提出）**：在真机运行时记录启动各阶段、`console.error` / `error` 事件与关键操作，持久化到本地，设置页与启动失败页提供「复制诊断日志」按钮，方便用户把日志粘贴回给开发者排查；当前 1.0.2 只有启动失败时的诊断页（显示 UA 与错误），没有可复制的完整日志。

### 1.1.0 升级（2026-12-24）

- 单元测试 **9 文件 154 用例全部通过**（新增 `tests/unit/v11.test.js` 9 例：自动边框检测、按句切分与逐句分段、对数语速映射与微调、主题/识字精度设置、13 档位）。
- 端到端测试 **17 用例全部通过**（约 80 秒）：在 1.0.3 基础上新增/改写——拍后立即发出识字请求（不等边框确认）、裁剪页后台状态与“重新识别”、结果页逐句高亮、对数滑块拖动与 ±0.05× 微调、结果页切换模型/音色重新生成、用量卡片合计、主题三态切换并保存、浏览器返回键逐层返回；完整链路沿用原流程断言。
- 人工检查（Playwright 截图，390×844）：自动边框框住整页、浅色 / 深色下的首页 / 结果页 / 设置页、结果页首句高亮与用量卡片显示。
- 真实接口实测（国内站，使用受控环境注入的 Key）：`speech-2.8-hd` 可用，44.1kHz/128kbps 可用，192kbps 报 2013；`stream:true` SSE 可用（未采用）；`voice_design` 当前套餐 2061 不支持；识字 2000px 约 3.4 秒 / 1400px 约 1.9 秒（193 字不掉字）/ 1000px 掉字。
- 未在真机验证：手机硬件返回键的 `popstate` 行为、1.1.0 APK 安装与 WebView 实际表现。
