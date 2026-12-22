# 热更新（不重装 APK 更新网页部分）

> ⛔ **发版纪律（未建立后端前长期有效，每次发版必做，详见 [decisions.md](decisions.md) D-15）**
>
> 1. **先提醒用户**：现在还没有后端，MiniMax API Key 不能放进前端（APK / PWA / 微信小程序 / 热更新包），Key 只能由用户在自己的设备上填写并保存在本机。
> 2. **发版前检查**：确认 `src/`、`public/`、`index.html`、`dist/`、`android/app/src/main/assets/public/`、`release/` 里没有任何真实 Key（搜索 `eyJ`、`sk-` 或直接核对 `MINIMAX_API_KEY` 的值）；确认没有把 Key 写进 `VITE_*` 构建变量或 `.env*` 提交进仓库。
> 3. **出现后端之前，不要为了让用户少填一次而把 Key 硬编码或打包进任何前端产物。** 用户只需要填一次，本机会自动记住。

“拍读”的 APK 是一个 Capacitor WebView 壳 + 内置的 `dist/` 静态资源。**只要改动只涉及 Web 资源**（界面、文案、OCR 提示词、分片规则、播放逻辑、设置项、甚至切换模型/音色的选项），就可以通过热更新把新的 `dist/` 推给已安装的 APK，用户不需要重新下载安装 APK。

## 1. 什么时候能热更新，什么时候必须重装 APK

| 改动类型 | 方式 |
| --- | --- |
| `src/`、`index.html`、`public/`、`vite.config.js` 等 Web 代码与资源 | ✅ 热更新（发 zip + latest.json） |
| OCR 提示词 `src/lib/prompts.js`、模型/音色列表 `src/lib/minimax.js`、分片长度 `src/lib/text.js` | ✅ 热更新 |
| 新增原生能力：新权限（如相机权限声明变更）、新 Capacitor 插件、改 `android/` 原生代码、`capacitor.config.json` | ❌ 必须发新 APK |
| 换签名证书、升级 Capacitor 大版本、改 applicationId | ❌ 必须发新 APK（换签名后旧机需先卸载再装） |

> 原生壳内的 WebView 端代码（含 `@capgo/capacitor-updater` 插件本身）随 APK 发布；热更新包只替换 `assets/public` 这一层。

## 2. 清单与包格式

更新源就是一个 HTTPS 静态目录，放两类文件：

```
https://你的域名/updates/
├── latest.json
├── photo-reader-web-1.1.0.zip
└── photo-reader-web-1.2.0.zip
```

`latest.json`：

```json
{
  "version": "1.1.0",
  "url": "photo-reader-web-1.1.0.zip",
  "notes": "新增：长按段落复制；修复：小屏裁剪页按钮被遮挡",
  "publishedAt": "2026-12-22T10:00:00.000Z"
}
```

- `version`：语义化版本号，必须比设备当前包版本新（`compareVersions` 逐段数字比较，如 `1.10.0 > 1.9.0`）。
- `url`：可以是相对清单地址的路径（自动解析）或完整 `https://` 地址。
- `notes`：可选，最多 500 字，显示在设置页更新说明里。
- zip 内容：**`dist/` 目录里的全部文件**，`index.html` 在 zip 根目录（或唯一一层子目录）下。不能带 `dist/` 这一层外层目录。
- 更新源必须 HTTPS（Android 9+ 默认禁止明文 HTTP；代码里也只接受 http/https 并校验格式，生产请用 https）。

## 3. 打包与发布（本地脚本）

`scripts/pack-update.mjs` 负责：读 `package.json` 版本 → 确认 `dist/index.html` 存在 → 把 `dist/` 打成 zip（`release/photo-reader-web-<version>.zip`）→ 生成 `release/latest.json` → 打印文件大小与校验值。

```bash
npm run build
npm run pack:update                 # 版本取自 package.json，例如 1.1.0
# 可选参数：--version 1.1.1 --notes "修复裁剪页抖动"
```

发布步骤：

1. 改 `package.json` 的 `version`（比如 `1.1.0`），`npm run build`。
2. `npm run pack:update -- --notes "本次更新说明"`，得到 `release/photo-reader-web-1.1.0.zip` 与 `release/latest.json`。
3. 把 zip 与 `latest.json` 上传到你的 HTTPS 静态目录（任何对象存储 / GitHub Pages / 自己的服务器都行）；覆盖旧的 `latest.json` 即完成发布。
4. 用户端：应用启动（或从后台切回）时若开启了“启动自动检查更新”，会后台拉清单；发现新版本则下载并 `next` 排队，**下次冷启动生效**。也可以在“设置 → 检查更新”里手动检查，下载完成后立即 `set` 并刷新界面。

## 4. 设备端工作流程（`UpdateService`）

```
启动 boot()
  └─ updater.init({ autoCheck: settings.autoUpdate })
       ├─ 懒加载 @capgo/capacitor-updater
       ├─ notifyAppReady()          ← 必须调用，否则插件认为上次启动失败会回滚
       └─ 若 autoUpdate && 有清单地址 → 后台 autoCheck()
             ├─ fetchManifest(latest.json)  → normalizeUpdateManifest 校验
             ├─ currentBundleVersion() 与清单 version 比较
             ├─ 不新 → 结束
             └─ download({url, version}) → next({id})   （下次冷启动切换）
设置页“检查更新” checkForUpdate()
       ├─ 网页版：提示“网页版刷新页面即可获取最新版本”
       ├─ 未配置地址：提示先填更新清单地址
       └─ 原生：checkAndDownload() → 下载完成后 set({id}) 立即切换并 reload
```

配置（`capacitor.config.json`）：

```json
"plugins": {
  "CapacitorUpdater": {
    "autoUpdate": false,
    "resetWhenUpdate": true,
    "autoDeleteFailed": true,
    "autoDeletePrevious": true
  }
}
```

- `autoUpdate:false`：关闭插件自带的自动检查，由应用自己控制检查时机（我们发 `latest.json`，插件不会自己请求）。
- `resetWhenUpdate:true`：用户装了新 APK 后，如果内置资源比热更新包新，直接回退使用内置资源。
- `autoDeleteFailed:true`：下载或启动失败的回滚包自动清理，不占空间。
- `autoDeletePrevious:true`：新包稳定启动成功后，清理上一个旧包。

## 5. 失败回滚

- 下载失败 / 包损坏：`download` 抛错，界面提示“更新包下载失败”，当前版本继续使用；不会影响正在使用的资源。
- 新包启动即崩溃 / 白屏：用户没来得及点 `notifyAppReady()` 时，插件在下次启动会自动回滚到上一个可用包（上一个包因 `autoDeletePrevious:true` 仍然保留到新包确认成功为止）。
- 回滚后建议：在服务器上撤下有问题的 `latest.json` 并发布修复版本；注意设备已经下载过坏包时，按版本号比较会认为“已是最新”，因此**修复版本号必须更大**（例如 `1.1.1`）。
- 插件自身不可用（例如 Web 版或加载插件失败）：`UpdateService` 静默降级，主流程不受影响。

## 6. 版本号约定

| 位置 | 当前值 | 说明 |
| --- | --- | --- |
| `package.json` → `version` | 1.1.0 | Web 资源版本，注入为 `__APP_VERSION__`，也是热更新比较的基准 |
| `android/app/build.gradle` → `versionName` | 1.1.0 | 展示给用户的 APK 版本（1.1.0 已同步升级 versionCode 5，待构建/发布） |
| `android/app/build.gradle` → `versionCode` | 5 | 安卓安装升级依据，必须递增，不能热更新 |

> 1.0.2 为排查真机白屏的版本：原生侧暂未注册 `@capgo/capacitor-updater`（`capacitor.config.json` 的 `includePlugins: []`），界面里的更新检查会提示当前环境不支持热更新；确认能正常打开后，恢复插件配置并重新 `cap:sync` 出包即可恢复热更新。

发布流程建议：每次发版同时递增 `package.json.version`；出新 APK 时递增 `versionName` 与 `versionCode` 并保持 `versionName` 与 Web 版本一致或更高。

## 7. 更新源托管的选择

- **GitHub Pages / 任意对象存储（OSS/COS/R2）/ 自建 Nginx** 都可以，只要：HTTPS、能被手机直接访问、`latest.json` 不被缓存（建议 `Cache-Control: no-store`）、zip 允许大文件下载。
- 不能放在会强制登录、需要 Cookie 或需要自定义鉴权的地址上（插件下载 zip 与前端 `fetch` 都是无凭据请求）。
- 更新源地址在“设置 → 更新清单地址”里填写，例如 `https://example.com/updates/latest.json`。

### 7.1 当前官方更新源：GitHub Pages

仓库：`https://github.com/gentlepirate/photo-reader`（公开，开源代码在 `main` 分支；发布内容在独立的 `gh-pages` 分支，不污染源码树）。

| 用途 | 地址 |
| --- | --- |
| 网页版在线体验（PWA） | `https://gentlepirate.github.io/photo-reader/` |
| 热更新清单（安卓端“更新清单地址”默认值） | `https://gentlepirate.github.io/photo-reader/updates/latest.json` |
| 热更新包 | `https://gentlepirate.github.io/photo-reader/updates/photo-reader-web-<version>.zip` |

- 默认值定义在 `src/lib/settings.js` 的 `DEFAULT_UPDATE_MANIFEST_URL`：设置里留空或填了无效地址时回退到它；填自定义地址则覆盖它。要换域名就改这个常量并重新发版。
- `gh-pages` 分支根目录 = `dist/` 网页版 + `updates/`（`latest.json` 与历史 zip 全部保留）。GitHub Pages 强制 HTTPS，带 `Access-Control-Allow-Origin: *`，无需登录即可下载，满足热更新源要求。
- GitHub Pages 默认给静态文件 `Cache-Control: max-age=600`（约 10 分钟）；`UpdateService` 拉清单时用了 `cache: 'no-store'`，刚发布的版本一般可立即看到。
- 限制：站点与仓库建议不超过 1 GB（单个 zip 约 330 KB，足够发很多个版本）；免费账户要求仓库公开；Pages 地址在中国大陆的可达性没有保障，若手机访问不畅，换对象存储/自建域名即可（同一条发布链路，改传目录即可）。

### 7.2 发布到 GitHub Pages（`npm run publish:pages`）

前置：本机有 `GITHUB_TOKEN` 环境变量（classic PAT，勾选 `repo` 权限；只在请求时用，不写进仓库和 `.git/config`）。

```bash
# 1) 改 package.json 的 version（例如 1.1.0）并写更新说明
npm run build
npm run pack:update -- --notes "本次更新说明"
# 2) 发布：校验 zip 与 dist 一致 → 更新 gh-pages（保留历史 zip）→ 首次自动开启 Pages → 等构建完成
npm run publish:pages
# 演练（只组装到 .pages-stage/，不推送）：
npm run publish:pages -- --dry-run
```

脚本行为：

1. 校验 `release/latest.json` 版本与 `package.json` 一致、zip 文件列表与内容逐一与 `dist/` 相同（防止清单是新的、包是旧的）。
2. 克隆已有 `gh-pages`，保留 `.git` 与 `updates/*.zip`，清掉旧网页版文件后写入新的 `dist/`、`.nojekyll`、`updates/<zip>` 与 `updates/latest.json`。
3. 提交并强制推送到 `gh-pages`；调用 Pages API 开启/校正来源为 `gh-pages` 根目录，并轮询 `pages/builds/latest` 直到 `built`。
4. 打印站点地址、清单地址与更新包地址。

### 7.3 在 GitHub 网页上一键发版（GitHub Actions）

仓库已带 `.github/workflows/pages.yml`，流程：安装依赖 → 单元测试 → 构建 → 打包 zip 与 latest.json → `npm run publish:pages`（更新 `gh-pages` 并确认 Pages）。

1. **网页 / 手机端手动**：仓库 → Actions → 左侧选「发布到 GitHub Pages」→ Run workflow（分支 `main`；可填“更新说明”，留空用默认说明）→ 点 Run workflow。约 1–2 分钟完成。
2. **推送标签**：`git tag v1.0.2 && git push origin v1.0.2`。
3. **本地命令行**：`GITHUB_TOKEN=… npm run publish:pages`（见 7.2）。

发新版前先把 `package.json` 的 `version` 改大并提交（工作流按仓库里的版本号打包）。工作流使用仓库自带的 `GITHUB_TOKEN`，它只在这个仓库内有效、会自动过期，不需要手工配置 Secrets。

### 7.4 GITHUB_TOKEN 怎么生成（给本地发布脚本 / 交给 MiniMax Code 时用）

密钥库里的 `GITHUB_TOKEN` 只用于发布，**绝不要提交到仓库**。过期或更换时按下面重新生成：

**方式 A：Fine-grained token（推荐，权限最小）**

1. 打开 https://github.com/settings/personal-access-tokens/new （头像 → Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token）。
2. Token name 填 `photo-reader-deploy`；Resource owner 选 `gentlepirate`；Expiration 按需选 7 / 30 / 90 天。
3. Repository access 选 **Only select repositories** → 勾选 `gentlepirate/photo-reader`。
4. Repository permissions 里逐个添加并设为 **Read and write**：
   - `Contents`（推送源码与 `gh-pages` 分支）— 必需
   - `Workflows`（提交 `.github/workflows/` 下的文件）— 必需
   - `Pages`（开启 Pages、读取构建状态）— 必需
   - `Actions`（触发与查看工作流）— 推荐
   - `Metadata`（显示为 Required，自动带上）— 不用改

   其余权限（Issues、Discussions 等）不勾；Account permissions 留空。
5. 点 Generate token，复制 `github_pat_…` 开头的字符串（只显示一次）。
6. 用法二选一：贴给 MiniMax Code，由它存进加密密钥库（名字 `GITHUB_TOKEN`）；或在本机终端临时使用：`export GITHUB_TOKEN=github_pat_…` 后再运行 `npm run publish:pages`。

**方式 B：Classic token（勾选项更少）**

1. 打开 https://github.com/settings/tokens/new （… → Developer settings → Personal access tokens → Tokens (classic) → Generate new token (classic)）。
2. Note 填 `photo-reader-deploy`，Expiration 按需。
3. Scopes 勾 **`repo`**（最上面整项）和 **`workflow`**。
4. Generate token，复制 `ghp_…` 开头的字符串，用法同上。

**验证 token 是否有效且有权限**

```bash
curl -s -H "Authorization: Bearer $GITHUB_TOKEN" https://api.github.com/user
# 应返回 "login": "gentlepirate"；返回 401 说明 token 无效/已过期
curl -s -H "Authorization: Bearer $GITHUB_TOKEN" https://api.github.com/repos/gentlepirate/photo-reader
# 应包含 "permissions": {"admin": true, "push": true, ...}；403 说明仓库范围或权限没选够
```

安全提示：token 等同于账号对该仓库的写权限。贴到对话里后会被存进加密密钥库（不写进仓库、不写进 `.git/config`）；用完后随时可以在 https://github.com/settings/personal-access-tokens （或 Tokens (classic) 页面）撤销或删除。
