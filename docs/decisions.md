# 决策记录（ADR）

按时间顺序记录，格式：决策 / 理由 / 代价 / 备选方案。修改前请先读对应条目。

## D-01 用“Capacitor WebView 封装”而不是原生 Kotlin/Compose 重写

- **决策**：业务用 Vite + 原生 JS 写在 Web 层，安卓用 Capacitor 8.7.1 打包成 APK。
- **理由**：同一套代码同时是 PWA、安卓 APK 和未来 iOS 的基础；界面与逻辑迭代快；热更新（Capgo）只对 Web 资源有效，原生重写反而失去这个能力。
- **代价**：WebView 性能与原生有差距（当前场景：裁剪一张 2000px 图、播放 MP3，完全够用）；需要真机回归 WebView 差异。
- **备选**：Kotlin + Compose 原生（被否：三端要写三套、无热更新）。用户曾问“APK 与原生 APK 有啥区别”——区别就在这：本项目的 APK 里是 WebView 承载网页 + 原生壳，不是原生控件绘制。

## D-02 API Key 存设备本地、客户端直连 MiniMax，不引入后端

- **决策**：Key 存在 `localStorage`，浏览器/WebView 直接请求 `https://api.minimaxi.com`，CORS 已验证返回 `access-control-allow-origin: *`。
- **理由**：个人自用，零服务器成本、零运维、无中间人；以后要发布给他人再考虑代理。
- **代价**：Key 在设备本地（root/备份可见）；公用手机不要保存；换设备要重填。
- **安全约束**：Key 不进源码、不进日志、不进 APK、不进 git；界面上只显示密码框；构建产物中只有占位符。
- **备选**：自建代理保存 Key（被否：需要服务器与域名，超出个人自用需要）。

## D-03 区域默认国内站，国际站作为可选

- **决策**：`DEFAULT_BASE_URL = https://api.minimaxi.com`；设置里提供“国内站 / 国际站”切换。
- **理由**：实测同一个 Key 在国内站有效，国际站返回 401 invalid api key；`api.minimax.chat` 301 重定向不再使用。
- **代价**：换区需要用户手动切换；若未来 Key 在国际站有效可随时改选。

## D-04 OCR 模型用 MiniMax-M3 并关闭思考模式

- **决策**：`OCR_MODELS` 只提供 `MiniMax-M3`，请求体固定 `thinking: {type:"disabled"}`、`temperature:0.1`、`max_tokens:8192`、`detail:"high"`。
- **理由**：实测 `MiniMax-M3` 关闭思考后输出干净正文、按自然段整理，带图请求约 3.1–7.6 秒；`MiniMax-M3.1-Flash` 与 `MiniMax-M4` 强制 adaptive thinking，禁用思考直接 400，会拖慢识字且输出可能混入思考内容。
- **代价**：只用了一个模型；若未来要支持 M4 需另写“思考内容过滤 + 更长超时”。
- **踩坑记录**：`thinking:"disabled"` 字符串会 400（Mismatch type ThinkingConfig）；`reasoning:{effort:"none"}` 仍会输出思考。

## D-05 提示词：只输出正文、按自然段、看不清写 〔?〕、无文字写 〔无文字〕

- **决策**：见 `src/lib/prompts.js` 的 `OCR_SYSTEM_PROMPT`。
- **理由**：合并排版换行避免朗读时碎停顿；禁止改写防止“脑补原文”；〔?〕让程序能定位不确定的字并在朗读前去掉（`prepareTtsText`）；〔无文字〕让空页可以走“重拍/调整裁剪”的提示分支。
- **代价**：竖排古籍、表格、手写体未针对优化。

## D-06 TTS 模型与音色

- **决策**：默认 `speech-2.8-turbo`，可选 `speech-2.8-hd`；`output_format:"hex"`、`stream:false`、`audio_setting {sample_rate:32000, bitrate:64000, format:"mp3", channel:1}`；8 个实测可用中文音色（默认 `female-tianmei`）。
- **理由**：hex 方式一次拿到完整 MP3 便于存 IndexedDB 和分段重播；8 个音色均逐个实测成功。
- **代价**：长文本需自行分片；单次请求 1200 字远低于接口 10000 字上限，是为了失败重试粒度与进度显示。

## D-07 超过 1200 字自动分片、按句读切分

- **决策**：`splitForTts(text, 1200)`：先清掉 〔?〕 等占位符；优先在自然段/句末标点处切，再按逗号顿号切；短段合并进同一片；不丢非空白字符。
- **理由**：避免一次请求过长导致失败重试代价大；分片后可顺序播放、看到进度。

## D-08 历史记录用 IndexedDB、本地上限 40 条、超限自动淘汰最旧

- **决策**：两个对象仓库 `readings`（元数据 + 缩略图）与 `media`（照片 + 音频分片）；`HISTORY_LIMIT = 40`。
- **理由**：本地无账号、无云同步；照片 + 音频体积大，单独仓库按需加载；40 条足够个人近期使用且避免 IndexedDB 撑爆设备配额。
- **代价**：超出的旧记录不再保留；没有导出功能（可作后续增强）；卸载即清空。

## D-09 热更新用 @capgo/capacitor-updater 手动模式

- **决策**：Capacitor 锁 8.7.1（CLI 9.2.0 要求 Node ≥ 24，当前 Node 22），插件用 `^8.54.7`；配置 `autoUpdate:false`、`resetWhenUpdate:true`、`autoDeleteFailed:true`、`autoDeletePrevious:true`；应用启动调 `notifyAppReady()`，再拉清单 → `download` → 后台 `next` 或用户确认后 `set`。
- **理由**：只有 Web 资源变化时走热更新，用户不必重装 APK；`autoUpdate:false` 让检查时机、提示与回滚都由我们掌握；失败由插件自动回滚，`resetWhenUpdate:true` 保证重装新 APK 后回到内置包。
- **代价**：需要 HTTPS 托管 `latest.json` 与 zip；新增原生权限、原生插件、签名变化、Capacitor 版本升级仍必须重装 APK。
- **清单约定**：`{ "version": "1.1.0", "url": "photo-reader-web-1.1.0.zip"（可为相对路径或绝对 URL）, "notes": "更新说明", "publishedAt": "…" }`；zip 根目录（或唯一子目录）必须含 `index.html`。

## D-10 胶囊按钮交互与视觉规范

- **决策**：中文界面；米色纸页 `#f6f1e7` 基底 + 墨绿 `#1f5c4d` 主色 + 暖琥珀强调；最大宽度 560px，移动端优先；底部双 tab（首页“拍读”、历史“记录”），设置从首页右上角入口进入。
- **理由**：用户明确要求“中文界面、米色纸页 + 墨绿 + 暖琥珀、移动端优先”。

## D-11 语速：0.1×–5× 无级调速 + 更细的档位

- **决策**（2026-12-23 起）：播放器与设置页都支持 0.1×–5× 无级滑块（步进 0.01）；常用档位为 `[0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0]`；播放器右上角按钮打开调速面板，拖动即生效，松手 / 点档位后写入设置，下次朗读沿用。初版曾用 5 档循环 + 0.75–1.5 滑块，按用户要求“可无极调速 0.1–5 倍、选档再细一点”升级。
- **理由**：无级滑块覆盖慢读与快速浏览，档位保留一键选择的便利；语速仍由 `<audio>.playbackRate` 控制，不改动已合成语音。

## D-16 默认音色：端庄的博物馆讲解员

- **决策**：默认音色改为 `Chinese (Mandarin)_News_Anchor`，界面名称“博物馆讲解员”（官方描述：专业、播音腔的中年女性新闻主播，标准普通话）；新增 `female-chengshu`（成熟女声）与 `Chinese (Mandarin)_Wise_Women`（阅历女声）备选。旧设置里的默认音色 `female-tianmei` 在缺少 `voiceVersion` 时自动迁移；保存后会带上 `voiceVersion: 2`，之后用户手动改回甜美女声会保留。
- **理由**：用户要求“尽量是一个非常端庄的女性博物馆讲解员的声音”。已用真实接口逐个试合成确认可用。

## D-12 测试三层：单元 / 端到端 / 真实接口冒烟

- **决策**：Vitest（node 环境，145 用例）+ Playwright（390×844 移动视口，15 用例，stub 掉 MiniMax 路由）+ `scripts/live-smoke.mjs`（真实 Key 调 OCR 与 TTS）。
- **理由**：纯逻辑用单元测试快速回归；界面链路用 e2e 锁定行为；真实接口单独作为“有 Key 才跑”的冒烟，不在 CI 里消耗额度。
- **细节**：`PLAYWRIGHT_CHROMIUM_EXECUTABLE` 环境变量可指定 Chromium 可执行文件，绕开本机 Playwright 版本与缓存浏览器不匹配的问题。

## D-13 暂不开发微信小程序与 iOS，但预留扩展

- **决策**：当前只交付安卓 APK；`docs/extensibility.md` 写明移植约定。
- **理由**：用户明确“先不考虑小程序，集中精力做好安卓 APP……以后要改成小程序和 iOS，考虑扩展性就好”。

## D-14 真机白屏修复：降级脚本目标 + 启动诊断兜底 + 暂排热更新插件

- **背景**：1.0.0 调试 APK 在真机安装后打开只显示白屏。
- **决策**：
  1. Vite `build.target` 由 `es2022` 降到 `es2017` 并关闭 `modulePreload`：旧版系统 WebView 解析 es2022 脚本会直接 SyntaxError、整页空白；新产物不再含 `?.`、`??`、`||=` 等需要 Chrome 85+ 的语法（只剩 `import.meta`，最低 Chrome 64+）。
  2. `index.html` 加入 ES5 语法的启动诊断兜底：捕获 `error` / `unhandledrejection`，8 秒内 `#view` 没有渲染内容就显示诊断页（系统 WebView UA、错误明细、重新加载按钮），下一次不再只剩白屏。
  3. `boot()` 先渲染首页再初始化更新服务；`UpdateService.init()` 先检查 `Capacitor.isPluginAvailable('CapacitorUpdater')`，插件不可用时直接降级。
  4. 1.0.2 的 `capacitor.config.json` 设 `includePlugins: []`，`npx cap sync android` 不注册 Capgo 插件，排除热更新插件在启动阶段的干扰；确认能打开后再恢复并单独验证热更新。
- **代价**：1.0.2 设置页的更新检查不可用（提示当前环境不支持热更新）；1.0.0 的调试密钥已丢失，新包签名不同，需先卸载旧版再安装。

## D-15 长期纪律：没有后端前，API Key 绝不进前端、每次发版必须提醒

- **背景**：用户明确表示“只要没有做后端，你就每次都提醒我。不要把这个 key 放到前端的任何地方，比如说小程序、APK 或者是 PWA。每次发版都要提醒我处理这件事。作为纪律，你要把它存到文档里。”
- **规则（未建立后端之前永久有效）**：
  1. **禁止**把 MiniMax API Key 以任何形式内置到前端产物：包括但不限于 `src/`、`public/`、`index.html`、`dist/`、热更新 zip、安卓 APK 的 `assets/public`、未来的微信小程序与 iOS 包、GitHub Pages 静态文件。
  2. **禁止**用构建期环境变量（如 `VITE_MINIMAX_API_KEY`）把 Key 编译进前端代码；CI 里的 Secrets 只用于发布凭据，不得下发给前端构建。
  3. Key 的唯一合法位置是**用户设备本地的 `localStorage`**（由用户自己在设置页填写），或者将来**后端服务的服务端环境变量**（用户明确同意做后端之后）。客户端只在本机读取并随请求发给 MiniMax。
  4. **每次发版前必须提醒用户**：“目前还没有后端，Key 不能写进前端（APK / PWA / 小程序 / 热更新包），请确认这次发布没有把 Key 内置进去。”
  5. 若用户提出“把 Key 放进前端省得每次填”，应拒绝并说明风险，引导改为“用户填一次、本机自动记住”，或者等用户决定做后端代理。
- **代价**：每个使用者都必须自己填一次 Key，首次体验多一步；但 Key 不会随 APK、网页或热更新包泄露，也不会消耗发布者的额度。
- **备注**：API Key 只保存在设备本地，天然有设备绑定属性；换设备、清站点数据、卸载重装需要重新填写。

