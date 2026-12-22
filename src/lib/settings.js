import { clampPlaybackSpeed } from './format.js';
import {
  DEFAULT_BASE_URL,
  DEFAULT_OCR_MODEL,
  DEFAULT_TTS_MODEL,
  DEFAULT_VOICE_ID,
  OCR_MODELS,
  REGION_OPTIONS,
  TTS_MODELS,
  VOICES,
  normalizeBaseUrl
} from './minimax.js';

export const SETTINGS_STORAGE_KEY = 'photo-reader.settings.v1';

/** 音色方案版本：v2 起默认音色改为“博物馆讲解员”（端庄播音女声）。 */
export const VOICE_SCHEMA_VERSION = 2;
const LEGACY_DEFAULT_VOICE_IDS = Object.freeze(['female-tianmei']);

/** 外观主题：跟随系统 / 浅色 / 深色。 */
export const THEMES = Object.freeze([
  { id: 'system', label: '跟随系统' },
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' }
]);

/** 识字图片档位：自动（先快速，不可靠再高清）/ 快速 / 高清。 */
export const OCR_QUALITIES = Object.freeze([
  { id: 'auto', label: '自动', hint: '先发 1400px 快速识别，遇到看不清再自动用高清重试' },
  { id: 'fast', label: '快速', hint: '1400px，约 2 秒，适合清楚的书页' },
  { id: 'hd', label: '高清', hint: '2000px，约 3–4 秒，适合小字或反光页面' }
]);

/** 官方热更新清单地址（GitHub Pages 托管）；用户可在设置里改成自己的地址。 */
export const DEFAULT_UPDATE_MANIFEST_URL = 'https://gentlepirate.github.io/photo-reader/updates/latest.json';

export const DEFAULT_SETTINGS = Object.freeze({
  apiKey: '',
  baseUrl: DEFAULT_BASE_URL,
  ocrModel: DEFAULT_OCR_MODEL,
  ocrQuality: 'auto',
  ttsModel: DEFAULT_TTS_MODEL,
  voiceId: DEFAULT_VOICE_ID,
  voiceVersion: VOICE_SCHEMA_VERSION,
  speed: 1.0,
  autoRead: true,
  theme: 'system',
  updateManifestUrl: DEFAULT_UPDATE_MANIFEST_URL,
  autoUpdate: true
});

const validOption = (value, list, fallback) => (list.some((item) => item.id === value) ? value : fallback);

/**
 * 校正设置对象：补齐默认值、限制取值范围、丢弃未知选项。
 * 未知/自定义的 http(s) baseUrl 会被保留（便于本地联调与测试）。
 */
export function normalizeSettings(input = {}) {
  const raw = input && typeof input === 'object' ? input : {};
  let baseUrl = DEFAULT_BASE_URL;
  if (typeof raw.baseUrl === 'string' && raw.baseUrl.trim()) {
    try {
      baseUrl = normalizeBaseUrl(raw.baseUrl);
    } catch {
      baseUrl = DEFAULT_BASE_URL;
    }
  }
  const speedNumber = Number(raw.speed);
  const speed = Number.isFinite(speedNumber) ? Math.round(clampPlaybackSpeed(speedNumber) * 100) / 100 : 1.0;
  // 旧版默认音色是甜美女声：未记录方案版本时自动迁移到新的讲解员音色；用户之后手动改回则保留。
  const rawVoiceId = raw.voiceVersion === VOICE_SCHEMA_VERSION
    ? raw.voiceId
    : LEGACY_DEFAULT_VOICE_IDS.includes(raw.voiceId) ? DEFAULT_VOICE_ID : raw.voiceId;
  return {
    apiKey: typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '',
    baseUrl,
    ocrModel: validOption(raw.ocrModel, OCR_MODELS, DEFAULT_OCR_MODEL),
    ocrQuality: validOption(raw.ocrQuality, OCR_QUALITIES, 'auto'),
    ttsModel: validOption(raw.ttsModel, TTS_MODELS, DEFAULT_TTS_MODEL),
    voiceId: validOption(rawVoiceId, VOICES, DEFAULT_VOICE_ID),
    voiceVersion: VOICE_SCHEMA_VERSION,
    speed,
    autoRead: raw.autoRead !== false,
    theme: validOption(raw.theme, THEMES, 'system'),
    updateManifestUrl: normalizeManifestUrl(raw.updateManifestUrl) || DEFAULT_UPDATE_MANIFEST_URL,
    autoUpdate: raw.autoUpdate !== false
  };
}

function normalizeManifestUrl(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
    return parsed.href;
  } catch {
    return '';
  }
}

export function hasApiKey(settings) {
  return Boolean(settings && typeof settings.apiKey === 'string' && settings.apiKey.trim());
}

/** 根据 baseUrl 找到对应区域；自定义地址返回 null。 */
export function regionIdForBaseUrl(baseUrl) {
  const normalized = String(baseUrl ?? '').replace(/\/+$/, '');
  return REGION_OPTIONS.find((region) => region.baseUrl === normalized)?.id ?? null;
}

export function createMemoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => void map.set(key, String(value)),
    removeItem: (key) => void map.delete(key)
  };
}

export function loadSettings(storage = globalThis.localStorage) {
  if (!storage) return normalizeSettings({});
  try {
    const raw = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return normalizeSettings({});
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return normalizeSettings({});
  }
}

export function saveSettings(settings, storage = globalThis.localStorage) {
  const normalized = normalizeSettings(settings);
  if (storage) storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
  return normalized;
}
