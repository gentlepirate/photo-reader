import { AppError, ErrorCodes, briefDetail } from './errors.js';

/**
 * 版本比较：支持 1.2.3 / 1.2.3-beta.1 这类形式。
 * 返回正数表示 a 比 b 新，负数表示 a 比 b 旧，0 表示相同。
 */
export function compareVersions(a, b) {
  const parse = (value) =>
    String(value ?? '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => {
        const number = Number.parseInt(part, 10);
        return Number.isFinite(number) ? number : 0;
      });
  const left = parse(a);
  const right = parse(b);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i += 1) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export function isValidManifestUrl(url) {
  if (typeof url !== 'string' || !url.trim()) return false;
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/** 校验并规范化更新清单 JSON。相对 zip 地址会基于清单地址解析。 */
export function normalizeUpdateManifest(data, manifestUrl) {
  if (!data || typeof data !== 'object') {
    throw new AppError(ErrorCodes.UPDATE, '更新清单格式不正确。');
  }
  const version = String(data.version ?? '').trim();
  const zipUrl = String(data.url ?? '').trim();
  if (!version || !zipUrl) {
    throw new AppError(ErrorCodes.UPDATE, '更新清单缺少 version 或 url。');
  }
  let resolvedZip;
  try {
    resolvedZip = new URL(zipUrl, manifestUrl).href;
  } catch (error) {
    throw new AppError(ErrorCodes.UPDATE, '更新包地址无效。', { cause: error });
  }
  if (!/^https?:\/\//i.test(resolvedZip)) {
    throw new AppError(ErrorCodes.UPDATE, '更新包地址必须以 https:// 开头。');
  }
  return {
    version,
    url: resolvedZip,
    notes: typeof data.notes === 'string' ? data.notes.slice(0, 500) : '',
    publishedAt: typeof data.publishedAt === 'string' ? data.publishedAt : ''
  };
}

async function defaultFetchManifest(manifestUrl, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(manifestUrl, { cache: 'no-store', headers: { Accept: 'application/json' } });
  } catch (error) {
    throw new AppError(ErrorCodes.NETWORK, '检查更新失败：网络连接不可用。', { cause: error, retryable: true });
  }
  if (!response.ok) {
    throw new AppError(ErrorCodes.UPDATE, '检查更新失败：更新源返回 HTTP ' + response.status + '。', { status: response.status });
  }
  let data;
  try {
    data = await response.json();
  } catch (error) {
    throw new AppError(ErrorCodes.UPDATE, '检查更新失败：更新清单不是有效的 JSON。', { cause: error });
  }
  return normalizeUpdateManifest(data, manifestUrl);
}

/**
 * 应用更新服务。
 * - 安卓 APK（Capacitor）：通过 @capgo/capacitor-updater 下载并切换 Web 更新包（zip）。
 *   常规界面/逻辑/提示词更新都不需要重装 APK；新增原生插件或权限时才需要发新 APK。
 * - 网页版 / PWA：由服务器部署与 Service Worker 自动更新，不使用此热更新通道。
 *
 * 更新清单 latest.json 约定：
 *   { "version": "1.1.0", "url": "photo-reader-web-1.1.0.zip", "notes": "更新说明" }
 * zip 内根目录（或唯一子目录）必须包含 index.html，即 Vite 的 dist 目录内容。
 */
export class UpdateService {
  constructor(options = {}) {
    const {
      isNative = false,
      getManifestUrl = () => '',
      currentVersion = '1.0.0',
      fetchImpl = (...args) => globalThis.fetch(...args),
      loadUpdater = defaultLoadUpdater,
      isPluginAvailable = () => true,
      onEvent = () => {}
    } = options;
    this.isNative = Boolean(isNative);
    this.isPluginAvailable = isPluginAvailable;
    this.getManifestUrl = getManifestUrl;
    this.currentVersion = currentVersion;
    this.fetchImpl = fetchImpl;
    this.loadUpdater = loadUpdater;
    this.onEvent = onEvent;
    this.updater = null;
    this.ready = false;
  }

  /** 应用启动时调用：通知原生插件“已成功启动”，并按配置在后台检查更新。 */
  async init({ autoCheck = true } = {}) {
    if (!this.isNative) {
      this.ready = true;
      return { status: 'web' };
    }
    // 原生端没有注册热更新插件（例如排查白屏时临时去掉）时直接标记不可用，避免调用后报错。
    if (!this.isPluginAvailable()) {
      this.updater = null;
      this.ready = true;
      return { status: 'unavailable' };
    }
    try {
      this.updater = await this.loadUpdater();
    } catch (error) {
      this.updater = null;
    }
    if (!this.updater) {
      this.ready = true;
      return { status: 'unavailable' };
    }
    try {
      await this.updater.notifyAppReady();
    } catch {
      /* notifyAppReady 失败不应阻塞应用使用；下次启动插件会自动回滚到内置包 */
    }
    this.ready = true;
    if (autoCheck && this.getManifestUrl()) {
      // 后台检查，不阻塞首屏；失败静默处理，避免打扰。
      void this.autoCheck();
    }
    return { status: 'ready' };
  }

  async currentBundleVersion() {
    if (!this.updater) return this.currentVersion;
    try {
      const info = await this.updater.current();
      return info?.bundle?.version || this.currentVersion;
    } catch {
      return this.currentVersion;
    }
  }

  async fetchManifest(manifestUrl = this.getManifestUrl()) {
    if (!isValidManifestUrl(manifestUrl)) {
      throw new AppError(ErrorCodes.CONFIG_MISSING, '请先在设置里填写有效的更新清单地址（https://…/latest.json）。');
    }
    return defaultFetchManifest(manifestUrl.trim(), this.fetchImpl);
  }

  /**
   * 检查并下载更新，但不立即应用。
   * 返回 { status, manifest?, bundle?, current? }：
   *   web | unconfigured | unavailable | up-to-date | downloaded
   */
  async checkAndDownload() {
    if (!this.isNative) return { status: 'web' };
    const manifestUrl = this.getManifestUrl();
    if (!isValidManifestUrl(manifestUrl)) return { status: 'unconfigured' };
    if (!this.updater) return { status: 'unavailable' };
    const manifest = await this.fetchManifest(manifestUrl);
    const current = await this.currentBundleVersion();
    if (compareVersions(manifest.version, current) <= 0) {
      return { status: 'up-to-date', current, manifest };
    }
    let bundle;
    try {
      bundle = await this.updater.download({ url: manifest.url, version: manifest.version });
    } catch (error) {
      throw new AppError(ErrorCodes.UPDATE, '更新包下载失败：' + briefDetail(error?.message || '请稍后重试', 120), { cause: error });
    }
    return { status: 'downloaded', bundle, manifest, current };
  }

  /** 后台静默检查：下载完成后排队到下次启动/切回应用时生效。 */
  async autoCheck() {
    try {
      const result = await this.checkAndDownload();
      if (result.status === 'downloaded' && result.bundle) {
        await this.updater.next({ id: result.bundle.id });
        this.onEvent({ type: 'downloaded-next', version: result.manifest.version, notes: result.manifest.notes });
      }
      return result;
    } catch (error) {
      this.onEvent({ type: 'auto-check-failed', message: briefDetail(error?.message || '检查更新失败', 160) });
      return { status: 'error', message: error?.message || '检查更新失败' };
    }
  }

  /** 立即应用已下载的更新包（会重启 WebView）。 */
  async applyNow(bundle) {
    if (!this.updater) throw new AppError(ErrorCodes.UPDATE, '当前环境不支持热更新。');
    await this.updater.set({ id: bundle.id });
  }

  /** 下次启动/切回应用时应用更新。 */
  async applyNext(bundle) {
    if (!this.updater) throw new AppError(ErrorCodes.UPDATE, '当前环境不支持热更新。');
    await this.updater.next({ id: bundle.id });
  }
}

async function defaultLoadUpdater() {
  const module = await import('@capgo/capacitor-updater');
  return module.CapacitorUpdater;
}
