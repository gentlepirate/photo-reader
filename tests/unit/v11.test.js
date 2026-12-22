import { describe, it, expect, vi } from 'vitest';
import {
  speedToSlider,
  sliderToSpeed,
  stepSpeed,
  SPEED_SLIDER_STEPS,
  FINE_SPEED_STEP
} from '../../src/lib/format.js';
import { readingSegments, splitSentences } from '../../src/lib/text.js';
import { detectQuadFromRgba } from '../../src/lib/detect.js';
import { normalizeSettings } from '../../src/lib/settings.js';
import { ReadPlayer } from '../../src/lib/player.js';

describe('对数语速与微调', () => {
  it('0.1× 到 5× 映射到 0…1000，端点准确且可逆', () => {
    expect(speedToSlider(0.1)).toBe(0);
    expect(speedToSlider(5)).toBe(SPEED_SLIDER_STEPS);
    for (const speed of [0.1, 0.25, 0.5, 1, 1.25, 2.5, 3.5, 5]) {
      const back = sliderToSpeed(speedToSlider(speed));
      expect(Math.abs(back - speed)).toBeLessThan(0.02);
    }
  });

  it('滑块是对数刻度：1× 位于中点偏上，低速段变化更细', () => {
    const mid = speedToSlider(1);
    expect(mid).toBeGreaterThan(500); // log(10)/log(50) ≈ 0.588
    expect(mid).toBeLessThan(620);
    // 同样的滑块格数，在低速段带来的倍速变化小于高速段
    const lowDelta = Math.abs(sliderToSpeed(mid + 10) - sliderToSpeed(mid - 10));
    const highDelta = Math.abs(sliderToSpeed(990) - sliderToSpeed(970));
    expect(lowDelta).toBeGreaterThan(0);
    expect(highDelta).toBeGreaterThan(lowDelta);
  });

  it('微调每次 ±0.05× 且不出界', () => {
    expect(FINE_SPEED_STEP).toBe(0.05);
    expect(stepSpeed(1, 0.05)).toBe(1.05);
    expect(stepSpeed(1, -0.05)).toBe(0.95);
    expect(stepSpeed(5, 0.05)).toBe(5);
    expect(stepSpeed(0.1, -0.05)).toBe(0.1);
  });
});

describe('句子切分与逐句高亮数据', () => {
  it('splitSentences 按句末标点切句', () => {
    expect(splitSentences('第一句。第二句！第三句？')).toEqual(['第一句。', '第二句！', '第三句？']);
  });

  it('readingSegments 每句一段，保留展示原文并清理朗读文本', () => {
    const segments = readingSegments('标题\n\n第一句。第二句〔?〕。\n\n第三段。');
    expect(segments.length).toBe(4);
    expect(segments[0].displayText).toBe('标题');
    expect(segments[1].displayText).toBe('第一句。');
    expect(segments[2].displayText).toBe('第二句〔?〕。');
    expect(segments[2].text).toBe('第二句。');
    expect(segments.map((s) => s.index)).toEqual([0, 1, 2, 3]);
    expect(segments[2].paragraphIndex).toBe(1);
    expect(segments[3].paragraphIndex).toBe(2);
  });
});

describe('自动找书页边框', () => {
  it('从暗背景里找到亮色矩形', () => {
    const width = 100;
    const height = 80;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const i = (y * width + x) * 4;
        const inside = x >= 15 && x <= 75 && y >= 10 && y <= 68;
        const value = inside ? 235 : 45;
        data[i] = value;
        data[i + 1] = value;
        data[i + 2] = value;
        data[i + 3] = 255;
      }
    }
    const quad = detectQuadFromRgba(data, width, height);
    expect(quad).not.toBeNull();
    const xs = quad.map((p) => p.x);
    const ys = quad.map((p) => p.y);
    expect(Math.min(...xs)).toBeLessThanOrEqual(18);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(72);
    expect(Math.min(...ys)).toBeLessThanOrEqual(13);
    expect(Math.max(...ys)).toBeGreaterThanOrEqual(65);
  });

  it('整张图都是同一颜色时返回 null（交给默认四角）', () => {
    const data = new Uint8ClampedArray(50 * 50 * 4).fill(128);
    for (let i = 3; i < data.length; i += 4) data[i] = 255;
    expect(detectQuadFromRgba(data, 50, 50)).toBeNull();
  });
});

describe('设置项新字段', () => {
  it('主题与识字精度有默认值并拒绝未知值', () => {
    expect(normalizeSettings({}).theme).toBe('system');
    expect(normalizeSettings({}).ocrQuality).toBe('auto');
    expect(normalizeSettings({ theme: 'dark' }).theme).toBe('dark');
    expect(normalizeSettings({ theme: 'neon' }).theme).toBe('system');
    expect(normalizeSettings({ ocrQuality: 'hd' }).ocrQuality).toBe('hd');
    expect(normalizeSettings({ ocrQuality: 'ultra' }).ocrQuality).toBe('auto');
  });
});

class FakeAudio {
  constructor() {
    this.listeners = {};
    this.src = '';
    this.currentTime = 0;
    this.duration = NaN;
    this.playbackRate = 1;
    this.defaultPlaybackRate = 1;
    this.paused = true;
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  emit(type) { for (const fn of this.listeners[type] || []) fn({ type }); }
  play() { this.paused = false; return Promise.resolve(); }
  pause() { this.paused = true; }
  load() { if (this.src !== this._loadedSrc) { this._loadedSrc = this.src; this.currentTime = 0; } }
  removeAttribute(name) { if (name === 'src') this.src = ''; }
}

describe('播放器边合成边播放', () => {
  it('第一句到达即可播放；播到末尾时若下一句未到则等待，到达后自动续播', async () => {
    let n = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:s-' + (++n));
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    const audio = new FakeAudio();
    const player = new ReadPlayer({ createAudio: () => audio });
    player.beginStream({ speed: 1 });
    expect(player.getState().generating).toBe(true);
    player.appendChunk({ blob: new Blob(['a']), durationMs: 1000, sentenceIndex: 0, text: '第一句。' });
    expect(player.getState().status).toBe('ready');
    expect(player.getState().activeSentenceIndex).toBe(0);
    await player.play();
    expect(player.getState().status).toBe('playing');
    // 第一句播完，第二句还没到
    audio.emit('ended');
    await Promise.resolve();
    expect(player.getState().status).toBe('buffering');
    // 第二句到达后自动继续
    player.appendChunk({ blob: new Blob(['b']), durationMs: 2000, sentenceIndex: 1, text: '第二句。' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const state = player.getState();
    expect(state.status).toBe('playing');
    expect(state.totalMs).toBe(3000);
    expect(state.activeSentenceIndex).toBe(1);
    player.finishStream();
    expect(player.getState().generating).toBe(false);
    vi.restoreAllMocks();
  });
});
