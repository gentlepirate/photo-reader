import { describe, it, expect, vi } from 'vitest';
import {
  compareVersions,
  isValidManifestUrl,
  normalizeUpdateManifest,
  UpdateService
} from '../../src/lib/updater.js';
import { AppError, ErrorCodes } from '../../src/lib/errors.js';

const MANIFEST_URL = 'https://updates.example.com/photo-reader/latest.json';

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

function createFakeUpdater(overrides = {}) {
  const calls = [];
  return {
    calls,
    notifyAppReady: vi.fn(async () => {
      calls.push(['notifyAppReady']);
      return { bundle: { version: '1.0.0' } };
    }),
    current: vi.fn(async () => {
      calls.push(['current']);
      return { bundle: { version: overrides.currentVersion || '1.0.0' } };
    }),
    download: vi.fn(async (options) => {
      calls.push(['download', options]);
      return { id: 'bundle-downloaded-1', version: options.version };
    }),
    next: vi.fn(async (options) => {
      calls.push(['next', options]);
      return { id: options.id, version: overrides.nextVersion || '1.1.0' };
    }),
    set: vi.fn(async (options) => {
      calls.push(['set', options]);
    })
  };
}

function makeService(overrides = {}) {
  const updater = overrides.updater || createFakeUpdater({ currentVersion: overrides.currentVersion || '1.0.0' });
  const rawFetch = overrides.fetchImpl || (async () => jsonResponse({ version: '1.1.0', url: './photo-reader-1.1.0.zip', notes: '新功能' }));
  const fetchImpl = vi.fn(rawFetch);
  const events = [];
  const service = new UpdateService({
    isNative: overrides.isNative ?? true,
    getManifestUrl: () => (overrides.manifestUrl === undefined ? MANIFEST_URL : overrides.manifestUrl),
    currentVersion: overrides.currentVersion || '1.0.0',
    fetchImpl,
    loadUpdater: overrides.loadUpdater || (async () => updater),
    onEvent: (event) => events.push(event)
  });
  return { service, updater, fetchImpl, events };
}

describe('版本比较', () => {
  it('按数字比较，而不是字符串比较', () => {
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('v1.2.0', '1.2')).toBe(0);
    expect(compareVersions('1.0.0', '1.0.1')).toBeLessThan(0);
    expect(compareVersions('2.0', '10.0')).toBeLessThan(0);
    expect(compareVersions('', '1.0.0')).toBeLessThan(0);
  });

  it('忽略预发布后缀，只比较数字主体', () => {
    expect(compareVersions('1.2.0-beta.1', '1.2.0')).toBe(0);
    expect(compareVersions('1.2.1-beta', '1.2.0')).toBeGreaterThan(0);
  });
});

describe('更新清单校验', () => {
  it('isValidManifestUrl 只接受 http/https', () => {
    expect(isValidManifestUrl('https://example.com/latest.json')).toBe(true);
    expect(isValidManifestUrl('http://127.0.0.1:8080/latest.json')).toBe(true);
    expect(isValidManifestUrl('')).toBe(false);
    expect(isValidManifestUrl('not a url')).toBe(false);
    expect(isValidManifestUrl('ftp://example.com/latest.json')).toBe(false);
    expect(isValidManifestUrl(null)).toBe(false);
  });

  it('相对 zip 地址基于清单地址解析', () => {
    const manifest = normalizeUpdateManifest({ version: '1.2.0', url: './bundles/app-1.2.0.zip', notes: '优化识字' }, MANIFEST_URL);
    expect(manifest).toEqual({
      version: '1.2.0',
      url: 'https://updates.example.com/photo-reader/bundles/app-1.2.0.zip',
      notes: '优化识字',
      publishedAt: ''
    });
  });

  it('绝对 zip 地址保持不变', () => {
    const manifest = normalizeUpdateManifest({ version: '1.2.0', url: 'https://cdn.example.com/app.zip' }, MANIFEST_URL);
    expect(manifest.url).toBe('https://cdn.example.com/app.zip');
  });

  it('缺失字段或非法数据抛 UPDATE', () => {
    expect(() => normalizeUpdateManifest({}, MANIFEST_URL)).toThrowError(AppError);
    expect(() => normalizeUpdateManifest({ version: '1.0.0' }, MANIFEST_URL)).toThrowError(AppError);
    expect(() => normalizeUpdateManifest(null, MANIFEST_URL)).toThrowError(AppError);
    try {
      normalizeUpdateManifest({ version: '1.0.0' }, MANIFEST_URL);
    } catch (error) {
      expect(error.code).toBe(ErrorCodes.UPDATE);
    }
  });
});

describe('UpdateService（网页模式）', () => {
  it('非原生环境不加载插件、不下载，返回 web', async () => {
    const loadUpdater = vi.fn();
    const { service } = makeService({ isNative: false, loadUpdater });
    expect(await service.init()).toEqual({ status: 'web' });
    expect(await service.checkAndDownload()).toEqual({ status: 'web' });
    expect(loadUpdater).not.toHaveBeenCalled();
  });
});

describe('UpdateService（安卓原生模式）', () => {
  it('init 调用 notifyAppReady；关闭自动检查时不发请求', async () => {
    const { service, updater, fetchImpl } = makeService();
    const result = await service.init({ autoCheck: false });
    expect(result).toEqual({ status: 'ready' });
    expect(updater.notifyAppReady).toHaveBeenCalledTimes(1);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('未配置或非法更新地址时返回 unconfigured', async () => {
    const empty = makeService({ manifestUrl: '' });
    expect(await empty.service.checkAndDownload()).toEqual({ status: 'unconfigured' });
    const bad = makeService({ manifestUrl: 'not-a-url' });
    expect(await bad.service.checkAndDownload()).toEqual({ status: 'unconfigured' });
  });

  it('插件不可用时返回 unavailable，不阻塞应用', async () => {
    const { service } = makeService({ loadUpdater: async () => { throw new Error('no plugin'); } });
    expect(await service.init()).toEqual({ status: 'unavailable' });
    expect(await service.checkAndDownload()).toEqual({ status: 'unavailable' });
  });

  it('已是最新版本时不下载', async () => {
    const { service, updater, fetchImpl } = makeService({ currentVersion: '1.1.0' });
    await service.init({ autoCheck: false });
    const result = await service.checkAndDownload();
    expect(result.status).toBe('up-to-date');
    expect(result.current).toBe('1.1.0');
    expect(updater.download).not.toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe(MANIFEST_URL);
  });

  it('发现新版本时下载更新包（相对地址解析正确）', async () => {
    const { service, updater } = makeService();
    await service.init({ autoCheck: false });
    const result = await service.checkAndDownload();
    expect(result.status).toBe('downloaded');
    expect(result.manifest.version).toBe('1.1.0');
    expect(result.manifest.url).toBe('https://updates.example.com/photo-reader/photo-reader-1.1.0.zip');
    expect(result.bundle).toEqual({ id: 'bundle-downloaded-1', version: '1.1.0' });
    expect(updater.download).toHaveBeenCalledWith({
      url: 'https://updates.example.com/photo-reader/photo-reader-1.1.0.zip',
      version: '1.1.0'
    });
  });

  it('applyNext / applyNow 分别调用 next / set，并携带 bundle id', async () => {
    const { service, updater } = makeService();
    await service.init({ autoCheck: false });
    const { bundle } = await service.checkAndDownload();
    await service.applyNext(bundle);
    expect(updater.next).toHaveBeenCalledWith({ id: 'bundle-downloaded-1' });
    await service.applyNow(bundle);
    expect(updater.set).toHaveBeenCalledWith({ id: 'bundle-downloaded-1' });
  });

  it('自动检查：下载后排队到下次启动，并通知事件', async () => {
    const { service, updater, events } = makeService();
    await service.init({ autoCheck: false });
    const result = await service.autoCheck();
    expect(result.status).toBe('downloaded');
    expect(updater.next).toHaveBeenCalledWith({ id: 'bundle-downloaded-1' });
    expect(events).toEqual([{ type: 'downloaded-next', version: '1.1.0', notes: '新功能' }]);
  });

  it('自动检查失败：不抛出，发出 auto-check-failed 事件', async () => {
    const { service, events } = makeService({ fetchImpl: async () => { throw new TypeError('offline'); } });
    await service.init({ autoCheck: false });
    const result = await service.autoCheck();
    expect(result.status).toBe('error');
    expect(events[0].type).toBe('auto-check-failed');
    expect(events[0].message).toContain('网络');
  });

  it('更新清单 HTTP 错误抛出 UPDATE', async () => {
    const { service } = makeService({ fetchImpl: async () => new Response('nope', { status: 404 }) });
    await service.init({ autoCheck: false });
    await expect(service.checkAndDownload()).rejects.toMatchObject({ code: ErrorCodes.UPDATE });
  });

  it('更新清单不是 JSON 时抛出 UPDATE', async () => {
    const { service } = makeService({ fetchImpl: async () => new Response('<html>oops</html>', { status: 200 }) });
    await service.init({ autoCheck: false });
    await expect(service.checkAndDownload()).rejects.toMatchObject({ code: ErrorCodes.UPDATE });
  });

  it('下载失败时抛出带说明的 UPDATE 错误', async () => {
    const updater = createFakeUpdater();
    updater.download = vi.fn(async () => {
      throw new Error('network reset');
    });
    const { service } = makeService({ updater });
    await service.init({ autoCheck: false });
    await expect(service.checkAndDownload()).rejects.toThrowError(/更新包下载失败/);
  });

  it('current() 读取失败时回退到内置版本号', async () => {
    const updater = createFakeUpdater();
    updater.current = vi.fn(async () => {
      throw new Error('oops');
    });
    const { service } = makeService({ updater, currentVersion: '1.0.0' });
    await service.init({ autoCheck: false });
    expect(await service.currentBundleVersion()).toBe('1.0.0');
  });
});
