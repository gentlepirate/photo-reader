import { nextPlaybackSpeed } from './format.js';

function clampSpeed(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1.0;
  return Math.min(2, Math.max(0.5, number));
}

/**
 * 朗读播放器：支持多段音频顺序播放、暂停/继续、重听、循环切换语速。
 * 通过依赖注入的 createAudio 便于在无音频环境下测试；UI 只读取状态并调用方法。
 */
export class ReadPlayer {
  constructor({ createAudio, onChange = () => {} } = {}) {
    this.audio = (createAudio || (() => new Audio()))();
    this.audio.preload = 'auto';
    this.onChange = onChange;
    this.chunks = [];
    this.urls = [];
    this.durations = [];
    this.index = 0;
    this.status = 'empty'; // empty | ready | loading | playing | paused | blocked | ended | error
    this.speed = 1.0;
    this.blocked = false;
    this.error = null;
    this._opToken = 0;
    this._bindAudio();
  }

  _bindAudio() {
    const audio = this.audio;
    audio.addEventListener('ended', () => {
      void this._handleEnded();
    });
    audio.addEventListener('timeupdate', () => {
      if (this.status === 'playing' || this.status === 'paused' || this.status === 'blocked') this._emit();
    });
    audio.addEventListener('loadedmetadata', () => {
      if (!this.chunks.length) return;
      const duration = Number(audio.duration);
      if (Number.isFinite(duration) && duration > 0) {
        this.durations[this.index] = duration * 1000;
        this._emit();
      }
    });
    audio.addEventListener('error', () => {
      if (!this.chunks.length || this.status === 'empty' || this.status === 'paused') return;
      this.status = 'error';
      this.error = '语音播放失败，请点重听重试。';
      this._emit();
    });
  }

  getState() {
    const totalMs = this.durations.reduce((sum, value) => sum + (value || 0), 0);
    const before = this.durations.slice(0, this.index).reduce((sum, value) => sum + (value || 0), 0);
    let currentTimeMs = before + Math.min((Number(this.audio.currentTime) || 0) * 1000, this.durations[this.index] || Number.POSITIVE_INFINITY);
    if (this.status === 'ended') currentTimeMs = totalMs;
    return {
      status: this.status,
      blocked: this.blocked,
      index: this.index,
      chunkCount: this.chunks.length,
      currentTimeMs: Math.max(0, Math.min(currentTimeMs, totalMs || currentTimeMs)),
      totalMs,
      speed: this.speed,
      error: this.error
    };
  }

  _emit() {
    this.onChange(this.getState());
  }

  _cleanupUrls() {
    for (const url of this.urls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* 忽略：测试环境可能没有完整 URL 实现 */
      }
    }
    this.urls = [];
  }

  _clearAudio() {
    try {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    } catch {
      /* 忽略 */
    }
  }

  _setSource(index) {
    this.audio.src = this.urls[index];
    this.audio.defaultPlaybackRate = this.speed;
    this.audio.playbackRate = this.speed;
    this.audio.load();
  }

  /** 装载一组音频分片：[{ blob, durationMs }]。 */
  load(chunks, { speed = 1.0 } = {}) {
    if (!Array.isArray(chunks) || chunks.length === 0 || chunks.some((chunk) => !chunk || !chunk.blob)) {
      throw new Error('播放器需要至少一段音频');
    }
    this._opToken += 1;
    this._cleanupUrls();
    this.status = 'empty';
    this._clearAudio();
    this.chunks = chunks.map((chunk) => ({ blob: chunk.blob, durationMs: Number(chunk.durationMs) || 0 }));
    this.urls = this.chunks.map((chunk) => URL.createObjectURL(chunk.blob));
    this.durations = this.chunks.map((chunk) => (chunk.durationMs > 0 ? chunk.durationMs : 0));
    this.index = 0;
    this.speed = clampSpeed(speed);
    this.status = 'ready';
    this.blocked = false;
    this.error = null;
    this._setSource(0);
    this._emit();
  }

  _handlePlayFailure(error, token) {
    if (token !== this._opToken) return false;
    if (error && error.name === 'NotAllowedError') {
      this.status = 'blocked';
      this.blocked = true;
      this.error = null;
      this._emit();
      return false;
    }
    if (error && error.name === 'AbortError') return false;
    this.status = 'error';
    this.error = '语音播放失败，请点重听重试。';
    this._emit();
    return false;
  }

  async play() {
    if (!this.chunks.length) return false;
    if (this.status === 'playing') return true;
    if (this.status === 'ended') {
      this.index = 0;
      this._setSource(0);
    }
    const token = ++this._opToken;
    const previousStatus = this.status;
    this.status = 'loading';
    this._emit();
    try {
      this.audio.playbackRate = this.speed;
      await this.audio.play();
      if (token !== this._opToken) return false;
      this.status = 'playing';
      this.blocked = false;
      this.error = null;
      this._emit();
      return true;
    } catch (error) {
      if (token !== this._opToken) return false;
      if (this.status === 'loading') this.status = previousStatus === 'blocked' ? 'blocked' : 'ready';
      return this._handlePlayFailure(error, token);
    }
  }

  pause() {
    if (!this.chunks.length) return;
    this._opToken += 1;
    this.audio.pause();
    this.status = 'paused';
    this.blocked = false;
    this._emit();
  }

  async toggle() {
    if (this.status === 'playing') {
      this.pause();
      return;
    }
    if (this.status === 'loading') return;
    await this.play();
  }

  async restart() {
    if (!this.chunks.length) return;
    this._opToken += 1;
    this.index = 0;
    this._setSource(0);
    this.status = 'ready';
    this._emit();
    await this.play();
  }

  async _handleEnded() {
    if (!this.chunks.length) return;
    if (this.index < this.chunks.length - 1) {
      const token = ++this._opToken;
      this.index += 1;
      this.status = 'loading';
      this._setSource(this.index);
      this._emit();
      try {
        await this.audio.play();
        if (token !== this._opToken) return;
        this.status = 'playing';
        this.blocked = false;
        this._emit();
      } catch (error) {
        if (token !== this._opToken) return;
        this._handlePlayFailure(error, token);
      }
      return;
    }
    this.status = 'ended';
    this._emit();
  }

  setSpeed(value) {
    this.speed = clampSpeed(value);
    this.audio.defaultPlaybackRate = this.speed;
    this.audio.playbackRate = this.speed;
    this._emit();
  }

  cycleSpeed() {
    this.setSpeed(nextPlaybackSpeed(this.speed));
  }

  /** 停止并释放音频与 Blob URL，回到空状态。 */
  stop() {
    this._opToken += 1;
    this.status = 'empty';
    this._clearAudio();
    this._cleanupUrls();
    this.chunks = [];
    this.durations = [];
    this.index = 0;
    this.blocked = false;
    this.error = null;
    this._emit();
  }

  destroy() {
    this.stop();
    this.onChange = () => {};
  }
}
