#!/usr/bin/env node
/**
 * 真实 MiniMax 接口冒烟测试。
 *
 * 用法：
 *   MINIMAX_API_KEY=sk-xxx node scripts/live-smoke.mjs
 *   MINIMAX_API_KEY=sk-xxx node scripts/live-smoke.mjs --only=chat
 *   MINIMAX_API_KEY=sk-xxx node scripts/live-smoke.mjs --only=ocr --image tests/fixtures/sample-page.png
 *
 * 说明：
 * - 直接复用 src/lib/minimax.js 的客户端，测的是“真实会发出去的请求形状”。
 * - Key 只从环境变量读取，不打印、不写入任何文件、不放进错误信息。
 * - 会真实消耗少量额度：连接检测 1 次（约 24 tokens）、识字 1 次、语音 1 次（默认约 40 字）。
 * - 需要 Node 22+（全局 fetch / FormData 无关，本项目只用 fetch + JSON）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMiniMaxClient } from '../src/lib/minimax.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Map();
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i];
  if (!arg.startsWith('--')) continue;
  const eq = arg.indexOf('=');
  if (eq > 2) {
    args.set(arg.slice(2, eq), arg.slice(eq + 1));
    continue;
  }
  const next = argv[i + 1];
  if (next !== undefined && !next.startsWith('--')) {
    args.set(arg.slice(2), next);
    i += 1;
  } else {
    args.set(arg.slice(2), 'true');
  }
}

const apiKey = (process.env.MINIMAX_API_KEY || '').trim();
if (!apiKey) {
  console.error('[live-smoke] 未设置环境变量 MINIMAX_API_KEY，已跳过真实接口测试（退出码 2）。');
  process.exit(2);
}

const only = args.get('only') || 'all';
const imagePath = path.resolve(ROOT, args.get('image') || 'tests/fixtures/sample-page.png');
const TTS_TEXT = args.get('text') || '拍读会把书页上的文字识别出来，再用清晰的声音读给你听。';
const OUT_DIR = path.join(ROOT, 'test-results');
const results = [];
let failed = 0;

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) failed += 1;
  const mark = ok ? 'PASS' : 'FAIL';
  console.log('[' + mark + '] ' + name + (detail ? ' — ' + detail : ''));
}

function circleMask(message) {
  // 防止极端情况下把 Key 片段带进日志
  return String(message ?? '').split(apiKey).join('***');
}

function safeError(error) {
  const code = error && error.code ? ' [' + error.code + ']' : '';
  return circleMask((error && error.message) || String(error)) + code;
}

const client = createMiniMaxClient({ apiKey });

async function stepChat() {
  const started = Date.now();
  try {
    const result = await client.testConnection();
    const elapsed = Date.now() - started;
    if (!result.reply) throw new Error('连接检测返回为空');
    record('检测连接', true, '回复“' + result.reply + '”，耗时 ' + elapsed + ' ms，模型 ' + result.model);
  } catch (error) {
    record('检测连接', false, safeError(error));
  }
}

async function stepOcr() {
  if (!fs.existsSync(imagePath)) {
    record('文字识别', false, '找不到测试图片：' + imagePath);
    return '';
  }
  const bytes = fs.readFileSync(imagePath);
  const dataUrl = 'data:image/png;base64,' + bytes.toString('base64');
  const started = Date.now();
  try {
    const result = await client.transcribe({ imageDataUrl: dataUrl });
    const elapsed = Date.now() - started;
    const paragraphs = result.text.split(/\n{2,}/).filter((p) => p.trim()).length;
    const ok = result.text.length >= 10;
    record(
      '文字识别',
      ok,
      (ok ? '' : '结果过短；') + '图片 ' + Math.round(bytes.length / 1024) + ' KB，输出 ' + result.text.length + ' 字 / ' + paragraphs + ' 段，耗时 ' + elapsed + ' ms'
    );
    if (result.text) {
      console.log('  识别内容：' + circleMask(result.text.replace(/\s+/g, ' ').slice(0, 160)));
      if (result.usage) {
        console.log('  用量：prompt_tokens=' + (result.usage.prompt_tokens ?? '?') + ' completion_tokens=' + (result.usage.completion_tokens ?? '?'));
      }
    }
    return result.text;
  } catch (error) {
    record('文字识别', false, safeError(error));
    return '';
  }
}

async function stepTts() {
  const started = Date.now();
  try {
    const result = await client.synthesizeText({ text: TTS_TEXT });
    const elapsed = Date.now() - started;
    const first = result.segments[0];
    const ok = Boolean(first && first.audio && first.audio.length > 1024);
    fs.mkdirSync(OUT_DIR, { recursive: true });
    if (first) {
      fs.writeFileSync(path.join(OUT_DIR, 'live-smoke-tts.mp3'), Buffer.from(first.audio));
    }
    record(
      '语音合成',
      ok,
      (ok ? '' : '音频过短；') +
        '文本 ' + result.totalChars + ' 字 → ' + result.segments.length + ' 段，' +
        Math.round((first?.audio?.length || 0) / 1024) + ' KB，时长 ' +
        Math.round((result.totalDurationMs || 0) / 1000) + ' 秒，耗时 ' + elapsed + ' ms，音色 ' + result.voiceId
    );
    if (ok) console.log('  音频样例已写到 test-results/live-smoke-tts.mp3');
  } catch (error) {
    record('语音合成', false, safeError(error));
  }
}

console.log('[live-smoke] 开始真实接口冒烟（baseUrl=' + client.baseUrl + '，范围=' + only + '）');
if (only === 'all' || only === 'chat') await stepChat();
if (only === 'all' || only === 'ocr') await stepOcr();
if (only === 'all' || only === 'tts') await stepTts();

const summary = results.filter((r) => r.ok).length + '/' + results.length + ' 通过';
console.log('[live-smoke] 结束：' + summary + '，耗时合计 ' + Math.round(process.uptime()) + ' 秒');
process.exit(failed ? 1 : 0);
