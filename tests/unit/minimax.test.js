import { describe, it, expect, vi } from 'vitest';
import {
  createMiniMaxClient,
  hexToBytes,
  extractProviderMessage,
  extractContent,
  errorFromHttp,
  errorFromBaseResp,
  normalizeBaseUrl,
  OCR_MODELS,
  VOICES,
  DEFAULT_VOICE_ID,
  DEFAULT_BASE_URL
} from '../../src/lib/minimax.js';
import { AppError, ErrorCodes } from '../../src/lib/errors.js';

const IMAGE = 'data:image/jpeg;base64,AAAA';

function mockFetch(handlers) {
  const list = Array.isArray(handlers) ? handlers : [handlers];
  const calls = [];
  const fn = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    const entry = { url, init, body, call: calls.length + 1 };
    calls.push(entry);
    const handler = list[Math.min(entry.call - 1, list.length - 1)];
    return handler(entry);
  };
  fn.calls = calls;
  return fn;
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
}

function chatOk(content, extra = {}) {
  return jsonResponse({
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }],
    usage: { prompt_tokens: 10, completion_tokens: 5 },
    base_resp: { status_code: 0, status_msg: '' },
    ...extra
  });
}

function makeAudioBytes(length = 160) {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) bytes[i] = i % 251;
  return bytes;
}

function ttsOk(bytes = makeAudioBytes(), extraInfo = { audio_length: 1234, usage_characters: 12 }) {
  return jsonResponse({
    data: { audio: Buffer.from(bytes).toString('hex') },
    base_resp: { status_code: 0, status_msg: 'success' },
    extra_info: extraInfo
  });
}

describe('常量与模型', () => {
  it('默认国内站，OCR 仅开放实测可用的 MiniMax-M3', () => {
    expect(DEFAULT_BASE_URL).toBe('https://api.minimaxi.com');
    expect(OCR_MODELS.map((m) => m.id)).toEqual(['MiniMax-M3']);
  });

  it('音色列表默认是端庄讲解员女声，并保留经实测的备选音色', () => {
    expect(DEFAULT_VOICE_ID).toBe('Chinese (Mandarin)_News_Anchor');
    expect(VOICES[0].id).toBe(DEFAULT_VOICE_ID);
    expect(VOICES.map((v) => v.id)).toEqual(expect.arrayContaining([
      'Chinese (Mandarin)_News_Anchor',
      'female-chengshu',
      'Chinese (Mandarin)_Wise_Women',
      'female-tianmei'
    ]));
    expect(new Set(VOICES.map((v) => v.id)).size).toBe(VOICES.length);
  });

  it('normalizeBaseUrl 去除尾部斜杠并拒绝非法地址', () => {
    expect(normalizeBaseUrl('https://api.minimaxi.com/')).toBe('https://api.minimaxi.com');
    expect(normalizeBaseUrl('')).toBe(DEFAULT_BASE_URL);
    expect(() => normalizeBaseUrl('not a url')).toThrowError(AppError);
    expect(() => normalizeBaseUrl('ftp://x.com')).toThrowError(AppError);
    expect(() => normalizeBaseUrl('https://x.com/?a=1')).toThrowError(AppError);
  });
});

describe('hexToBytes 与内容解析', () => {
  it('十六进制转字节', () => {
    expect(Array.from(hexToBytes('494433'))).toEqual([0x49, 0x44, 0x33]);
    expect(() => hexToBytes('')).toThrowError(AppError);
    expect(() => hexToBytes('abc')).toThrowError(AppError);
    expect(() => hexToBytes('zz')).toThrowError(AppError);
    expect(() => hexToBytes(null)).toThrowError(AppError);
  });

  it('extractContent 支持字符串、内容块数组与对象', () => {
    expect(extractContent('abc')).toBe('abc');
    expect(extractContent([{ type: 'text', text: '甲' }, { type: 'text', text: { value: '乙' } }, { content: '丙' }])).toBe('甲乙丙');
    expect(extractContent({ text: '丁' })).toBe('丁');
    expect(extractContent(null)).toBe('');
    expect(extractContent([null, 3, {}])).toBe('');
  });

  it('extractProviderMessage 兼容 OpenAI 与 MiniMax 错误结构', () => {
    expect(extractProviderMessage({ error: { message: 'bad key' } })).toBe('bad key');
    expect(extractProviderMessage({ error: 'oops' })).toBe('oops');
    expect(extractProviderMessage({ base_resp: { status_msg: '余额不足' } })).toBe('余额不足');
    expect(extractProviderMessage({ message: 'hi' })).toBe('hi');
    expect(extractProviderMessage(null)).toBe('');
  });
});

describe('错误映射', () => {
  it('HTTP 状态映射', () => {
    expect(errorFromHttp(401, { error: { message: 'invalid api key' } }).code).toBe(ErrorCodes.AUTH);
    expect(errorFromHttp(403, {}).code).toBe(ErrorCodes.AUTH);
    expect(errorFromHttp(429, {}).code).toBe(ErrorCodes.RATE_LIMIT);
    expect(errorFromHttp(503, {}).code).toBe(ErrorCodes.SERVER);
    expect(errorFromHttp(503, {}).retryable).toBe(true);
    expect(errorFromHttp(400, { error: { message: 'invalid params' } }).code).toBe(ErrorCodes.API);
    expect(errorFromHttp(402, { error: { message: 'insufficient balance' } }).code).toBe(ErrorCodes.QUOTA);
    const custom = errorFromHttp(400, { error: { message: 'x'.repeat(300) } });
    expect(custom.message.length).toBeLessThan(220);
  });

  it('MiniMax base_resp 业务码映射', () => {
    expect(errorFromBaseResp({ status_code: 2049, status_msg: 'invalid api key' }).code).toBe(ErrorCodes.AUTH);
    expect(errorFromBaseResp({ status_code: 1004, status_msg: 'authentication failed' }).code).toBe(ErrorCodes.AUTH);
    expect(errorFromBaseResp({ status_code: 1002, status_msg: 'rate limit' }).code).toBe(ErrorCodes.RATE_LIMIT);
    expect(errorFromBaseResp({ status_code: 1008, status_msg: 'insufficient balance' }).code).toBe(ErrorCodes.QUOTA);
    expect(errorFromBaseResp({ status_code: 9999, status_msg: 'something odd' }).code).toBe(ErrorCodes.API);
    expect(errorFromBaseResp({ status_code: 9999, status_msg: 'something odd' }).message).toContain('something odd');
  });
});

describe('transcribe（OCR）', () => {
  it('发送正确的请求：M3、关闭思考、高细节图片、低温度', async () => {
    const fetchImpl = mockFetch(() => chatOk('<think>some thinking</think>\n\n第一章 认识身体\n\n人体就像一座城市。'));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    const result = await client.transcribe({ imageDataUrl: IMAGE });
    expect(result.text).toBe('第一章 认识身体\n\n人体就像一座城市。');
    expect(result.model).toBe('MiniMax-M3');
    expect(fetchImpl.calls).toHaveLength(1);
    const call = fetchImpl.calls[0];
    expect(call.url).toBe('https://api.minimaxi.com/v1/chat/completions');
    expect(call.init.method).toBe('POST');
    expect(call.init.headers.Authorization).toBe('Bearer sk-test');
    expect(call.init.headers['Content-Type']).toBe('application/json');
    expect(call.body.model).toBe('MiniMax-M3');
    expect(call.body.stream).toBe(false);
    expect(call.body.thinking).toEqual({ type: 'disabled' });
    expect(call.body.temperature).toBe(0.1);
    expect(call.body.max_tokens).toBe(8192);
    const userContent = call.body.messages[1].content;
    expect(userContent[0]).toEqual({ type: 'image_url', image_url: { url: IMAGE, detail: 'high' } });
    expect(userContent[1].type).toBe('text');
    expect(call.body.messages[0].role).toBe('system');
    expect(call.body.messages[0].content).toContain('OCR');
  });

  it('支持内容块数组返回', async () => {
    const fetchImpl = mockFetch(() => chatOk([{ type: 'text', text: '第一段' }, { type: 'text', text: { value: '第二段' } }]));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    const result = await client.transcribe({ imageDataUrl: IMAGE });
    expect(result.text).toBe('第一段第二段');
  });

  it('模型返回“无文字”时抛出 NO_TEXT', async () => {
    const fetchImpl = mockFetch(() => chatOk('〔无文字〕'));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.NO_TEXT });
  });

  it('缺少 API Key 时给出 CONFIG_MISSING，且不发起网络请求', async () => {
    const fetchImpl = mockFetch(() => chatOk('x'));
    const client = createMiniMaxClient({ apiKey: '', fetchImpl });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.CONFIG_MISSING });
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it('非法图片数据在本地就被拒绝', async () => {
    const fetchImpl = mockFetch(() => chatOk('x'));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    await expect(client.transcribe({ imageDataUrl: 'https://example.com/a.jpg' })).rejects.toMatchObject({ code: ErrorCodes.INVALID_IMAGE });
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it('HTTP 401 映射为 AUTH，不重试', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ type: 'error', error: { type: 'authorized_error', message: 'invalid api key (2049)' } }, 401));
    const client = createMiniMaxClient({ apiKey: 'sk-bad', fetchImpl, retryDelayMs: 0, sleep: async () => {} });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.AUTH });
    expect(fetchImpl.calls).toHaveLength(1);
  });

  it('5xx 自动重试一次并成功', async () => {
    const fetchImpl = mockFetch([
      () => jsonResponse({ error: { message: 'upstream down' } }, 503),
      () => chatOk('重试后的正文。')
    ]);
    const sleep = vi.fn(async () => {});
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 1, sleep });
    const result = await client.transcribe({ imageDataUrl: IMAGE });
    expect(result.text).toBe('重试后的正文。');
    expect(fetchImpl.calls).toHaveLength(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('连续 5xx 最终抛出 SERVER', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ error: { message: 'down' } }, 502));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 1, sleep: async () => {} });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.SERVER });
    expect(fetchImpl.calls).toHaveLength(2);
  });

  it('网络异常映射为 NETWORK', async () => {
    const fetchImpl = mockFetch(() => {
      throw new TypeError('fetch failed');
    });
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 0 });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.NETWORK, retryable: true });
  });

  it('请求超时映射为 TIMEOUT', async () => {
    const fetchImpl = mockFetch(({ init }) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    }));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 0, timeoutMs: { ocr: 15 } });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.TIMEOUT });
  });

  it('外部取消映射为 ABORTED', async () => {
    const controller = new AbortController();
    const fetchImpl = mockFetch(({ init }) => new Promise((resolve, reject) => {
      init.signal.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
      setTimeout(() => controller.abort(), 5);
    }));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 1, sleep: async () => {} });
    await expect(client.transcribe({ imageDataUrl: IMAGE, signal: controller.signal })).rejects.toMatchObject({ code: ErrorCodes.ABORTED });
    expect(fetchImpl.calls).toHaveLength(1);
  });

  it('返回非法 JSON 时给出 API 错误', async () => {
    const fetchImpl = mockFetch(() => new Response('<html>oops</html>', { status: 200 }));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 0 });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.API });
  });

  it('base_resp 非 0 时映射业务错误', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ base_resp: { status_code: 2049, status_msg: 'invalid api key' } }));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 0 });
    await expect(client.transcribe({ imageDataUrl: IMAGE })).rejects.toMatchObject({ code: ErrorCodes.AUTH });
  });
});

describe('synthesize（TTS）', () => {
  it('发送正确的合成参数并解析 hex 音频', async () => {
    const bytes = makeAudioBytes(200);
    const fetchImpl = mockFetch(() => ttsOk(bytes, { audio_length: 4321, usage_characters: 20 }));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, voiceId: 'female-yujie' });
    const result = await client.synthesize({ text: '你好，世界。' });
    expect(result.audio).toEqual(bytes);
    expect(result.mimeType).toBe('audio/mpeg');
    expect(result.durationMs).toBe(4321);
    expect(result.voiceId).toBe('female-yujie');
    const call = fetchImpl.calls[0];
    expect(call.url).toBe('https://api.minimaxi.com/v1/t2a_v2');
    expect(call.body).toMatchObject({
      model: 'speech-2.8-hd',
      text: '你好，世界。',
      stream: false,
      output_format: 'hex',
      language_boost: 'Chinese',
      voice_setting: { voice_id: 'female-yujie', speed: 1.0, vol: 1.0, pitch: 0 },
      audio_setting: { sample_rate: 44100, bitrate: 128000, format: 'mp3', channel: 1 }
    });
  });

  it('支持临时覆盖音色与模型', async () => {
    const fetchImpl = mockFetch(() => ttsOk());
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    const result = await client.synthesize({ text: '测试', voiceId: 'male-qn-jingying', model: 'speech-2.8-hd' });
    expect(fetchImpl.calls[0].body.voice_setting.voice_id).toBe('male-qn-jingying');
    expect(fetchImpl.calls[0].body.model).toBe('speech-2.8-hd');
    expect(result.model).toBe('speech-2.8-hd');
  });

  it('空文本不发起请求', async () => {
    const fetchImpl = mockFetch(() => ttsOk());
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    await expect(client.synthesize({ text: '   ' })).rejects.toMatchObject({ code: ErrorCodes.NO_TEXT });
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it('HTTP 200 但 base_resp=2049 映射为 AUTH', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ base_resp: { status_code: 2049, status_msg: 'invalid api key' } }));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 0 });
    await expect(client.synthesize({ text: '测试' })).rejects.toMatchObject({ code: ErrorCodes.AUTH });
  });

  it('base_resp=1002 映射为限流，重试耗尽后抛出', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ base_resp: { status_code: 1002, status_msg: 'rate limit' } }));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, retries: 0 });
    await expect(client.synthesize({ text: '测试' })).rejects.toMatchObject({ code: ErrorCodes.RATE_LIMIT });
  });

  it('无效 hex 或过短音频会报错', async () => {
    const badHex = mockFetch(() => jsonResponse({ data: { audio: 'xyz' }, base_resp: { status_code: 0 } }));
    const client1 = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl: badHex, retries: 0 });
    await expect(client1.synthesize({ text: '测试' })).rejects.toMatchObject({ code: ErrorCodes.API });

    const tooShort = mockFetch(() => ttsOk(makeAudioBytes(20)));
    const client2 = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl: tooShort, retries: 0 });
    await expect(client2.synthesize({ text: '测试' })).rejects.toMatchObject({ code: ErrorCodes.API });

    const missing = mockFetch(() => jsonResponse({ data: {}, base_resp: { status_code: 0 } }));
    const client3 = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl: missing, retries: 0 });
    await expect(client3.synthesize({ text: '测试' })).rejects.toMatchObject({ code: ErrorCodes.API });
  });
});

describe('synthesizeText 自动分片', () => {
  it('长文本按上限切成多段并依次合成，汇报进度', async () => {
    let n = 0;
    const fetchImpl = mockFetch(() => {
      n += 1;
      return ttsOk(makeAudioBytes(140), { audio_length: 1000 * n, usage_characters: 50 });
    });
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, chunkMaxChars: 120 });
    const text = '这是第一段内容，用来测试自动分片与朗读。'.repeat(16);
    const progress = [];
    const result = await client.synthesizeText({ text, onProgress: (done, total) => progress.push([done, total]) });
    expect(fetchImpl.calls.length).toBeGreaterThan(1);
    expect(result.segments).toHaveLength(fetchImpl.calls.length);
    expect(result.totalDurationMs).toBe(1000 * (1 + fetchImpl.calls.length) * fetchImpl.calls.length / 2);
    expect(result.totalChars).toBeGreaterThan(200);
    for (const call of fetchImpl.calls) {
      expect(Array.from(call.body.text).length).toBeLessThanOrEqual(120);
      expect(call.url).toBe('https://api.minimaxi.com/v1/t2a_v2');
    }
    expect(progress[progress.length - 1]).toEqual([fetchImpl.calls.length, fetchImpl.calls.length]);
    // 把每段原文拼起来，应与输入的非空白内容一致
    expect(fetchImpl.calls.map((c) => c.body.text).join('').replace(/\s+/g, '')).toBe(text.replace(/\s+/g, ''));
  });

  it('中间某段失败时整体抛错（不返回残缺音频）', async () => {
    let count = 0;
    const fetchImpl = mockFetch(() => {
      count += 1;
      return count === 2
        ? jsonResponse({ base_resp: { status_code: 2049, status_msg: 'invalid api key' } })
        : ttsOk();
    });
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, chunkMaxChars: 60, retries: 0 });
    const text = '第一段。'.repeat(20);
    await expect(client.synthesizeText({ text })).rejects.toMatchObject({ code: ErrorCodes.AUTH });
    expect(fetchImpl.calls).toHaveLength(2);
  });

  it('没有可朗读文字时抛出 NO_TEXT', async () => {
    const fetchImpl = mockFetch(() => ttsOk());
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    await expect(client.synthesizeText({ text: '   ' })).rejects.toMatchObject({ code: ErrorCodes.NO_TEXT });
    expect(fetchImpl.calls).toHaveLength(0);
  });

  it('分段之间响应取消信号', async () => {
    const controller = new AbortController();
    const fetchImpl = mockFetch(() => ttsOk());
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl, chunkMaxChars: 50, retries: 0 });
    const text = '第一段内容。'.repeat(20);
    const promise = client.synthesizeText({
      text,
      signal: controller.signal,
      onProgress: (done) => {
        if (done === 1) controller.abort();
      }
    });
    await expect(promise).rejects.toMatchObject({ code: ErrorCodes.ABORTED });
    expect(fetchImpl.calls).toHaveLength(1);
  });
});

describe('testConnection', () => {
  it('用极小对话验证 Key 并返回耗时', async () => {
    const fetchImpl = mockFetch(() => chatOk('连接正常'));
    const client = createMiniMaxClient({ apiKey: 'sk-test', fetchImpl });
    const result = await client.testConnection();
    expect(result.reply).toBe('连接正常');
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
    expect(result.model).toBe('MiniMax-M3');
    const body = fetchImpl.calls[0].body;
    expect(body.max_tokens).toBe(24);
    expect(body.temperature).toBe(0);
    expect(body.thinking).toEqual({ type: 'disabled' });
  });

  it('错误 Key 直接报 AUTH', async () => {
    const fetchImpl = mockFetch(() => jsonResponse({ type: 'error', error: { type: 'authorized_error', message: 'invalid api key (2049)' } }, 401));
    const client = createMiniMaxClient({ apiKey: 'sk-bad', fetchImpl });
    await expect(client.testConnection()).rejects.toMatchObject({ code: ErrorCodes.AUTH });
  });
});
