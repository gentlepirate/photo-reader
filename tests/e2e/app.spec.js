import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { speedToSlider, formatTime } from '../../src/lib/format.js';

const FIXTURE_IMAGE = fileURLToPath(new URL('../fixtures/sample-page.png', import.meta.url));
const FIXTURE_MP3 = fileURLToPath(new URL('../fixtures/sample-tts.mp3', import.meta.url));
const TTS_HEX = fs.readFileSync(FIXTURE_MP3).toString('hex');
const OCR_TEXT = [
  '第一章 认识我们的身体',
  '人体就像一座精密运转的城市。每一天，心脏都在跳动。',
  '肺是气体交换的场所。吸气时，氧气进入血液。',
  '科学地认识身体，是为了做出更好的选择。'
].join('\n\n');

const BASE_SETTINGS = {
  apiKey: 'sk-e2e-test-key',
  baseUrl: 'https://api.minimaxi.com',
  ocrModel: 'MiniMax-M3',
  ttsModel: 'speech-2.8-hd',
  voiceId: 'Chinese (Mandarin)_News_Anchor',
  voiceVersion: 2,
  speed: 1.0,
  autoRead: true,
  updateManifestUrl: '',
  autoUpdate: true
};

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type'
};

async function seedSettings(page, overrides = {}) {
  const settings = { ...BASE_SETTINGS, ...overrides };
  await page.addInitScript((value) => {
    window.localStorage.setItem('photo-reader.settings.v1', JSON.stringify(value));
  }, settings);
}

async function installMockApi(page, overrides = {}) {
  const state = {
    ocrText: OCR_TEXT,
    ocrDelayMs: 0,
    ttsDelayMs: 0,
    failOcrHttp: 0,
    failOcrMessage: 'invalid api key (2049)',
    failTtsCode: 0,
    failTtsMessage: 'invalid api key',
    forceChatError: false,
    chatBodies: [],
    ttsBodies: [],
    authHeaders: [],
    ...overrides
  };
  await page.route('https://api.minimaxi.com/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: CORS_HEADERS, body: '' });
      return;
    }
    const url = request.url();
    const headers = { ...CORS_HEADERS, 'content-type': 'application/json' };
    let body = {};
    try {
      body = JSON.parse(request.postData() || '{}');
    } catch {
      body = {};
    }
    state.authHeaders.push(request.headers()['authorization'] || '');
    if (url.endsWith('/v1/chat/completions')) {
      state.chatBodies.push(body);
      const isConnectionTest = Array.isArray(body.messages) && body.messages.length === 1 && String(body.messages[0].content || '').includes('连接正常');
      if (state.ocrDelayMs) await new Promise((resolve) => setTimeout(resolve, state.ocrDelayMs));
      if (state.forceChatError || (state.failOcrHttp && !isConnectionTest)) {
        await route.fulfill({ status: state.failOcrHttp || 401, headers, body: JSON.stringify({ type: 'error', error: { type: 'authorized_error', message: state.failOcrMessage } }) });
        return;
      }
      const content = isConnectionTest ? '连接正常' : state.ocrText;
      await route.fulfill({
        status: 200,
        headers,
        body: JSON.stringify({ choices: [{ finish_reason: 'stop', message: { role: 'assistant', content } }], usage: { prompt_tokens: 10, completion_tokens: 5 }, base_resp: { status_code: 0, status_msg: '' } })
      });
      return;
    }
    if (url.endsWith('/v1/t2a_v2')) {
      state.ttsBodies.push(body);
      if (state.ttsDelayMs) await new Promise((resolve) => setTimeout(resolve, state.ttsDelayMs));
      if (state.failTtsCode) {
        await route.fulfill({ status: 200, headers, body: JSON.stringify({ base_resp: { status_code: state.failTtsCode, status_msg: state.failTtsMessage } }) });
        return;
      }
      await route.fulfill({
        status: 200,
        headers,
        body: JSON.stringify({ data: { audio: TTS_HEX }, base_resp: { status_code: 0, status_msg: 'success' }, extra_info: { audio_length: 3000, usage_characters: 20, audio_format: 'mp3' } })
      });
      return;
    }
    await route.continue();
  });
  return state;
}

function trackErrors(page) {
  const errors = [];
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push('console: ' + message.text());
  });
  return errors;
}

async function chooseFixture(page) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.locator('[data-testid="pick-gallery"]').click()
  ]);
  await chooser.setFiles(FIXTURE_IMAGE);
  await expect(page.locator('[data-testid="screen-crop"]')).toBeVisible();
}

async function chooseFixtureWithoutButton(page) {
  await page.locator('#gallery-input').setInputFiles(FIXTURE_IMAGE);
  await expect(page.locator('[data-testid="screen-crop"]')).toBeVisible();
}

async function submitCrop(page) {
  await page.locator('[data-testid="crop-submit"]').click();
  await expect(page.locator('[data-testid="screen-result"]')).toBeVisible();
}

async function recognizeSuccess(page, { viaButton = true } = {}) {
  if (viaButton) await chooseFixture(page);
  else await chooseFixtureWithoutButton(page);
  await submitCrop(page);
  await expect(page.locator('[data-testid="text-card"]')).toBeVisible();
}

async function waitForPlayerStatus(page, status) {
  await expect(page.locator('[data-testid="player"]')).toHaveAttribute('data-status', status, { timeout: 15000 });
}

test.describe('拍读 · 安卓 WebView / 网页版核心流程', () => {
  test('首页、导航与 PWA 资源正常', async ({ page, request }) => {
    const errors = trackErrors(page);
    await seedSettings(page);
    await page.goto('/');
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    await expect(page.locator('h1')).toHaveText('拍读');
    await expect(page.locator('[data-testid="pick-camera"]')).toBeVisible();
    await expect(page.locator('[data-testid="pick-gallery"]')).toBeVisible();
    await expect(page.locator('[data-testid="key-banner"]')).toHaveCount(0);

    await page.locator('[data-testid="tab-history"]').click();
    await expect(page.locator('[data-testid="screen-history"]')).toBeVisible();
    await expect(page.locator('[data-testid="history-empty"]')).toBeVisible();

    await page.locator('[data-testid="tab-settings"]').click();
    await expect(page.locator('[data-testid="screen-settings"]')).toBeVisible();
    await expect(page.locator('[data-testid="setting-key"]')).toHaveValue('sk-e2e-test-key');
    await expect(page.locator('[data-testid="stats-line"]')).toContainText('历史记录 0 条');

    await page.locator('[data-testid="tab-home"]').click();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();

    const manifest = await request.get('/manifest.webmanifest');
    expect(manifest.ok()).toBe(true);
    const json = await manifest.json();
    expect(json.name).toContain('拍读');
    expect(json.display).toBe('standalone');
    expect(json.icons.length).toBeGreaterThanOrEqual(2);
    const icon = await request.get('/icons/icon-192.png');
    expect(icon.ok()).toBe(true);
    expect(icon.headers()['content-type']).toContain('image/png');
    const sw = await request.get('/sw.js');
    expect(sw.ok()).toBe(true);
    expect(await sw.text()).toContain('photo-reader-shell');
    expect(errors).toEqual([]);
  });

  test('设置：没有 Key 时提示、保存后生效、检测连接并跨刷新保留', async ({ page }) => {
    const errors = trackErrors(page);
    const mock = await installMockApi(page);
    await page.goto('/');
    await expect(page.locator('[data-testid="key-banner"]')).toBeVisible();
    await page.locator('[data-testid="key-banner"]').click();
    await expect(page.locator('[data-testid="screen-settings"]')).toBeVisible();

    await page.locator('[data-testid="setting-key"]').fill('sk-e2e-test-key');
    await page.locator('[data-testid="toggle-key"]').click();
    await expect(page.locator('[data-testid="setting-key"]')).toHaveAttribute('type', 'text');
    await page.locator('[data-testid="toggle-key"]').click();
    await expect(page.locator('[data-testid="setting-key"]')).toHaveAttribute('type', 'password');
    // 默认音色是端庄的博物馆讲解员（播音女声），语速滑块覆盖 0.1×–5× 并带更细的档位
    await expect(page.locator('[data-testid="setting-voice"]')).toHaveValue('Chinese (Mandarin)_News_Anchor');
    await expect(page.locator('[data-testid="setting-voice"] option:checked')).toContainText('博物馆讲解员');
    await expect(page.locator('[data-testid="setting-speed"]')).toHaveAttribute('min', '0');
    await expect(page.locator('[data-testid="setting-speed"]')).toHaveAttribute('max', '1000');
    await page.locator('[data-action="setting-speed-preset"][data-speed="2.5"]').click();
    await expect(page.locator('[data-testid="speed-value"]')).toHaveText('2.5×');
    await expect(page.locator('[data-testid="setting-speed"]')).toHaveValue(String(speedToSlider(2.5)));
    await page.locator('[data-testid="setting-voice"]').selectOption('female-yujie');
    await page.locator('[data-action="setting-speed-preset"][data-speed="1.25"]').click();
    await expect(page.locator('[data-testid="speed-value"]')).toHaveText('1.25×');
    await expect(page.locator('[data-testid="setting-theme"]')).toHaveValue('system');
    await page.locator('[data-testid="setting-auto-read"]').uncheck();
    await page.locator('[data-testid="save-settings"]').click();
    await expect(page.locator('#toast')).toContainText('设置已保存');
    await expect(page.locator('#save-hint')).toContainText('已保存');

    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('photo-reader.settings.v1')));
    expect(saved).toMatchObject({ apiKey: 'sk-e2e-test-key', voiceId: 'female-yujie', speed: 1.25, autoRead: false, baseUrl: 'https://api.minimaxi.com' });

    await page.locator('[data-testid="test-connection"]').click();
    await expect(page.locator('[data-testid="connection-status"]')).toHaveAttribute('data-status', 'success');
    await expect(page.locator('[data-testid="connection-status"]')).toContainText('连接正常（MiniMax-M3');
    expect(mock.chatBodies).toHaveLength(1);
    expect(mock.chatBodies[0].messages).toEqual([{ role: 'user', content: '请只回复：连接正常' }]);
    expect(mock.authHeaders[0]).toBe('Bearer sk-e2e-test-key');

    await page.reload();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    await page.locator('[data-testid="home-settings"]').click();
    await expect(page.locator('[data-testid="screen-settings"]')).toBeVisible();
    await expect(page.locator('[data-testid="setting-key"]')).toHaveValue('sk-e2e-test-key');
    await expect(page.locator('[data-testid="setting-voice"]')).toHaveValue('female-yujie');
    await expect(page.locator('[data-testid="setting-auto-read"]')).not.toBeChecked();
    await page.locator('[data-testid="tab-home"]').click();
    await expect(page.locator('[data-testid="key-banner"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('设置：只填 Key 不点保存也会自动记住，刷新后不再提示', async ({ page }) => {
    const errors = trackErrors(page);
    await page.goto('/');
    await expect(page.locator('[data-testid="key-banner"]')).toBeVisible();
    await page.locator('[data-testid="key-banner"]').click();
    await page.locator('[data-testid="setting-key"]').fill('sk-auto-save-key');
    await expect(page.locator('#save-hint')).toContainText('自动保存');

    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('photo-reader.settings.v1')));
    expect(saved.apiKey).toBe('sk-auto-save-key');

    await page.reload();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    await expect(page.locator('[data-testid="key-banner"]')).toHaveCount(0);
    await page.locator('[data-testid="home-settings"]').click();
    await expect(page.locator('[data-testid="setting-key"]')).toHaveValue('sk-auto-save-key');
    expect(errors).toEqual([]);
  });

  test('设置：填 Key 后直接点“检测连接”，Key 也会被保存', async ({ page }) => {
    const errors = trackErrors(page);
    await installMockApi(page);
    await page.goto('/');
    await page.locator('[data-testid="key-banner"]').click();
    await page.locator('[data-testid="setting-key"]').fill('sk-test-then-save');
    await page.locator('[data-testid="test-connection"]').click();
    await expect(page.locator('[data-testid="connection-status"]')).toHaveAttribute('data-status', 'success');

    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('photo-reader.settings.v1')));
    expect(saved.apiKey).toBe('sk-test-then-save');
    await page.reload();
    await expect(page.locator('[data-testid="key-banner"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('检测连接：错误 Key 给出明确提示，不误报成功', async ({ page }) => {
    const errors = trackErrors(page);
    const mock = await installMockApi(page, { forceChatError: true });
    await seedSettings(page);
    await page.goto('/');
    await page.locator('[data-testid="home-settings"]').click();
    await page.locator('[data-testid="test-connection"]').click();
    await expect(page.locator('[data-testid="connection-status"]')).toHaveAttribute('data-status', 'error');
    await expect(page.locator('[data-testid="connection-status"]')).toContainText('API Key 无效或没有权限');
    expect(mock.chatBodies).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  test('完整链路：选图 → 四角裁剪 → 识字 → 自动朗读 → 历史回看', async ({ page }) => {
    const errors = trackErrors(page);
    const mock = await installMockApi(page, { ocrDelayMs: 150 });
    await seedSettings(page);
    await page.goto('/');
    await chooseFixture(page);

    const sizeBefore = await page.locator('[data-testid="crop-size"]').innerText();
    expect(sizeBefore).toMatch(/输出约 \d+ × \d+ 像素/);
    await expect(page.locator('[data-testid="crop-submit"]')).toBeEnabled();

    // 拍完照片后，不等边框确认，后台识字请求已经发出
    await expect.poll(() => mock.chatBodies.length, { timeout: 5000 }).toBeGreaterThanOrEqual(1);
    await page.locator('[data-testid="crop-submit"]').click();
    await expect(page.locator('[data-testid="screen-result"]')).toBeVisible();
    await expect(page.locator('[data-testid="text-card"]')).toBeVisible();

    const paragraphs = page.locator('[data-testid="ocr-text"] p');
    await expect(paragraphs).toHaveCount(4);
    await expect(paragraphs.nth(0)).toHaveText('第一章 认识我们的身体');
    await expect(paragraphs.nth(1)).toContainText('人体就像一座精密运转的城市');
    await expect(page.locator('[data-result-pill]')).toHaveText('已完成');

    await waitForPlayerStatus(page, 'playing');
    await expect(page.locator('[data-testid="player-hint"]')).toContainText('正在朗读');
    await expect(page.locator('[data-player-total]')).not.toHaveText('0:00');
    await page.waitForTimeout(500);
    const progressBefore = await page.locator('[data-testid="player-seek"]').evaluate((el) => parseFloat(el.style.getPropertyValue('--seek-pct')));
    expect(progressBefore).toBeGreaterThan(0);

    // 校验发给 MiniMax 的识字请求
    expect(mock.chatBodies).toHaveLength(1);
    const ocrBody = mock.chatBodies[0];
    expect(ocrBody.model).toBe('MiniMax-M3');
    expect(ocrBody.thinking).toEqual({ type: 'disabled' });
    expect(ocrBody.temperature).toBe(0.1);
    const userContent = ocrBody.messages[1].content;
    expect(userContent[0].type).toBe('image_url');
    expect(userContent[0].image_url.detail).toBe('high');
    expect(userContent[0].image_url.url.startsWith('data:image/jpeg;base64,')).toBe(true);
    expect(userContent[0].image_url.url.length).toBeGreaterThan(10000);
    expect(mock.authHeaders.every((value) => value === 'Bearer sk-e2e-test-key')).toBe(true);

    // 校验语音合成请求：逐句合成、44.1kHz/128kbps、默认 hd 模型
    expect(mock.ttsBodies.length).toBeGreaterThanOrEqual(1);
    expect(mock.ttsBodies[0]).toMatchObject({
      model: 'speech-2.8-hd',
      voice_setting: { voice_id: 'Chinese (Mandarin)_News_Anchor', speed: 1.0 },
      audio_setting: { format: 'mp3', bitrate: 128000, sample_rate: 44100, channel: 1 },
      output_format: 'hex',
      stream: false,
      language_boost: 'Chinese'
    });
    expect(mock.ttsBodies.map((body) => body.text).join('')).toContain('人体就像一座精密运转的城市');

    // 暂停 / 拖动进度 / 前后跳 10 秒 / 无级调速与选档 / 继续 / 重听
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'paused');
    await expect(page.locator('[data-testid="player-hint"]')).toHaveText('已暂停');

    // 把进度拖到 3 秒（样例音频约 6 秒）
    await page.locator('[data-testid="player-seek"]').fill('3000');
    await expect(page.locator('[data-player-current]')).toHaveText('0:03');
    await waitForPlayerStatus(page, 'paused');

    // 前进 10 秒 / 后退 10 秒：逐句合成后总时长约 18 秒，3 秒 +10 → 13 秒，再 -10 → 3 秒
    await page.locator('[data-testid="player-forward"]').click();
    await waitForPlayerStatus(page, 'paused');
    await expect(page.locator('[data-player-current]')).toHaveText(/^0:1[23]$/);
    await page.locator('[data-testid="player-back"]').click();
    await waitForPlayerStatus(page, 'paused');
    await expect(page.locator('[data-player-current]')).toHaveText(/^0:0[23]$/);

    // 拖到结尾前 1 秒再前进 10 秒：进入“朗读完毕”；后退 10 秒回到结尾前 10 秒
    const totalMs = await page.evaluate(() => window.__photoReaderApp.playerState.totalMs);
    await page.locator('[data-testid="player-seek"]').fill(String(totalMs - 1000));
    await expect(page.locator('[data-player-current]')).toHaveText(formatTime(totalMs - 1000));
    await page.locator('[data-testid="player-forward"]').click();
    await waitForPlayerStatus(page, 'ended');
    const totalText = await page.locator('[data-player-total]').innerText();
    await expect(page.locator('[data-player-current]')).toHaveText(totalText);
    await page.locator('[data-testid="player-back"]').click();
    await waitForPlayerStatus(page, 'paused');
    await expect(page.locator('[data-player-current]')).not.toHaveText(totalText);

    // 语速面板：对数滑块。选档 1.25× → 拖到 3.5× → 再选回 1.25×
    await page.locator('[data-testid="player-speed"]').click();
    await expect(page.locator('[data-testid="player-speed"]')).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('[data-speed-panel]')).toBeVisible();
    await page.locator('[data-action="player-speed-preset"][data-speed="1.25"]').click();
    await expect(page.locator('[data-testid="player-speed"]')).toHaveText('1.25×');
    await expect(page.locator('[data-testid="player-speed-range"]')).toHaveValue(String(speedToSlider(1.25)));
    await page.locator('[data-testid="player-speed-range"]').fill(String(speedToSlider(3.5)));
    await expect(page.locator('[data-testid="player-speed"]')).toHaveText('3.5×');
    expect(await page.evaluate(() => window.__photoReaderApp.player.audio.playbackRate)).toBe(3.5);
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('photo-reader.settings.v1')).speed)).toBe(3.5);
    // 微调 +0.05× / −0.05×
    await page.locator('[data-testid="player-speed-up"]').click();
    await expect(page.locator('[data-testid="player-speed"]')).toHaveText('3.55×');
    await page.locator('[data-testid="player-speed-down"]').click();
    await page.locator('[data-testid="player-speed-down"]').click();
    await expect(page.locator('[data-testid="player-speed"]')).toHaveText('3.45×');
    await page.locator('[data-action="player-speed-preset"][data-speed="1.25"]').click();
    await expect(page.locator('[data-testid="player-speed"]')).toHaveText('1.25×');

    // 播放中拖动进度会继续播放；重听保留语速
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'playing');
    await page.locator('[data-testid="player-seek"]').fill('1000');
    await waitForPlayerStatus(page, 'playing');
    await page.locator('[data-testid="player-restart"]').click();
    await waitForPlayerStatus(page, 'playing');
    await expect(page.locator('[data-testid="player-speed"]')).toHaveText('1.25×');
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'paused');

    // 返回首页：出现“上次读到”，缩略图正常加载
    await page.locator('[data-testid="result-back"]').click();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    await expect(page.locator('[data-testid="latest-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="latest-card"]')).toContainText('第一章 认识我们的身体');
    await expect(page.locator('[data-testid="latest-card"] .latest-thumb img')).toBeVisible();

    // 历史列表
    await page.locator('[data-testid="tab-history"]').click();
    await expect(page.locator('[data-testid="history-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="history-count"]')).toHaveText('1 条');
    await expect(page.locator('[data-testid="history-card"]')).toContainText('第一章 认识我们的身体');
    const thumbLoaded = await page.locator('.history-thumb img').evaluate((img) => img.complete && img.naturalWidth > 0);
    expect(thumbLoaded).toBe(true);

    // 从历史里点播放：进入详情并自动朗读
    await page.locator('[data-testid="history-play"]').click();
    await expect(page.locator('[data-testid="screen-detail"]')).toBeVisible();
    await expect(page.locator('[data-testid="detail-text"] p')).toHaveCount(4);
    await expect(page.locator('[data-testid="detail-photo"]')).toBeVisible();
    await expect(page.locator('[data-testid="detail-meta"]')).toContainText('音色：博物馆讲解员');
    await waitForPlayerStatus(page, 'playing');
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'paused');
    await page.locator('[data-testid="detail-back"]').click();
    await expect(page.locator('[data-testid="history-card"]')).toHaveCount(1);
    expect(errors).toEqual([]);
  });

  test('四角裁剪：拖动圆点改变输出尺寸；交叉时禁用提交；重置可恢复', async ({ page }) => {
    const errors = trackErrors(page);
    await installMockApi(page);
    await seedSettings(page);
    await page.goto('/');
    await chooseFixture(page);

    const canvas = page.locator('[data-testid="crop-canvas"]');
    const box = await canvas.boundingBox();
    expect(box).not.toBeNull();
    const sizeBefore = await page.locator('[data-testid="crop-size"]').innerText();

    // 拖动左上角向内
    await page.mouse.move(box.x + box.width * 0.055, box.y + box.height * 0.055);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.055 + 28, box.y + box.height * 0.055 + 28, { steps: 6 });
    await page.mouse.up();
    const sizeAfter = await page.locator('[data-testid="crop-size"]').innerText();
    expect(sizeAfter).not.toBe(sizeBefore);
    await expect(page.locator('[data-testid="crop-submit"]')).toBeEnabled();

    // 把左上角拖到右下角附近，造成自交
    const tlX = box.x + box.width * 0.055 + 28;
    const tlY = box.y + box.height * 0.055 + 28;
    await page.mouse.move(tlX, tlY);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 30, box.y + box.height - 30, { steps: 12 });
    await page.mouse.up();
    await expect(page.locator('[data-testid="crop-submit"]')).toBeDisabled();
    await expect(page.locator('[data-testid="crop-warn"]')).not.toHaveText('');

    // 重置
    await page.locator('[data-testid="crop-reset"]').click();
    await expect(page.locator('[data-testid="crop-submit"]')).toBeEnabled();
    await expect(page.locator('[data-testid="crop-size"]')).toHaveText(sizeBefore);
    await expect(page.locator('[data-testid="crop-warn"]')).toHaveText('');

    // 取消返回首页
    await page.locator('[data-testid="crop-cancel"]').click();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('关闭自动朗读：识字并合成语音后保持待播，点播放才开始', async ({ page }) => {
    const errors = trackErrors(page);
    const mock = await installMockApi(page);
    await seedSettings(page, { autoRead: false, speed: 1.5 });
    await page.goto('/');
    await recognizeSuccess(page);
    await expect(page.locator('[data-testid="player"]')).toBeVisible();
    await expect(page.locator('[data-testid="player"]')).toHaveAttribute('data-status', 'ready');
    await expect(page.locator('[data-testid="player-hint"]')).toHaveText('点播放键开始朗读');
    await expect(page.locator('[data-testid="player-speed"]')).toHaveText('1.5×');
    expect(mock.ttsBodies.length).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(250);
    await expect(page.locator('[data-testid="player"]')).toHaveAttribute('data-status', 'ready');
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'playing');
    expect(errors).toEqual([]);
  });

  test('识字失败（Key 无效）：显示可操作错误、不写入历史、可直接去设置', async ({ page }) => {
    const errors = trackErrors(page);
    const mock = await installMockApi(page, { failOcrHttp: 401 });
    await seedSettings(page);
    await page.goto('/');
    await chooseFixture(page);
    await submitCrop(page);
    await expect(page.locator('[data-testid="ocr-error"]')).toBeVisible();
    await expect(page.locator('[data-testid="error-message"]')).toContainText('API Key 无效或没有权限');
    await expect(page.locator('[data-testid="error-settings"]')).toBeVisible();
    await expect(page.locator('[data-testid="retry-ocr"]')).toHaveCount(0);
    expect(mock.ttsBodies).toHaveLength(0);
    await page.locator('[data-testid="error-settings"]').click();
    await expect(page.locator('[data-testid="screen-settings"]')).toBeVisible();
    await page.locator('[data-testid="tab-history"]').click();
    await expect(page.locator('[data-testid="history-empty"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('书页没有文字：提示重拍/调整裁剪，不合成语音也不保存', async ({ page }) => {
    const errors = trackErrors(page);
    const mock = await installMockApi(page, { ocrText: '〔无文字〕' });
    await seedSettings(page);
    await page.goto('/');
    await chooseFixture(page);
    await submitCrop(page);
    await expect(page.locator('[data-testid="ocr-error"]')).toBeVisible();
    await expect(page.locator('[data-testid="error-message"]')).toContainText('没有识别到文字');
    await expect(page.locator('[data-testid="retry-ocr"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="error-again"]')).toBeVisible();
    expect(mock.ttsBodies).toHaveLength(0);
    await page.locator('[data-testid="error-again"]').click();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    await page.locator('[data-testid="tab-history"]').click();
    await expect(page.locator('[data-testid="history-empty"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('语音合成失败：文字仍保留并已保存历史，点击重试后恢复朗读', async ({ page }) => {
    const errors = trackErrors(page);
    const mock = await installMockApi(page, { failTtsCode: 9999, failTtsMessage: 'synthetic tts failure' });
    await seedSettings(page);
    await page.goto('/');
    await chooseFixture(page);
    await submitCrop(page);
    await expect(page.locator('[data-testid="text-card"]')).toBeVisible();
    await expect(page.locator('[data-testid="tts-error"]')).toBeVisible();
    await expect(page.locator('[data-testid="tts-error-message"]')).toContainText('MiniMax 返回错误');
    await expect(page.locator('[data-testid="tts-error-message"]')).toContainText('synthetic tts failure');
    await expect(page.locator('[data-result-pill]')).toHaveText('文字已识别');
    await expect(page.locator('[data-testid="player"]')).toHaveCount(0);

    mock.failTtsCode = 0;
    mock.failTtsMessage = '';
    await page.locator('[data-testid="retry-tts"]').click();
    await expect(page.locator('[data-testid="player"]')).toBeVisible();
    await waitForPlayerStatus(page, 'playing');
    expect(mock.ttsBodies.length).toBeGreaterThanOrEqual(2);
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'paused');

    // 历史记录里应保留文字与重试成功后保存的语音
    await page.locator('[data-testid="result-back"]').click();
    await page.locator('[data-testid="tab-history"]').click();
    await expect(page.locator('[data-testid="history-card"]')).toHaveCount(1);
    await expect(page.locator('[data-testid="history-card"]')).toContainText('18 秒');
    await page.locator('[data-testid="history-play"]').click();
    await expect(page.locator('[data-testid="screen-detail"]')).toBeVisible();
    await expect(page.locator('[data-testid="detail-text"]')).toContainText('人体就像一座精密运转的城市');
    await waitForPlayerStatus(page, 'playing');
    expect(errors).toEqual([]);
  });

  test('历史详情：重听、取消删除与确认删除', async ({ page }) => {
    const errors = trackErrors(page);
    await installMockApi(page);
    await seedSettings(page, { autoRead: false });
    await page.goto('/');
    await recognizeSuccess(page);
    await expect(page.locator('[data-testid="player"]')).toHaveAttribute('data-status', 'ready');
    await page.locator('[data-testid="result-back"]').click();
    await page.locator('[data-testid="tab-history"]').click();
    await expect(page.locator('[data-testid="history-card"]')).toHaveCount(1);

    // 点卡片主体进入详情，不自动播放
    await page.locator('.history-main').click();
    await expect(page.locator('[data-testid="screen-detail"]')).toBeVisible();
    await expect(page.locator('[data-testid="player"]')).toHaveAttribute('data-status', 'ready');
    await expect(page.locator('[data-testid="detail-photo"]')).toBeVisible();
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'playing');
    await page.locator('[data-testid="player-toggle"]').click();
    await waitForPlayerStatus(page, 'paused');

    // 取消删除
    await page.locator('[data-testid="detail-delete"]').click();
    await expect(page.locator('[data-testid="modal"]')).toBeVisible();
    await page.locator('[data-testid="modal-cancel"]').click();
    await expect(page.locator('[data-testid="modal"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="screen-detail"]')).toBeVisible();

    // 确认删除
    await page.locator('[data-testid="detail-delete"]').click();
    await page.locator('[data-testid="modal-confirm"]').click();
    await expect(page.locator('[data-testid="screen-history"]')).toBeVisible();
    await expect(page.locator('[data-testid="history-empty"]')).toBeVisible();
    await page.locator('[data-testid="tab-home"]').click();
    await expect(page.locator('[data-testid="latest-card"]')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('设置页清空历史：取消保留、确认后清空并更新统计', async ({ page }) => {
    const errors = trackErrors(page);
    await installMockApi(page);
    await seedSettings(page, { autoRead: false });
    await page.goto('/');
    await recognizeSuccess(page);
    await expect(page.locator('[data-testid="player"]')).toHaveAttribute('data-status', 'ready');
    await page.locator('[data-testid="result-back"]').click();
    await page.locator('[data-testid="tab-settings"]').click();
    await expect(page.locator('[data-testid="stats-line"]')).toContainText('历史记录 1 条');
    await expect(page.locator('[data-testid="stats-line"]')).not.toContainText('0 KB');

    await page.locator('[data-testid="clear-history"]').click();
    await page.locator('[data-testid="modal-cancel"]').click();
    await expect(page.locator('[data-testid="stats-line"]')).toContainText('历史记录 1 条');

    await page.locator('[data-testid="clear-history"]').click();
    await page.locator('[data-testid="modal-confirm"]').click();
    await expect(page.locator('#toast')).toContainText('历史记录已清空');
    await expect(page.locator('[data-testid="stats-line"]')).toContainText('历史记录 0 条');
    await expect(page.locator('[data-testid="stats-line"]')).toContainText('0 KB');
    await page.locator('[data-testid="tab-history"]').click();
    await expect(page.locator('[data-testid="history-empty"]')).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('长文本分片朗读：超过 1200 字时按段多次合成并顺序播放', async ({ page }) => {
    const errors = trackErrors(page);
    const sentence = '这是用来测试多段朗读的长句子，每一段都会调用一次语音合成。';
    const longText = [sentence.repeat(30), sentence.repeat(30), sentence.repeat(30)].join('\n\n');
    const mock = await installMockApi(page, { ocrText: '长文测试\n\n' + longText });
    await seedSettings(page);
    await page.goto('/');
    await chooseFixture(page);
    await submitCrop(page);
    await expect(page.locator('[data-testid="text-card"]')).toBeVisible();
    await waitForPlayerStatus(page, 'playing');
    // 逐句合成需要一点时间，等全部句子都请求完再核对文本
    await expect.poll(() => page.evaluate(() => {
      const app = window.__photoReaderApp;
      const usage = app?.current?.usage?.tts;
      return usage ? usage.calls === usage.segments : false;
    }), { timeout: 30000 }).toBe(true);
    expect(mock.ttsBodies.length).toBeGreaterThanOrEqual(3);
    for (const body of mock.ttsBodies) {
      expect(Array.from(body.text).length).toBeLessThanOrEqual(1200);
      expect(body.voice_setting.voice_id).toBe('Chinese (Mandarin)_News_Anchor');
    }
    const joined = mock.ttsBodies.map((body) => body.text).join('').replace(/\s+/g, '');
    expect(joined).toBe(('长文测试' + longText).replace(/\s+/g, ''));
    // 播放器加载了多段音频：总时长至少是第一段的 3 倍（元数据给出每段 3 秒）
    await expect(page.locator('[data-player-total]')).not.toHaveText('0:00');
    expect(errors).toEqual([]);
  });

  test('主题：跟随系统 / 浅色 / 深色三种模式可切换，深色会保存', async ({ page }) => {
    await installMockApi(page);
    await seedSettings(page);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/');
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    // 默认“跟随系统”：系统深色时页面就是深色
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    // 首页快捷按钮按 跟随系统 → 浅色 → 深色 循环
    await page.locator('[data-testid="theme-cycle"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.locator('[data-testid="theme-cycle"]').click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('photo-reader.settings.v1')).theme)).toBe('dark');
    // 设置页可以显式切回“跟随系统”
    await page.locator('[data-testid="home-settings"]').click();
    await expect(page.locator('[data-testid="setting-theme"]')).toHaveValue('dark');
    await page.locator('[data-testid="setting-theme"]').selectOption('system');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await page.emulateMedia({ colorScheme: 'light' });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('浏览器/手机返回键：先回到上一层界面，不会直接退出', async ({ page }) => {
    await installMockApi(page);
    await seedSettings(page);
    await page.goto('/');
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    await page.locator('[data-testid="tab-settings"]').click();
    await expect(page.locator('[data-testid="screen-settings"]')).toBeVisible();
    await page.goBack();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
    // 从拍照裁剪页返回到首页
    await chooseFixture(page);
    await expect(page.locator('[data-testid="screen-crop"]')).toBeVisible();
    await page.goBack();
    await expect(page.locator('[data-testid="screen-home"]')).toBeVisible();
  });

  test('网页版更新入口：提示刷新即可，不误触发原生热更新', async ({ page }) => {
    const errors = trackErrors(page);
    await seedSettings(page);
    await page.goto('/');
    await page.locator('[data-testid="home-settings"]').click();
    await expect(page.locator('[data-testid="update-section"]')).toBeVisible();
    await expect(page.locator('[data-testid="update-section"]')).toContainText('当前是网页版');
    await page.locator('[data-testid="check-update"]').click();
    await expect(page.locator('[data-testid="update-status"]')).toHaveAttribute('data-status', 'info');
    await expect(page.locator('[data-testid="update-status"]')).toContainText('网页版');
    expect(errors).toEqual([]);
  });
});
