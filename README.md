# 拍读 · 拍下书页，听见文字

把书页拍成照片 → 自动找出书页 / 展板边框并拉正 → **拍完立刻**识别印刷文字、按句合成 MiniMax 语音并边合成边朗读（朗读到哪句，哪句文字高亮）→ 照片、文字、语音一并存进本机历史记录。

当前交付平台是 **安卓 APK**（Capacitor 8 封装同一套 Web 核心），同一份 `dist/` 也可以直接作为网页版 / PWA 运行。微信小程序与 iOS 暂未编写代码，但数据约定与接口层已按“可移植”设计，见 [docs/extensibility.md](docs/extensibility.md)。

## 功能

| 模块 | 说明 |
| --- | --- |
| 拍摄 / 选图 | 原生端提供“拍照”“相册”两个入口（系统相机、系统相册选择器），网页端回退到文件选择 |
| 自动边框 + 四角裁剪 | 拍照后自动检测书页 / 展板边缘并预填四角，画布上四个角点仍可拖动微调（单应矩阵透视变换拉正成矩形）；裁剪页可“重置为自动边框”或“重新识别”；四角交叉或过近时禁止提交 |
| 拍后立即识别 | 不等边框确认，照片选好就立刻用自动裁剪结果开始识字并合成朗读；裁剪页同时显示后台状态（已识别 / 合成中 / 就绪）与“查看结果”，拖动角点后标脏，点“重新识别”按当前边框重跑 |
| 文字识别 | MiniMax-M3 多模态，关闭思考模式（`thinking.type = disabled`），按自然段输出；看不清的字输出 〔?〕；无文字时输出 〔无文字〕。分级精度 `auto`（默认先 1400px，结果不可靠自动换 2000px）/ `fast`（1400px）/ `hd`（2000px），可在设置页、结果页或详情页切换 |
| 自动朗读 | MiniMax `speech-2.8-hd`（默认，44.1kHz / 128kbps，可选 `speech-2.8-turbo`），13 个中文音色，默认“博物馆讲解员”（端庄播音女声）；正文按句切分（≤120 字/句）、逐句合成并边合成边播，播放时逐句高亮当前句；播放 / 暂停 / 重听 / 拖动进度 / 前后跳 10 秒 / 0.1×–5× 无级调速（**对数刻度滑块** + `−0.05× / +0.05×` 微调）/ 13 个常用档位（0.5×–3×）；结果页与详情页可一键切换识字精度、朗读模型与音色并“重新生成语音” |
| 用量统计 | 结果页与详情页显示本次消耗：识字 tokens / 次数 / 耗时，语音字数 / 请求数 / 耗时，以及合计的模型调用次数、tokens、朗读字数 |
| 外观主题 | 跟随系统 / 浅色 / 深色三态，首页右上角一键循环切换，设置页可选择；即时生效并记住 |
| 返回上一层 | 手机 / 浏览器返回键按页面栈先回上一层（弹层 → 语速面板 → 裁剪 → 结果 → 详情 → 设置 / 历史 → 首页），不会直接退出应用 |
| 历史记录 | 存在设备本地 IndexedDB（两个仓库：`readings` 元数据与缩略图，`media` 照片与分段音频）；最多保留 40 条，超限自动淘汰最旧；支持回看、重听、重新合成语音、删除、清空 |
| 设置 | MiniMax API Key、区域（国内站 / 国际站）、OCR 模型、TTS 模型、音色、默认语速、是否自动朗读、“检测连接”、热更新清单地址、启动自动检查开关 |
| 热更新 | `@capgo/capacitor-updater`：应用启动时后台检查 `latest.json`，有新版本就下载并排队，下次启动生效；也支持设置页手动检查并立即应用；失败由插件自动回滚 |

## 目录结构

```
photo-reader/
├── index.html                 应用外壳（#view / #tabbar / #toast / #overlay-root）
├── capacitor.config.json      Capacitor 配置（appId com.photoreader.app，webDir dist）
├── vite.config.js             base: './'，注入 __APP_VERSION__
├── playwright.config.js       端到端测试配置（390×844 移动视口）
├── vitest.config.js           单元测试配置（node 环境）
├── public/                    PWA 清单、Service Worker、图标
├── scripts/
│   ├── make-icons.py          由图标源图生成各尺寸 PNG
│   ├── live-smoke.mjs         真实 MiniMax 接口冒烟脚本（需要 MINIMAX_API_KEY）
│   └── pack-update.mjs        把 dist 打包为热更新 zip 并生成 latest.json
├── src/
│   ├── main.js                界面状态机（首页 / 裁剪 / 结果 / 历史 / 详情 / 设置）与全部交互
│   ├── styles.css             米色纸页 + 墨绿 + 暖琥珀主题，移动端优先，最大宽 560px
│   ├── ui/icons.js            内联 SVG 图标
│   ├── ui/crop-view.js        四角可拖拽的裁剪画布控件
│   └── lib/                   纯逻辑库（见下）
├── tests/
│   ├── unit/                  9 个 Vitest 单元测试文件（154 个用例）
│   ├── e2e/app.spec.js        Playwright 端到端测试（17 个用例）
│   └── fixtures/              书页样例图、样例 TTS 音频
├── android/                   Capacitor 生成的安卓工程（Gradle 8.14.3，AGP 8.13.0）
├── dist/                      构建产物（同时是热更新 zip 的内容与安卓 assets 来源）
└── docs/                      项目文档
```

### 核心模块（`src/lib/`）

| 文件 | 职责 |
| --- | --- |
| `errors.js` | 统一错误码 `ErrorCodes`、`AppError`、`friendlyMessage`、`isAbortError` |
| `format.js` | 时间 / 大小 / 日期格式化、HTML 转义、语速对数滑块映射 `speedToSlider` / `sliderToSpeed`、微调 `stepSpeed`、13 个语速档位 |
| `prompts.js` | OCR 系统提示词、用户提示词、〔无文字〕标记、连接测试提示词 |
| `text.js` | OCR 文本清洗（去 think 块、去代码围栏）、无文字判定、标题/摘要生成、朗读文本清理、按句读分片 `splitForTts`、按句切分 `splitSentences`、逐句朗读分段 `readingSegments` |
| `detect.js` | 自动检测书页 / 展板边框：亮度阈值找最大连通块并估算四角，面积与矩形填充率不合格时返回 null |
| `minimax.js` | MiniMax 客户端：识字 chat/completions、语音 t2a_v2、检测连接、错误映射（401/429/余额/5xx/业务码 2049、1002…）、hex 音频解码 |
| `warp.js` | 单应矩阵求解、透视拉正 `warpRgba`（反向映射 + 双线性采样）、凸四边形判定、输出尺寸估算 |
| `image.js` | 浏览器端图片加载、工作画布（最长边 2400）、裁剪拉正、JPEG 编码、缩略图 |
| `settings.js` | 设置项默认值、校正、读写 localStorage（键 `photo-reader.settings.v1`） |
| `history.js` | IndexedDB 历史记录存储 `HistoryStore`（读、写、更新元数据、保存语音、删除、清空、淘汰最旧） |
| `player.js` | 朗读播放器 `ReadPlayer`：分片流式追加 `beginStream / appendChunk / finishStream`、多段顺序播放、暂停、重听、语速、逐句高亮索引、自动播放被拦截时进入 blocked 状态 |
| `updater.js` | 版本比较、清单校验 `normalizeUpdateManifest`、更新服务 `UpdateService` |

## 快速开始

环境要求：Node.js 22+、npm；网页版与测试还需要 Playwright 的 Chromium。

```bash
cd /workspace/photo-reader
npm install
npm run dev        # 本地开发，http://127.0.0.1:5173
npm run build      # 产出 dist/
npm run preview    # 预览 dist/，http://127.0.0.1:4173
```

### 测试

```bash
npx vitest run                     # 单元测试：9 文件 154 用例
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/root/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome npx playwright test
npm run test:live                  # 真实接口冒烟（需要环境变量 MINIMAX_API_KEY）
```

更详细的测试范围、结果与未覆盖项见 [docs/testing.md](docs/testing.md)。

### 安卓打包

```bash
npm run cap:sync                   # 构建 dist 并同步进 android/app/src/main/assets/public
cd android && ./gradlew assembleDebug   # 或 assembleRelease
```

本环境里的 JDK / Android SDK / Gradle 缓存路径与完整步骤见 [docs/android-build.md](docs/android-build.md)。

## 安全与隐私

> ⚠️ **长期纪律（未建立后端前永久有效）**：MiniMax API Key **绝不**内置到任何前端产物——包括 PWA 网页、安卓 APK、热更新包、未来的微信小程序 / iOS 包。Key 只能由用户在本机设置页填写一次并保存在设备本地；**每次发版前必须提醒用户确认这一点**。详见 [docs/decisions.md](docs/decisions.md) D-15 与 [docs/updates.md](docs/updates.md) 开头的发版纪律。

- **API Key 只存在设备本地的 `localStorage`**，随请求直接发往 MiniMax，设备与 MiniMax 之间没有其他服务器；仓库里不含任何 Key，构建产物里也不含。
- 历史记录（照片、识别文字、语音）全部保存在设备本地 IndexedDB，不上传、不云同步；卸载应用或清除应用数据会一并删除。
- 提示“公用/共享手机不要保存 Key”：界面上 Key 输入框为密码框，可切换显示。
- 安全相关的设计决定见 [docs/decisions.md](docs/decisions.md)。

## 文档索引

- [docs/user-guide.md](docs/user-guide.md) —— 使用说明（界面流程、按钮含义、常见问题怎么处理）
- [docs/architecture.md](docs/architecture.md) —— 架构与数据流、模块边界、存储模型
- [docs/api-minimax.md](docs/api-minimax.md) —— MiniMax 接口形状、参数、提示词、实测数据
- [docs/android-build.md](docs/android-build.md) —— 安卓构建环境、命令、签名、常见问题
- [docs/updates.md](docs/updates.md) —— 热更新机制、发布步骤、回滚、什么时候必须重装 APK
- [docs/extensibility.md](docs/extensibility.md) —— 未来小程序 / iOS 的移植约定
- [docs/testing.md](docs/testing.md) —— 测试策略、用例清单、真实接口走查记录
- [docs/decisions.md](docs/decisions.md) —— 关键设计决策与理由

## 在线体验与热更新发布（GitHub Pages）

- 仓库：https://github.com/gentlepirate/photo-reader （`main` 为源码；`gh-pages` 为发布内容）
- 网页版在线体验：https://gentlepirate.github.io/photo-reader/
- 热更新清单（安卓端默认更新源）：https://gentlepirate.github.io/photo-reader/updates/latest.json

发新版两种方式：

- **网页一键发版**：仓库 Actions → 「发布到 GitHub Pages」→ Run workflow（可填更新说明），约 1–2 分钟生效。
- **本地命令行**：改 `package.json` 的 `version` → `npm run build && npm run pack:update -- --notes "更新说明"` → `GITHUB_TOKEN=… npm run publish:pages`。

详见 [docs/updates.md](docs/updates.md) 第 7 节（含「GITHUB_TOKEN 怎么生成」7.4）。

## 已知限制

1. 安卓包尚未在真机 / 模拟器上安装走查（本环境没有 KVM，模拟器不可用）；APK 只完成了可编译、可校验签名的静态验证。
2. 热更新链路只有单元测试与网页端界面验证，尚未在安卓设备上实测 Capgo 的下载、切换与回滚。
3. 历史最多 40 条，超限自动删除最旧的记录。
4. `android/` 下未配置正式签名，当前只能产出 debug 包或未签名 release 包；正式发布前需生成并配置发布密钥（见 docs/android-build.md）。
