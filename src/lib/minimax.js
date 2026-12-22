import { AppError, ErrorCodes, briefDetail } from './errors.js';
import { buildOcrMessages, CONNECTION_TEST_PROMPT } from './prompts.js';
import { cleanOcrText, countChars, isNoText, splitForTts, TTS_CHUNK_MAX_CHARS } from './text.js';

/** MiniMax 国内站地址（默认；本项目实测 Key 在国内站有效）。 */
export const DEFAULT_BASE_URL = 'https://api.minimaxi.com';

export const REGION_OPTIONS = Object.freeze([
  { id: 'cn', label: '国内站', hint: 'api.minimaxi.com', baseUrl: 'https://api.minimaxi.com' },
  { id: 'intl', label: '国际站', hint: 'api.minimax.io', baseUrl: 'https://api.minimax.io' }
]);

/**
 * 只开放实测可用的模型。
 * MiniMax-M3.1-Flash / MiniMax-M4 强制 adaptive thinking，会显著拖慢识字且输出可能混入思考内容，
 * 因此首版不作为 OCR 模型选项（见 docs/decisions.md）。
 */
export const OCR_MODELS = Object.freeze([
  { id: 'MiniMax-M3', label: 'MiniMax-M3', hint: '关闭思考模式，识字快且干净（推荐）' }
]);

export const TTS_MODELS = Object.freeze([
  { id: 'speech-2.8-hd', label: 'speech-2.8-hd', hint: '音质优先：更自然、更耐听（推荐）' },
  { id: 'speech-2.8-turbo', label: 'speech-2.8-turbo', hint: '速度优先，音质略逊于 hd' }
]);

/**
 * 全部经过真实接口验证可用的中文音色。
 * 默认使用“博物馆讲解员”：MiniMax 系统音色 Chinese (Mandarin)_News_Anchor，
 * 官方描述为“专业、播音腔的中年女性新闻主播，标准普通话”，端庄沉稳、字正腔圆。
 */
export const VOICES = Object.freeze([
  { id: 'Chinese (Mandarin)_News_Anchor', label: '博物馆讲解员', hint: '端庄播音女声，字正腔圆（推荐）' },
  { id: 'female-chengshu-jingpin', label: '成熟女声·精修', hint: '端庄知性，气息更稳，耐听' },
  { id: 'female-yujie-jingpin', label: '知性女声·精修', hint: '沉稳自然，适合长篇讲解' },
  { id: 'female-chengshu', label: '成熟女声', hint: '端庄知性，稳重大气' },
  { id: 'Chinese (Mandarin)_Wise_Women', label: '阅历女声', hint: '从容抒情，娓娓道来' },
  { id: 'female-yujie', label: '知性女声', hint: '沉稳自然' },
  { id: 'Chinese (Mandarin)_Gentle_Senior', label: '温柔学姐', hint: '温和清晰，亲和耐听' },
  { id: 'female-tianmei', label: '甜美女声', hint: '清晰亲切' },
  { id: 'female-shaonv', label: '清亮少女', hint: '年轻、轻快' },
  { id: 'male-qn-jingying', label: '青年男声', hint: '干净沉稳' },
  { id: 'male-qn-badao', label: '低沉男声', hint: '有磁性' },
  { id: 'Chinese (Mandarin)_Warm_Girl', label: '温暖少女', hint: '柔和、有陪伴感' },
  { id: 'Chinese (Mandarin)_Gentleman', label: '温润男声', hint: '温和舒缓' }
]);

export const DEFAULT_OCR_MODEL = 'MiniMax-M3';
export const DEFAULT_TTS_MODEL = 'speech-2.8-hd';
export const DEFAULT_VOICE_ID = 'Chinese (Mandarin)_News_Anchor';

const THINKING_DISABLED = Object.freeze({ type: 'disabled' });

export function normalizeBaseUrl(url) {
  const raw = String(url ?? '').trim().replace(/\/+$/, '');
  if (!raw) return DEFAULT_BASE_URL;
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError(ErrorCodes.CONFIG_MISSING, '接口地址格式无效，请在设置里重新选择区域。');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new AppError(ErrorCodes.CONFIG_MISSING, '接口地址必须以 https:// 开头。');
  }
  if (parsed.search || parsed.hash) {
    throw new AppError(ErrorCodes.CONFIG_MISSING, '接口地址不能带查询参数。');
  }
  return raw;
}

export function normalizeRegionBaseUrl(baseUrl) {
  return normalizeBaseUrl(baseUrl);
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new AppError(ErrorCodes.API, '语音服务返回的音频数据格式无效，请稍后重试。');
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/** 从 OpenAI / MiniMax 两种错误结构里提取服务端说明。 */
export function extractProviderMessage(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (payload.error) {
    if (typeof payload.error === 'string') return payload.error;
    if (typeof payload.error.message === 'string') return payload.error.message;
  }
  if (payload.base_resp && payload.base_resp.status_msg) return String(payload.base_resp.status_msg);
  if (typeof payload.message === 'string') return payload.message;
  return '';
}

/** 根据 HTTP 状态码与服务端说明映射成面向用户的错误。 */
export function errorFromHttp(status, payload) {
  const detail = briefDetail(extractProviderMessage(payload));
  const lower = detail.toLowerCase();
  if (status === 401 || status === 403 || /invalid api key|authorized_error|unauthor|authentication|api key|无效.*key|密钥/.test(lower)) {
    return new AppError(ErrorCodes.AUTH, 'API Key 无效或没有权限。请到设置里检查 Key，并确认区域选择（国内站 / 国际站）正确。', { status, detail });
  }
  if (status === 429 || /rate limit|too many requests|qps|频率|限流/.test(lower)) {
    return new AppError(ErrorCodes.RATE_LIMIT, '请求太频繁或额度受限，请稍等几秒再试。', { status, detail, retryable: true });
  }
  if (/insufficient|balance|quota|余额|额度|欠费/.test(lower)) {
    return new AppError(ErrorCodes.QUOTA, 'MiniMax 账户额度不足，请到 MiniMax 控制台查看余额或套餐。', { status, detail });
  }
  if (status >= 500) {
    return new AppError(ErrorCodes.SERVER, 'MiniMax 服务暂时不可用，请稍后重试。', { status, detail, retryable: true });
  }
  return new AppError(ErrorCodes.API, 'MiniMax 返回错误' + (detail ? '：' + detail : '（HTTP ' + status + '）'), { status, detail });
}

/** 处理 HTTP 200 但 base_resp.status_code 非 0 的 MiniMax 业务错误。 */
export function errorFromBaseResp(baseResp) {
  const code = Number(baseResp?.status_code);
  const detail = briefDetail(baseResp?.status_msg || '');
  const lower = detail.toLowerCase();
  if (code === 2049 || code === 1004 || /invalid api key|authorized|authentication|api key|密钥/.test(lower)) {
    return new AppError(ErrorCodes.AUTH, 'API Key 无效或没有权限。请到设置里检查 Key，并确认区域选择（国内站 / 国际站）正确。', { status: 200, detail });
  }
  if (/insufficient|balance|quota|余额|额度|欠费/.test(lower)) {
    return new AppError(ErrorCodes.QUOTA, 'MiniMax 账户额度不足，请到 MiniMax 控制台查看余额或套餐。', { status: 200, detail });
  }
  if (code === 1002 || /rate limit|too many|qps|频率|限流/.test(lower)) {
    return new AppError(ErrorCodes.RATE_LIMIT, '请求太频繁或额度受限，请稍等几秒再试。', { status: 200, detail, retryable: true });
  }
  return new AppError(ErrorCodes.API, 'MiniMax 返回错误' + (detail ? '：' + detail : '（错误码 ' + (Number.isFinite(code) ? code : '未知') + '）'), { status: 200, detail });
}

/** 兼容 content 为字符串或内容块数组两种返回形式。 */
export function extractContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((block) => {
        if (typeof block === 'string') return block;
        if (!block || typeof block !== 'object') return '';
        if (typeof block.text === 'string') return block.text;
        if (block.text && typeof block.text.value === 'string') return block.text.value;
        if (typeof block.content === 'string') return block.content;
        return '';
      })
      .join('');
  }
  if (content && typeof content === 'object') {
    if (typeof content.text === 'string') return content.text;
    if (typeof content.value === 'string') return content.value;
  }
  return '';
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * 创建一个带超时、重试与错误映射的 MiniMax 客户端。
 * 注意：API Key 只保存在本机设置中，仅通过 Authorization 头发送给 MiniMax，不写入日志。
 */
export function createMiniMaxClient(options = {}) {
  const {
    apiKey = '',
    baseUrl = DEFAULT_BASE_URL,
    fetchImpl = globalThis.fetch,
    ocrModel = DEFAULT_OCR_MODEL,
    ttsModel = DEFAULT_TTS_MODEL,
    voiceId = DEFAULT_VOICE_ID,
    timeoutMs = {},
    retries = 1,
    retryDelayMs = 700,
    sleep = defaultSleep,
    chunkMaxChars = TTS_CHUNK_MAX_CHARS
  } = options;

  if (typeof fetchImpl !== 'function') {
    throw new AppError(ErrorCodes.UNKNOWN, '当前环境不支持网络请求。');
  }
  const base = normalizeBaseUrl(baseUrl);
  const ocrTimeout = timeoutMs.ocr ?? 90000;
  const ttsTimeout = timeoutMs.tts ?? 60000;
  const chatTimeout = timeoutMs.chat ?? 30000;

  function requireKey() {
    if (!apiKey || !String(apiKey).trim()) {
      throw new AppError(ErrorCodes.CONFIG_MISSING, '还没有填写 MiniMax API Key，请先到设置里填写并保存。');
    }
  }

  async function fetchWithTimeout(path, { method = 'POST', body, signal, timeout }) {
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeout);
    const onExternalAbort = () => controller.abort();
    if (signal) {
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    try {
      return await fetchImpl(base + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + apiKey,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(body),
        signal: controller.signal
      });
    } catch (error) {
      if (signal?.aborted) {
        throw new AppError(ErrorCodes.ABORTED, '操作已取消。', { cause: error });
      }
      if (timedOut) {
        throw new AppError(ErrorCodes.TIMEOUT, '请求超时了，请检查网络后重试。', { cause: error, retryable: true });
      }
      throw new AppError(ErrorCodes.NETWORK, '网络连接失败，请检查手机网络后重试。', { cause: error, retryable: true });
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onExternalAbort);
    }
  }

  async function requestJson(path, body, { signal, timeout, allowRetry = true } = {}) {
    requireKey();
    const maxAttempts = allowRetry ? Math.max(0, retries) + 1 : 1;
    let lastError;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const response = await fetchWithTimeout(path, { body, signal, timeout });
        const rawText = await response.text();
        let payload = null;
        if (rawText) {
          try {
            payload = JSON.parse(rawText);
          } catch (error) {
            throw new AppError(ErrorCodes.API, '服务返回了无法解析的内容，请稍后重试。', { status: response.status, cause: error });
          }
        }
        if (!response.ok) {
          const httpError = errorFromHttp(response.status, payload);
          if (attempt < maxAttempts && httpError.retryable) {
            lastError = httpError;
            await sleep(retryDelayMs);
            continue;
          }
          throw httpError;
        }
        if (!payload || typeof payload !== 'object') {
          throw new AppError(ErrorCodes.API, '服务没有返回有效数据，请稍后重试。', { status: response.status });
        }
        return payload;
      } catch (error) {
        const appError = error instanceof AppError ? error : new AppError(ErrorCodes.UNKNOWN, '请求失败，请稍后重试。', { cause: error });
        const canRetry = allowRetry && attempt < maxAttempts && appError.retryable && appError.code !== ErrorCodes.ABORTED;
        if (!canRetry) throw appError;
        lastError = appError;
        await sleep(retryDelayMs);
      }
    }
    throw lastError || new AppError(ErrorCodes.UNKNOWN, '请求失败，请稍后重试。');
  }

  /**
   * 调用 MiniMax-M3 多模态对话接口做书页识字。
   * @param {{imageDataUrl: string, signal?: AbortSignal, model?: string}} params
   */
  async function transcribe({ imageDataUrl, signal, model = ocrModel } = {}) {
    requireKey();
    if (typeof imageDataUrl !== 'string' || !imageDataUrl.startsWith('data:image/')) {
      throw new AppError(ErrorCodes.INVALID_IMAGE, '图片数据无效，请重新拍摄。');
    }
    const payload = await requestJson(
      '/v1/chat/completions',
      {
        model,
        messages: buildOcrMessages(imageDataUrl),
        max_tokens: 8192,
        temperature: 0.1,
        stream: false,
        thinking: THINKING_DISABLED
      },
      { signal, timeout: ocrTimeout }
    );
    if (payload.base_resp && Number(payload.base_resp.status_code) !== 0) {
      throw errorFromBaseResp(payload.base_resp);
    }
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
    if (!choice || !choice.message) {
      throw new AppError(ErrorCodes.API, '识别服务没有返回结果，请重试。');
    }
    const rawContent = extractContent(choice.message.content);
    const text = cleanOcrText(rawContent);
    if (isNoText(text)) {
      throw new AppError(ErrorCodes.NO_TEXT, '没有识别到文字。请把书页拍得更清楚、更完整，或调整裁剪范围后重试。');
    }
    return {
      text,
      model,
      usage: payload.usage || null,
      finishReason: choice.finish_reason || null
    };
  }

  /**
   * 合成一段文本（需自行保证长度在上限内；长文本请用 synthesizeText）。
   */
  async function synthesize({ text, voiceId: voiceOverride, model = ttsModel, signal } = {}) {
    requireKey();
    const content = String(text ?? '').trim();
    if (!content) throw new AppError(ErrorCodes.NO_TEXT, '没有可朗读的文字。');
    const voice = voiceOverride || voiceId;
    const payload = await requestJson(
      '/v1/t2a_v2',
      {
        model,
        text: content,
        stream: false,
        voice_setting: { voice_id: voice, speed: 1.0, vol: 1.0, pitch: 0 },
        // 44.1 kHz / 128 kbps：人声更饱满清晰；实测流式与非流式均支持该组合。
        audio_setting: { sample_rate: 44100, bitrate: 128000, format: 'mp3', channel: 1 },
        language_boost: 'Chinese',
        output_format: 'hex'
      },
      { signal, timeout: ttsTimeout }
    );
    if (payload.base_resp && Number(payload.base_resp.status_code) !== 0) {
      throw errorFromBaseResp(payload.base_resp);
    }
    const hex = payload?.data?.audio;
    if (typeof hex !== 'string' || hex.length === 0) {
      throw new AppError(ErrorCodes.API, '语音服务没有返回音频数据，请重试。');
    }
    const audio = hexToBytes(hex);
    if (audio.length < 128) {
      throw new AppError(ErrorCodes.API, '语音服务返回的音频过短，请重试。');
    }
    const extra = payload.extra_info || {};
    return {
      audio,
      mimeType: 'audio/mpeg',
      durationMs: Number(extra.audio_length) || 0,
      usageCharacters: Number(extra.usage_characters) || 0,
      model,
      voiceId: voice
    };
  }

  /**
   * 自动分片并逐段合成语音。
   * @param {{text: string, signal?: AbortSignal, onProgress?: (done: number, total: number) => void, voiceId?: string, model?: string}} params
   */
  async function synthesizeText({ text, signal, onProgress, voiceId: voiceOverride, model = ttsModel } = {}) {
    requireKey();
    const chunks = splitForTts(text, chunkMaxChars);
    if (chunks.length === 0) throw new AppError(ErrorCodes.NO_TEXT, '没有可朗读的文字。');
    const segments = [];
    for (let index = 0; index < chunks.length; index += 1) {
      if (signal?.aborted) throw new AppError(ErrorCodes.ABORTED, '操作已取消。');
      const result = await synthesize({ text: chunks[index], voiceId: voiceOverride, model, signal });
      segments.push({
        audio: result.audio,
        mimeType: result.mimeType,
        durationMs: result.durationMs,
        charCount: countChars(chunks[index])
      });
      if (onProgress) onProgress(index + 1, chunks.length);
    }
    return {
      segments,
      totalDurationMs: segments.reduce((sum, item) => sum + (item.durationMs || 0), 0),
      totalChars: segments.reduce((sum, item) => sum + item.charCount, 0),
      voiceId: voiceOverride || voiceId,
      model
    };
  }

  /** 设置页的“检测连接”：用一次极小的文本对话验证 Key、区域与网络。 */
  async function testConnection({ model = ocrModel, signal } = {}) {
    requireKey();
    const startedAt = Date.now();
    const payload = await requestJson(
      '/v1/chat/completions',
      {
        model,
        messages: [{ role: 'user', content: CONNECTION_TEST_PROMPT }],
        max_tokens: 24,
        temperature: 0,
        stream: false,
        thinking: THINKING_DISABLED
      },
      { signal, timeout: chatTimeout, allowRetry: false }
    );
    if (payload.base_resp && Number(payload.base_resp.status_code) !== 0) {
      throw errorFromBaseResp(payload.base_resp);
    }
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
    const reply = cleanOcrText(extractContent(choice?.message?.content));
    if (!reply) throw new AppError(ErrorCodes.API, '接口有响应，但没有返回可读内容，请稍后重试。');
    return { reply, latencyMs: Date.now() - startedAt, model };
  }

  return {
    baseUrl: base,
    transcribe,
    synthesize,
    synthesizeText,
    testConnection
  };
}
