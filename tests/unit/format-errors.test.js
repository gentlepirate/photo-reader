import { describe, it, expect } from 'vitest';
import { formatTime, formatDurationLong, formatBytes, formatDateTime, formatSpeed, nextPlaybackSpeed, clampPlaybackSpeed, escapeHtml, PLAYBACK_SPEEDS } from '../../src/lib/format.js';
import { AppError, ErrorCodes, friendlyMessage, isAbortError, briefDetail } from '../../src/lib/errors.js';

describe('格式化', () => {
  it('formatTime', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(59999)).toBe('0:59');
    expect(formatTime(60000)).toBe('1:00');
    expect(formatTime(754000)).toBe('12:34');
    expect(formatTime(-1)).toBe('0:00');
    expect(formatTime(NaN)).toBe('0:00');
  });

  it('formatDurationLong', () => {
    expect(formatDurationLong(0)).toBe('语音未生成');
    expect(formatDurationLong(42000)).toBe('42 秒');
    expect(formatDurationLong(125000)).toBe('2 分 05 秒');
  });

  it('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 KB');
    expect(formatBytes(512)).toBe('1 KB');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });

  it('formatSpeed 去掉多余的 0', () => {
    expect(formatSpeed(1)).toBe('1×');
    expect(formatSpeed(0.75)).toBe('0.75×');
    expect(formatSpeed(1.25)).toBe('1.25×');
    expect(formatSpeed(2)).toBe('2×');
  });

  it('nextPlaybackSpeed 按更细的 13 档循环切换，非档位值跳到下一档', () => {
    expect(PLAYBACK_SPEEDS).toEqual([0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0]);
    expect(nextPlaybackSpeed(0.5)).toBe(0.6);
    expect(nextPlaybackSpeed(1.0)).toBe(1.1);
    expect(nextPlaybackSpeed(1.75)).toBe(2.0);
    expect(nextPlaybackSpeed(3.0)).toBe(0.5);
    expect(nextPlaybackSpeed(1.33)).toBe(1.5);
    expect(nextPlaybackSpeed(4.0)).toBe(0.5);
  });

  it('clampPlaybackSpeed 支持 0.1×–5× 并保留两位小数', () => {
    expect(clampPlaybackSpeed(0.1)).toBe(0.1);
    expect(clampPlaybackSpeed(5)).toBe(5);
    expect(clampPlaybackSpeed(9)).toBe(5);
    expect(clampPlaybackSpeed(0.01)).toBe(0.1);
    expect(clampPlaybackSpeed(1.234)).toBe(1.23);
    expect(clampPlaybackSpeed('bad')).toBe(1);
    expect(formatSpeed(0.1)).toBe('0.1×');
    expect(formatSpeed(5)).toBe('5×');
    expect(formatSpeed(1.35)).toBe('1.35×');
  });

  it('formatDateTime 对今天/昨天给出可读文本', () => {
    const now = new Date();
    const text = formatDateTime(now.getTime());
    expect(text).toMatch(/^今天 \d{2}:\d{2}$/);
    const old = formatDateTime(new Date(2020, 0, 2, 3, 4).getTime());
    expect(old).toBe('2020年01月02日 03:04');
    expect(formatDateTime('bad')).toBe('');
  });

  it('escapeHtml 防止脚本注入', () => {
    expect(escapeHtml('<img src=x onerror="alert(1)">')).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
    expect(escapeHtml("' & \"")).toBe('&#39; &amp; &quot;');
  });
});

describe('错误类型', () => {
  it('AppError 保留错误码、状态与可重试标记', () => {
    const error = new AppError(ErrorCodes.NETWORK, '网络连接失败', { status: 0, retryable: true, detail: 'fetch failed' });
    expect(error).toBeInstanceOf(Error);
    expect(error.code).toBe('NETWORK');
    expect(error.retryable).toBe(true);
    expect(friendlyMessage(error)).toBe('网络连接失败');
  });

  it('未知异常给出通用中文提示', () => {
    expect(friendlyMessage(new Error('boom'))).toBe('出了点问题，请稍后重试。');
    expect(friendlyMessage(null)).toBe('出了点问题，请稍后重试。');
  });

  it('isAbortError', () => {
    expect(isAbortError(new AppError(ErrorCodes.ABORTED, '取消'))).toBe(true);
    const abort = new Error('aborted');
    abort.name = 'AbortError';
    expect(isAbortError(abort)).toBe(true);
    expect(isAbortError(new Error('x'))).toBe(false);
  });

  it('briefDetail 压缩空白并截断', () => {
    expect(briefDetail('a\n  b   c')).toBe('a b c');
    expect(briefDetail('x'.repeat(200)).length).toBe(160);
    expect(briefDetail('x'.repeat(200)).endsWith('…')).toBe(true);
  });
});
