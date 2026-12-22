import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SETTINGS,
  DEFAULT_UPDATE_MANIFEST_URL,
  normalizeSettings,
  loadSettings,
  saveSettings,
  hasApiKey,
  regionIdForBaseUrl,
  createMemoryStorage,
  SETTINGS_STORAGE_KEY
} from '../../src/lib/settings.js';
import { DEFAULT_BASE_URL, DEFAULT_OCR_MODEL, DEFAULT_TTS_MODEL, DEFAULT_VOICE_ID, TTS_MODELS, VOICES } from '../../src/lib/minimax.js';

describe('设置规范化', () => {
  it('空对象得到安全默认值', () => {
    const s = normalizeSettings({});
    expect(s).toEqual(DEFAULT_SETTINGS);
    expect(s.baseUrl).toBe(DEFAULT_BASE_URL);
    expect(s.ocrModel).toBe(DEFAULT_OCR_MODEL);
    expect(s.ttsModel).toBe(DEFAULT_TTS_MODEL);
    expect(s.voiceId).toBe(DEFAULT_VOICE_ID);
    expect(s.autoRead).toBe(true);
    expect(s.autoUpdate).toBe(true);
    expect(s.updateManifestUrl).toBe(DEFAULT_UPDATE_MANIFEST_URL);
  });

  it('语速被限制在 0.1–5.0', () => {
    expect(normalizeSettings({ speed: 9 }).speed).toBe(5);
    expect(normalizeSettings({ speed: 0.01 }).speed).toBe(0.1);
    expect(normalizeSettings({ speed: -3 }).speed).toBe(0.1);
    expect(normalizeSettings({ speed: 1.234 }).speed).toBe(1.23);
    expect(normalizeSettings({ speed: 'abc' }).speed).toBe(1.0);
  });

  it('旧版默认音色（甜美女声）自动迁移为博物馆讲解员；手动选择后保留', () => {
    expect(DEFAULT_VOICE_ID).toBe('Chinese (Mandarin)_News_Anchor');
    expect(normalizeSettings({ voiceId: 'female-tianmei' }).voiceId).toBe(DEFAULT_VOICE_ID);
    expect(normalizeSettings({ voiceId: 'female-tianmei', voiceVersion: 1 }).voiceId).toBe(DEFAULT_VOICE_ID);
    const kept = normalizeSettings({ voiceId: 'female-tianmei', voiceVersion: 2 });
    expect(kept.voiceId).toBe('female-tianmei');
    expect(kept.voiceVersion).toBe(2);
    // 已经保存过的新版设置里手动选甜美女声，再读取时不会再被迁移走
    const storage = createMemoryStorage();
    saveSettings({ voiceId: 'female-tianmei', voiceVersion: 2 }, storage);
    expect(loadSettings(storage).voiceId).toBe('female-tianmei');
  });

  it('未知模型与音色回退到默认值，合法值保留', () => {
    expect(normalizeSettings({ ocrModel: '其他模型' }).ocrModel).toBe(DEFAULT_OCR_MODEL);
    expect(normalizeSettings({ ttsModel: 'ghost-model' }).ttsModel).toBe(DEFAULT_TTS_MODEL);
    expect(normalizeSettings({ ttsModel: TTS_MODELS[1].id }).ttsModel).toBe(TTS_MODELS[1].id);
    expect(normalizeSettings({ voiceId: 'nope' }).voiceId).toBe(DEFAULT_VOICE_ID);
    expect(normalizeSettings({ voiceId: VOICES[3].id }).voiceId).toBe(VOICES[3].id);
  });

  it('API Key 去除首尾空白；空值安全', () => {
    expect(normalizeSettings({ apiKey: '  sk-test  ' }).apiKey).toBe('sk-test');
    expect(normalizeSettings({ apiKey: null }).apiKey).toBe('');
    expect(normalizeSettings(null).apiKey).toBe('');
    expect(hasApiKey(normalizeSettings({ apiKey: '  ' }))).toBe(false);
    expect(hasApiKey(normalizeSettings({ apiKey: 'sk-x' }))).toBe(true);
  });

  it('baseUrl 仅接受 http/https；自定义地址会保留（便于本地联调）', () => {
    expect(normalizeSettings({ baseUrl: 'https://api.minimax.io/' }).baseUrl).toBe('https://api.minimax.io');
    expect(normalizeSettings({ baseUrl: 'http://127.0.0.1:9999/' }).baseUrl).toBe('http://127.0.0.1:9999');
    expect(normalizeSettings({ baseUrl: 'ftp://example.com' }).baseUrl).toBe(DEFAULT_BASE_URL);
    expect(normalizeSettings({ baseUrl: 'javascript:alert(1)' }).baseUrl).toBe(DEFAULT_BASE_URL);
    expect(normalizeSettings({ baseUrl: 'https://example.com/?a=1' }).baseUrl).toBe(DEFAULT_BASE_URL);
  });

  it('更新清单地址只接受 http/https；空值或无效值回退到官方更新源', () => {
    expect(normalizeSettings({ updateManifestUrl: 'https://example.com/app/latest.json' }).updateManifestUrl).toBe('https://example.com/app/latest.json');
    expect(normalizeSettings({ updateManifestUrl: 'not-a-url' }).updateManifestUrl).toBe(DEFAULT_UPDATE_MANIFEST_URL);
    expect(normalizeSettings({ updateManifestUrl: 'javascript:alert(1)' }).updateManifestUrl).toBe(DEFAULT_UPDATE_MANIFEST_URL);
    expect(normalizeSettings({ updateManifestUrl: '' }).updateManifestUrl).toBe(DEFAULT_UPDATE_MANIFEST_URL);
    expect(normalizeSettings({ autoUpdate: false }).autoUpdate).toBe(false);
  });

  it('autoRead 默认开启，显式 false 才关闭', () => {
    expect(normalizeSettings({}).autoRead).toBe(true);
    expect(normalizeSettings({ autoRead: false }).autoRead).toBe(false);
    expect(normalizeSettings({ autoRead: 0 }).autoRead).toBe(true);
  });

  it('区域识别', () => {
    expect(regionIdForBaseUrl('https://api.minimaxi.com')).toBe('cn');
    expect(regionIdForBaseUrl('https://api.minimaxi.com/')).toBe('cn');
    expect(regionIdForBaseUrl('https://api.minimax.io')).toBe('intl');
    expect(regionIdForBaseUrl('http://127.0.0.1:9999')).toBe(null);
  });
});

describe('设置读写', () => {
  it('保存后可原样读回', () => {
    const storage = createMemoryStorage();
    const saved = saveSettings({ apiKey: 'sk-demo', voiceId: VOICES[2].id, speed: 1.25, autoRead: false, ttsModel: TTS_MODELS[1].id }, storage);
    expect(saved.apiKey).toBe('sk-demo');
    const loaded = loadSettings(storage);
    expect(loaded).toEqual(saved);
    expect(JSON.parse(storage.getItem(SETTINGS_STORAGE_KEY)).apiKey).toBe('sk-demo');
  });

  it('损坏的 JSON 或存储异常时回退默认值', () => {
    const bad = { getItem: () => '{broken', setItem: () => {} };
    expect(loadSettings(bad)).toEqual(DEFAULT_SETTINGS);
    const throwing = {
      getItem: () => {
        throw new Error('denied');
      }
    };
    expect(loadSettings(throwing)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
  });
});
