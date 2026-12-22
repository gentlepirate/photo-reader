# 未来扩展到微信小程序与 iOS

当前只写安卓 APK。用户已确认：先不写小程序，但以后要改成小程序和 iOS，需要预留扩展性。本文记录移植时要遵守的约定与大致路线，**当前不需要写这些代码**。

## 1. 可以原样复用的部分

### 1.1 纯逻辑（与平台无关）

`src/lib/` 中这些文件不依赖 DOM、不依赖 Capacitor，可几乎直接搬进小程序 / iOS 的工程：

| 文件 | 复用方式 |
| --- | --- |
| `warp.js` | 单应矩阵求解、凸四边形校验、输出尺寸估算、`warpRgba` 纯函数（给定 RGBA 像素数组即可） |
| `text.js` | OCR 文本清洗、无文字判定、标题摘要、朗读分片 `splitForTts` |
| `prompts.js` | OCR 提示词与标记常量 |
| `format.js` | 时间/大小/日期格式化（`escapeHtml` 除外）、语速档位 |
| `errors.js` | 错误码与 AppError |
| `minimax.js` | 请求体构造、响应解析、错误映射（把 `fetch` 换成小程序的 `wx.request` 或 iOS 的 `URLSession`，其余逻辑不动） |
| `updater.js` | 版本比较与清单校验；原生更新通道部分按平台另写 |

搬运时注意两处平台差异：

- 小程序 JS 运行环境没有 `URL`、`Blob`、`Uint8Array.from` 的部分 API 语义一致但 `URL.createObjectURL` 不存在：音频播放用 `wx.createInnerAudioContext` 的本地临时文件路径（`wx.getFileSystemManager().writeFile` 把 `ArrayBuffer` 写成 mp3 临时文件）。
- iOS（Capacitor 或 SwiftUI + WKWebView）：若继续用 WebView 方案，`src/` 全部可复用，只需 `npx cap add ios` 并处理相册/相机权限描述（`NSCameraUsageDescription`、`NSPhotoLibraryUsageDescription`）；若原生重写，参考下面 1.3 的数据字段。

### 1.2 接口约定（请求/响应形状）

三端共用同一套 HTTP 形状与错误码（见 [api-minimax.md](api-minimax.md)）：

- 识字：`POST {baseUrl}/v1/chat/completions`，请求体字段 `model`/`messages`/`max_tokens`/`temperature`/`stream`/`thinking`；读 `choices[0].message.content`；业务错误看 `base_resp.status_code`。
- 语音：`POST {baseUrl}/v1/t2a_v2`，`output_format:"hex"`，响应 `data.audio` + `extra_info.audio_length`。
- 错误码到用户提示的映射表（`errorFromHttp` / `errorFromBaseResp`）三端保持一致，用户换平台不需要重新理解错误含义。

> 安全提醒：小程序不能像 APP 那样把 Key 长期放在客户端（审核与抓包风险）。小程序版本上线时建议加一个极薄的代理（例如云函数）持有 Key；安卓/iOS 个人自用版可继续本地保存 Key。

### 1.3 本地存储字段（IndexedDB 模型）

历史记录字段（`readings` + `media`）见 [architecture.md §4](architecture.md)。小程序侧对应关系：

- `readings` → 用 `wx.setStorage` 存 JSON 数组，或自建文件索引（推荐每条记录一个 JSON 文件 + 一张缩略图文件）。
- `media.photoBlob` / `audioChunks` → `wx.getFileSystemManager().saveFile` 保存为本地用户文件，记录里存路径与时长。
- 上限 40 条、超限删除最旧的策略保持一致（常量 `HISTORY_LIMIT`）。

### 1.4 设置项

`photo-reader.settings.v1` 的字段与默认值直接沿用（Key、baseUrl、ocrModel、ttsModel、voiceId、speed、autoRead、updateManifestUrl、autoUpdate）。小程序侧可去掉 `updateManifestUrl`/`autoUpdate`（小程序走微信审核发布），把 `apiKey` 换为是否启用代理开关。

## 2. 小程序移植路线（以后再做）

微信小程序没有 DOM，`src/main.js` 与 `styles.css` 不能直接用，需要重写界面层；业务逻辑按第 1 节复用。

1. 新建 `miniprogram/` 目录（WXML/WXSS/JS 或 uni-app/Taro 等编译型框架，看当时偏好；WXML 原生最简单）。
2. 页面拆分对应现有 6 屏：首页（拍/选）→ 裁剪（`<canvas type="2d">` 四角拖动 + 拉正，算法用 `warp.js`）→ 结果（播放条）→ 历史列表 → 详情 → 设置。
3. 识字：`wx.chooseMedia` 拍照/选图 → `wx.getFileSystemManager().readFile` 转 base64 → `wx.request` 调同一套接口（小程序要求服务器域名白名单：`api.minimaxi.com` 需要在微信公众平台配置 request 合法域名，或走自建代理域名）。图片体积大时注意 base64 超出 `wx.request` 上限（10MB），裁剪后 JPEG 约 300–800KB 通常没问题。
4. 语音：TTS 返回 hex → 转 `ArrayBuffer` → 写入临时 mp3 → `wx.createInnerAudioContext` 播放，`playbackRate` 在部分机型不支持，需实测或改用服务端按语速合成。
5. 存储：见 1.3。
6. 热更新：小程序没有“热更新”概念，依赖微信审核发布；可以把 OCR 提示词/模型名做成远端配置（小改），但不要做绕过审核的动态代码下发。

## 3. iOS 移植路线（以后再做）

两条路：

- **最快**：`npx cap add ios`，同一份 `dist/` 直接跑在 WKWebView，几乎是安卓工程镜像；需 Mac + Xcode 构建，补 `Info.plist` 相机/相册用途说明，热更新同样可用 `@capgo/capacitor-updater`（需评估 App Store 审核政策；自用/TestFlight 无碍）。
- **原生**：SwiftUI 重写界面，算法（单应变换、分片）按 `warp.js` / `text.js` 的公式与规则移植；存储用 CoreData 或文件；请求用 `URLSession`。工作量最大，除非有性能或上架要求，否则不建议。

## 4. 保持可移植性的编码约束（写安卓阶段就要遵守）

1. `src/lib/` 的纯逻辑函数不直接访问 `window`/`document`/`localStorage`（已有代码遵守；`image.js`、`history.js` 属于浏览器适配层，可被替换）。
2. 提示词、模型名、音色、分片上限、语速档位都集中在常量与设置里，不散落在界面代码中。
3. 界面文案用中文、统一放在 `src/main.js` 的模板字符串里（未来抽 i18n 时再集中）。
4. 错误码不改名、不删减（`ErrorCodes`），新错误只追加。
5. 数据字段只加不改（历史记录、设置）；新增字段读取时用默认值兜底（`normalizeSettings` 已这样做）。
6. 更新清单格式 `{version,url,notes}` 保持向后兼容，新增字段只加不改。
