# 安卓构建指南

## 1. 工程是怎么来的

`android/` 由 `npx cap add android` 生成（Capacitor 8.7.1，`capacitor.config.json` 中 appId `com.photoreader.app`、appName `拍读`、webDir `dist`）。生成后只有少数地方需要维护：

- `android/app/build.gradle`：`versionCode`、`versionName`；未来签名配置。
- `capacitor.config.json`：`includePlugins` 为空数组时，`npx cap sync android` 不会把 `@capgo/capacitor-updater` 注册进原生工程（1.0.2 排查白屏时暂时如此，见 `decisions.md` D-14）。
- `android/app/src/main/res/`：应用图标（`mipmap-*`）与启动页资源。
- `android/app/src/main/AndroidManifest.xml`：当前只有 `INTERNET` 权限；拍照/选图走 WebView 的 `<input type="file">`，Capacitor 已处理，不需要额外声明相机权限。
- `android/local.properties`：指向本机 SDK 路径（`sdk.dir=/workspace/.toolchain/android-sdk`），**不要提交进版本库**。

每次 Web 代码变化后，需要把新的 `dist/` 复制进 `android/app/src/main/assets/public`：

```bash
npm run cap:sync          # = npm run build && npx cap sync android
```

## 2. 版本与 SDK

| 项 | 值 |
| --- | --- |
| applicationId / namespace | `com.photoreader.app` |
| minSdk | 24（Android 7.0） |
| compileSdk / targetSdk | 36（Android 16） |
| Gradle | 8.14.3（wrapper 指定） |
| Android Gradle Plugin | 8.13.0 |
| Java | 21（Temurin 21.0.13.1+2 LTS） |
| Capacitor | 8.7.1（`@capacitor/cli` 9.x 要求 Node ≥ 24，当前 Node 22 因此锁 8.x） |
| `@capgo/capacitor-updater` | ^8.54.7（需匹配 Capacitor 8） |
| versionName / versionCode | 1.1.0 / 5（1.0.0 为首次发布；1.0.2 为白屏修复排查版；1.0.3 为朗读控制升级版；1.1.0 为自动边框 + 拍后立即识别 + 逐句合成高亮 + 三主题 + 用量显示版） |

## 3. 本环境的工具链位置

当前沙箱原本没有 Java 与 Android SDK。为完成出包，工具链已装在 `/workspace/.toolchain/`（在工作区内，方便复用，但**不要打进 git**）：

```
/workspace/.toolchain/
├── jdk/                    Temurin JDK 21（来自清华 Adoptium 镜像）
├── android-sdk/
│   ├── cmdline-tools/latest/   sdkmanager（commandlinetools-linux-11076708）
│   ├── platform-tools/         adb 等
│   ├── platforms/android-36/
│   ├── build-tools/36.0.0/
│   └── licenses/
├── gradle-home/            GRADLE_USER_HOME（wrapper 发行版 + 依赖缓存）
└── dl/                     下载缓存（JDK/命令行工具压缩包，可删）
```

Gradle 发行版没有从 `services.gradle.org` 下载成功（10 秒读取超时），而是从腾讯云镜像 `https://mirrors.cloud.tencent.com/gradle/gradle-8.14.3-all.zip` 下载后放进 wrapper 缓存目录 `gradle-home/wrapper/dists/gradle-8.14.3-all/10utluxaxniiv4wxiphsi49nj/`。如果缓存被清空，重复同样操作即可（不需要改项目里的 `gradle-wrapper.properties`）：

```bash
D=/workspace/.toolchain/gradle-home/wrapper/dists/gradle-8.14.3-all/10utluxaxniiv4wxiphsi49nj
mkdir -p "$D"
curl -sSL -o "$D/gradle-8.14.3-all.zip" https://mirrors.cloud.tencent.com/gradle/gradle-8.14.3-all.zip
```

## 4. 构建命令

所有命令都需先设置环境变量（每个新 shell 都要）：

```bash
export JAVA_HOME=/workspace/.toolchain/jdk
export ANDROID_HOME=/workspace/.toolchain/android-sdk
export ANDROID_SDK_ROOT=$ANDROID_HOME
export GRADLE_USER_HOME=/workspace/.toolchain/gradle-home
export PATH=$JAVA_HOME/bin:$PATH
```

### Debug 包（可直接安装，带调试签名）

```bash
cd /workspace/photo-reader
npm run cap:sync
cd android
./gradlew assembleDebug --no-daemon
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

### Release 包（未签名 / 需自行签名）

```bash
cd /workspace/photo-reader/android
./gradlew assembleRelease --no-daemon
# 产物：android/app/build/outputs/apk/release/app-release-unsigned.apk
```

当前 `release` 未配置 `signingConfig`，产出的是未签名包，不能直接安装。正式发布时二选一：

1. **推荐**：用 `keytool` 生成自己的发布密钥，在 `android/app/build.gradle` 里配置 `signingConfigs.release`（或 `android/keystore.properties` 读取，**密钥文件与口令不进仓库**）。
   ```bash
   /workspace/.toolchain/jdk/bin/keytool -genkeypair -v -keystore ~/photo-reader-release.jks \
     -alias photoreader -keyalg RSA -keysize 2048 -validity 10000
   ```
2. 临时线路：在 `buildTypes.release` 里复用 `signingConfigs.debug`（或用 `apksigner` 给未签名包签名），仅供自用测试；换签名会导致覆盖安装失败，需先卸载旧版。

### 安装到设备

```bash
/workspace/.toolchain/android-sdk/platform-tools/adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

或把 APK 拷到手机用文件管理器点击安装（需允许“安装未知来源应用”）。

### 校验 APK 基本信息

```bash
BT=/workspace/.toolchain/android-sdk/build-tools/36.0.0
$BT/aapt2 dump badging android/app/build/outputs/apk/debug/app-debug.apk | head -20
$BT/apksigner verify --verbose android/app/build/outputs/apk/debug/app-debug.apk | head
```

### 发布 APK 到 GitHub Release

当前 `GITHUB_TOKEN`（fine-grained，Contents / Workflows / Pages / Actions 读写）即可创建 Release 并上传资产，**不需要额外授权**。

- 标签建议用 `apk-<版本>`，不要用 `v*`：`v*` 标签会触发 `.github/workflows/pages.yml` 自动发布网页版与热更新清单。
- 用 API 上传（示例，APK 路径按实际替换）：

```bash
REL=$(curl -sS -X POST -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" \
  -H "Content-Type: application/json" https://api.github.com/repos/gentlepirate/photo-reader/releases \
  -d '{"tag_name":"apk-1.0.2","name":"拍读 1.0.2","prerelease":true,"body":"更新说明"}')
ID=$(echo "$REL" | jq -r .id)
curl -sS -X POST -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" \
  -H "Content-Type: application/vnd.android.package-archive" \
  --data-binary @release/photo-reader-1.0.2-debug.apk \
  "https://uploads.github.com/repos/gentlepirate/photo-reader/releases/$ID/assets?name=photo-reader-1.0.2-debug.apk"
```

已发布：<https://github.com/gentlepirate/photo-reader/releases/tag/apk-1.0.2>（`photo-reader-1.0.2-debug.apk`，4,761,745 字节，匿名下载已验证）。

已发布：<https://github.com/gentlepirate/photo-reader/releases/tag/apk-1.0.3>（`photo-reader-1.0.3-debug.apk`，4,765,033 字节，sha256 `971b1a7d…3c86`；签名 SHA-256 `79ccbb6c…007e` 与 1.0.2 相同，可直接覆盖安装；匿名下载已验证）。

> **交付约定（2026-12-23，用户要求）**：用户反馈直接发 APK 无法下载，之后安卓安装包**一律先打成 ZIP 再交付**：`release/photo-reader-<版本>-apk.zip`（zip 根目录放 APK），同时上传 GitHub Release 与 GitHub Pages `downloads/` 直链，并在回复里给 ZIP 附件与链接。1.0.3 已补发：`release/photo-reader-1.0.3-apk.zip`（4,384,398 字节，sha256 `fe1750a6…1d67`），直链 <https://gentlepirate.github.io/photo-reader/downloads/photo-reader-1.0.3-apk.zip>。

## 5. 应用图标与启动图

`scripts/make-icons.py` 同时生成两套资源（只需 Pillow）：

- **PWA 图标**（`--web`）：`public/icons/` 下的 `icon-192.png`、`icon-512.png`、`icon-maskable-512.png`、`apple-touch-icon.png`、`icon-source.png`。
- **安卓资源**（`--android`）：墨绿圆角方形“书页 + 声波”图标，覆盖 `android/app/src/main/res/` 下
  - `mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/ic_launcher.png`（48/72/96/144/192 px）
  - `…/ic_launcher_round.png`（圆形裁切）
  - `…/ic_launcher_foreground.png`（自适应图标前景，108dp：108/162/216/324/432 px，透明底、内容在中心安全区）
  - `values/ic_launcher_background.xml` 的 `ic_launcher_background` 改为 `#184C3F`（与图标底色一致）
  - `drawable*/splash.png` 启动图（保持各目录原尺寸，墨绿底 + 居中图标）

```bash
python3 scripts/make-icons.py            # 两套都生成
python3 scripts/make-icons.py --android  # 只更新安卓图标/启动图
```

改完图标后照常 `./gradlew assembleDebug` 即可（纯资源改动，不需要 `cap:sync`）。注意：热更新包只替换 `assets/public`，**图标与启动图属于原生资源，改了必须发新 APK**。

## 6. 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| `Downloading from https://services.gradle.org/distributions/gradle-8.14.3-all.zip failed: timeout` | 网络到 Gradle 官网超时；按第 3 节用腾讯云镜像预置 zip。 |
| `SDK location not found` | 缺 `android/local.properties` 或未设 `ANDROID_HOME`；写入 `sdk.dir=/workspace/.toolchain/android-sdk`。 |
| `Input length = 1` / 乱码报错 | 文件编码问题，确保 `gradle.properties` 为 UTF-8。 |
| 改了 Web 代码但 APK 里没变 | 忘了 `npm run cap:sync`（只 `npm run build` 只更新 `dist/`，不会进安卓 assets）。 |
| 热更新 zip 装上后白屏 | zip 必须把 `index.html` 放在根（或唯一子目录），不能包含 `dist/` 外层目录；见 [updates.md](updates.md)。 |
| 内存不足 / 卡在 `compileDebugJavaWithJavac` | 本环境 2 核 5GB，建议 `--no-daemon` 并关闭其他重任务；`gradle.properties` 的 `org.gradle.jvmargs` 为 -Xmx1536m。 |

### 1.1.0 自动边框 + 逐句合成 + 多主题（2026-12-23）

| 项 | 结果 |
| --- | --- |
| 产物 | `release/photo-reader-1.1.0-debug.apk`（4,775,401 字节，sha256 `4f3df673…34d3`），versionCode 5 / versionName 1.1.0 |
| ZIP 交付 | `release/photo-reader-1.1.0-apk.zip`（4,395,388 字节，sha256 `f6c57ec4…5a682`） |
| 签名 | debug 签名，证书 SHA-256 `79ccbb6c…007e`（与 1.0.2/1.0.3 相同，可直接覆盖安装） |
| 发布 | GitHub Release tag `apk-1.1.0`；Pages 直链 `https://gentlepirate.github.io/photo-reader/downloads/photo-reader-1.1.0-apk.zip`（同目录补回 1.0.3 ZIP） |
| 密钥扫描 | 解包 APK `assets/` 搜索 `sk-[A-Za-z0-9]{16,}` 与 `MINIMAX_API_KEY` 无命中 |
| 网页版 / 热更新 | 已发布 1.1.0：`updates/latest.json` + `updates/photo-reader-web-1.1.0.zip`（340.5 KB） |
| 未验证 | 真机安装与 WebView 行为、硬件返回键 `popstate` |
