import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ReadPlayer } from '../../src/lib/player.js';

class FakeAudio {
  constructor() {
    this.listeners = {};
    this.src = '';
    this.currentTime = 0;
    this.duration = NaN;
    this.playbackRate = 1;
    this.defaultPlaybackRate = 1;
    this.preload = '';
    this.paused = true;
    this.playMode = 'resolve';
    this.playCalls = 0;
    this.pauseCalls = 0;
    this.loadCalls = 0;
  }
  addEventListener(type, fn) {
    (this.listeners[type] ||= []).push(fn);
  }
  emit(type) {
    for (const fn of this.listeners[type] || []) fn({ type });
  }
  play() {
    this.playCalls += 1;
    if (this.playMode === 'reject') {
      const error = new Error('blocked');
      error.name = 'NotAllowedError';
      return Promise.reject(error);
    }
    if (this.playMode === 'hang') {
      return new Promise(() => {});
    }
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.pauseCalls += 1;
    this.paused = true;
  }
  load() {
    this.loadCalls += 1;
  }
  removeAttribute(name) {
    if (name === 'src') this.src = '';
  }
}

const flush = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

function blob(text) {
  return new Blob([text], { type: 'audio/mpeg' });
}

describe('ReadPlayer', () => {
  let audio;
  let player;
  let states;
  let urlCounter;

  beforeEach(() => {
    urlCounter = 0;
    vi.spyOn(URL, 'createObjectURL').mockImplementation(() => 'blob:test-' + (++urlCounter));
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    audio = new FakeAudio();
    states = [];
    player = new ReadPlayer({ createAudio: () => audio, onChange: (state) => states.push(state) });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('load 后处于 ready，总时长取自分片元数据', () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }, { blob: blob('b'), durationMs: 2000 }]);
    const state = player.getState();
    expect(state.status).toBe('ready');
    expect(state.totalMs).toBe(3000);
    expect(state.currentTimeMs).toBe(0);
    expect(state.speed).toBe(1.0);
    expect(audio.src).toBe('blob:test-1');
    expect(audio.defaultPlaybackRate).toBe(1.0);
    expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
    expect(states.length).toBeGreaterThan(0);
  });

  it('play → playing；timeupdate 更新进度；pause → paused', async () => {
    player.load([{ blob: blob('a'), durationMs: 2000 }]);
    await player.play();
    expect(audio.playCalls).toBe(1);
    expect(player.getState().status).toBe('playing');
    audio.currentTime = 0.5;
    audio.emit('timeupdate');
    expect(player.getState().currentTimeMs).toBeCloseTo(500, 3);
    player.pause();
    expect(player.getState().status).toBe('paused');
    expect(player.getState().blocked).toBe(false);
    expect(audio.paused).toBe(true);
  });

  it('toggle 在播放/暂停之间切换', async () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }]);
    await player.toggle();
    expect(player.getState().status).toBe('playing');
    await player.toggle();
    expect(player.getState().status).toBe('paused');
    await player.toggle();
    expect(player.getState().status).toBe('playing');
  });

  it('多段音频顺序播放：第一段结束自动切到第二段，最后一段结束进入 ended', async () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }, { blob: blob('b'), durationMs: 2000 }]);
    await player.play();
    audio.currentTime = 1.0;
    audio.emit('ended');
    await flush();
    expect(player.getState().index).toBe(1);
    expect(player.getState().status).toBe('playing');
    expect(audio.src).toBe('blob:test-2');
    expect(audio.playCalls).toBe(2);
    audio.currentTime = 2.0;
    audio.emit('ended');
    await flush();
    const state = player.getState();
    expect(state.status).toBe('ended');
    expect(state.currentTimeMs).toBe(3000);
    expect(state.index).toBe(1);
  });

  it('ended 后再次 play 会从头开始', async () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }]);
    await player.play();
    audio.emit('ended');
    await flush();
    expect(player.getState().status).toBe('ended');
    await player.play();
    expect(player.getState().status).toBe('playing');
    expect(player.getState().index).toBe(0);
    expect(audio.src).toBe('blob:test-1');
    expect(player.getState().currentTimeMs).toBe(0);
  });

  it('restart 从第一段重播', async () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }, { blob: blob('b'), durationMs: 1000 }]);
    await player.play();
    audio.emit('ended');
    await flush();
    expect(player.getState().index).toBe(1);
    await player.restart();
    expect(player.getState().index).toBe(0);
    expect(player.getState().status).toBe('playing');
    expect(audio.src).toBe('blob:test-1');
  });

  it('自动播放被拦截时进入 blocked，用户再次点击后可以播放', async () => {
    audio.playMode = 'reject';
    player.load([{ blob: blob('a'), durationMs: 1000 }]);
    const ok = await player.play();
    expect(ok).toBe(false);
    expect(player.getState().status).toBe('blocked');
    expect(player.getState().blocked).toBe(true);
    expect(player.getState().error).toBe(null);
    audio.playMode = 'resolve';
    await player.toggle();
    expect(player.getState().status).toBe('playing');
    expect(player.getState().blocked).toBe(false);
  });

  it('非权限类的播放错误进入 error 状态', async () => {
    audio.play = () => {
      const error = new Error('decode failed');
      error.name = 'NotSupportedError';
      return Promise.reject(error);
    };
    player.load([{ blob: blob('a'), durationMs: 1000 }]);
    const ok = await player.play();
    expect(ok).toBe(false);
    expect(player.getState().status).toBe('error');
    expect(player.getState().error).toContain('播放失败');
  });

  it('audio 的 error 事件会把播放状态置为 error', async () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }]);
    await player.play();
    audio.emit('error');
    expect(player.getState().status).toBe('error');
  });

  it('loadedmetadata 用真实音频时长修正总分片时长', async () => {
    player.load([{ blob: blob('a'), durationMs: 500 }]);
    audio.duration = 1.5;
    audio.emit('loadedmetadata');
    expect(player.getState().totalMs).toBe(1500);
  });

  it('cycleSpeed 与 setSpeed 调整播放速率并限制范围', () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }]);
    player.cycleSpeed();
    expect(player.getState().speed).toBe(1.25);
    expect(audio.playbackRate).toBe(1.25);
    player.setSpeed(9);
    expect(player.getState().speed).toBe(2);
    player.setSpeed(0.1);
    expect(player.getState().speed).toBe(0.5);
    player.setSpeed('bad');
    expect(player.getState().speed).toBe(1);
  });

  it('stop 释放 Blob URL 并回到空状态', async () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }, { blob: blob('b'), durationMs: 1000 }]);
    await player.play();
    player.stop();
    const state = player.getState();
    expect(state.status).toBe('empty');
    expect(state.chunkCount).toBe(0);
    expect(state.totalMs).toBe(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(audio.src).toBe('');
    expect(await player.play()).toBe(false);
  });

  it('load 新音频前会释放旧 URL', () => {
    player.load([{ blob: blob('a'), durationMs: 1000 }]);
    player.load([{ blob: blob('b'), durationMs: 1000 }]);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(audio.src).toBe('blob:test-2');
  });

  it('load 空数组或缺少 blob 会抛错', () => {
    expect(() => player.load([])).toThrowError();
    expect(() => player.load([{ durationMs: 1 }])).toThrowError();
  });

  it('没有音频时 toggle / pause / restart 不报错', async () => {
    await expect(player.toggle()).resolves.toBeUndefined();
    expect(() => player.pause()).not.toThrow();
    await expect(player.restart()).resolves.toBeUndefined();
  });
});
