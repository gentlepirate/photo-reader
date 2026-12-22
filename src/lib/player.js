import { clampPlaybackSpeed, nextPlaybackSpeed } from './format.js';

function locateChunk(durations, targetMs) {
  let before = 0;
  for (let i = 0; i < durations.length; i += 1) {
    const duration = durations[i] || 0;
    if (i === durations.length - 1 || targetMs < before + duration) {
      return { index: i, offsetMs: Math.max(0, targetMs - before) };
    }
    before += duration;
  }
  return { index: Math.max(0, durations.length - 1), offsetMs: 0 };
}

/**
 * 朗读播放器：支持多段音频顺序播放、暂停/继续、重听、拖动进度、前后跳 10 秒、
 * 0.1×–5× 无级调速与档位切换。通过依赖注入的 createAudio 便于测试；UI 只读取状态并调用方法。
 */
export class ReadPlayer {
  constructor({ createAudio, onChange = () => {} } = {}) {
    this.audio = (createAudio || (() => new Audio()))();
    this.audio.preload = 'auto';
    for (const prop of ['preservesPitch', 'webkitPreservesPitch', 'mozPreservesPitch']) {
      if (prop in this.audio) {
        try {
          this.audio[prop] = true;
        } catch {
          /* 忽略：部分环境不允许直接设置 */
        }
      }
    }
    this.onChange = onChange;
    this.chunks = [];
    this.urls = [];
    this.durations = [];
    this.index = 0;
    this.status = 'empty'; // empty | ready | loading | playing | paused | blocked | ended | error
    this.speed = 1.0;
    this.blocked = false;
    this.error = null;
    this.generating = false;
    this._opToken = 0;
    this._pendingOffsetMs = null;
    this._pendingResume = false;
    this._bindAudio();
  }

  _bindAudio() {
    const audio = this.audio;
    audio.addEventListener('ended', () => {
      void this._handleEnded();
    });
    audio.addEventListener('timeupdate', () => {
      if (this._pendingOffsetMs != null) return;
      if (this.status === 'playing' || this.status === 'paused' || this.status === 'blocked') this._emit();
    });
    audio.addEventListener('loadedmetadata', () => {
      this._handleLoadedMetadata();
    });
    audio.addEventListener('error', () => {
      if (!this.chunks.length || this.status === 'empty' || this.status === 'paused') return;
      this.status = 'error';
      this.error = '语音播放失败，请点重听重试。';
      this._emit();
    });
  }

  _handleLoadedMetadata() {
    if (!this.chunks.length) return;
    const audio = this.audio;
    const duration = Number(audio.duration);
    const durationMs = Number.isFinite(duration) && duration > 0 ? duration * 1000 : 0;
    if (durationMs > 0) this.durations[this.index] = durationMs;
    if (this._pendingOffsetMs != null) {
      const offsetMs = durationMs > 0 ? Math.min(Math.max(0, this._pendingOffsetMs), durationMs) : Math.max(0, this._pendingOffsetMs);
      this._pendingOffsetMs = null;
      try {
        audio.currentTime = offsetMs / 1000;
      } catch {
        /* 忽略 */
      }
      if (this._pendingResume) {
        this._pendingResume = false;
        const token = this._opToken;
        audio.playbackRate = this.speed;
        Promise.resolve()
          .then(() => audio.play())
          .then(() => {
            if (token !== this._opToken) return;
            this.status = 'playing';
            this.blocked = false;
            this.error = null;
            this._emit();
          })
          .catch((error) => {
            if (token !== this._opToken) return;
            this._handlePlayFailure(error, token);
          });
      }
    }
    this._emit();
  }

  _totalMs() {
    return this.durations.reduce((sum, value) => sum + (value || 0), 0);
  }

  getState() {
    const totalMs = this._totalMs();
    const before = this.durations.slice(0, this.index).reduce((sum, value) => sum + (value || 0), 0);
    const chunkDuration = this.durations[this.index];
    const rawChunkMs =
      this._pendingOffsetMs != null ? this._pendingOffsetMs : (Number(this.audio.currentTime) || 0) * 1000;
    const chunkMs = Math.min(rawChunkMs, chunkDuration || Number.POSITIVE_INFINITY);
    let currentTimeMs = before + chunkMs;
    if (this.status === 'ended') currentTimeMs = totalMs;
    const clampedCurrent = Math.max(0, Math.min(currentTimeMs, totalMs || currentTimeMs));
    const activeChunk = this.chunks[this.index] || null;
    return {
      status: this.status,
      blocked: this.blocked,
      index: this.index,
      chunkCount: this.chunks.length,
      currentTimeMs: clampedCurrent,
      totalMs,
      canSeek: this.chunks.length > 0 && totalMs > 0,
      speed: this.speed,
      error: this.error,
      generating: this.generating,
      activeSentenceIndex: activeChunk && activeChunk.sentenceIndex != null ? activeChunk.sentenceIndex : null,
      activeText: activeChunk?.text || ''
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
    this.generating = false;
    this.chunks = chunks.map((chunk) => ({
      blob: chunk.blob,
      durationMs: Number(chunk.durationMs) || 0,
      charCount: Number(chunk.charCount) || 0,
      text: chunk.text || '',
      sentenceIndex: chunk.sentenceIndex != null ? chunk.sentenceIndex : null
    }));
    this.urls = this.chunks.map((chunk) => URL.createObjectURL(chunk.blob));
    this.durations = this.chunks.map((chunk) => (chunk.durationMs > 0 ? chunk.durationMs : 0));
    this.index = 0;
    this.speed = clampPlaybackSpeed(speed);
    this.status = 'ready';
    this.blocked = false;
    this.error = null;
    this._pendingOffsetMs = null;
    this._pendingResume = false;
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
      this._pendingOffsetMs = null;
      this._pendingResume = false;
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
    this._pendingOffsetMs = null;
    this._pendingResume = false;
    this._setSource(0);
    this.status = 'ready';
    this._emit();
    await this.play();
  }

  /**
   * 跳转到指定播放进度（毫秒，基于全部分片的总时长）。
   * 正在播放时跳转后继续播放；暂停/待播时只移动进度并保持暂停。
   */
  seekTo(ms) {
    if (!this.chunks.length) return 0;
    const totalMs = this._totalMs();
    const raw = Number(ms);
    const target = Number.isFinite(raw) ? Math.min(Math.max(0, raw), totalMs) : 0;
    if (totalMs <= 0) return target;
    const wasPlaying = this.status === 'playing' || this.status === 'loading';
    const prevStatus = this.status;
    this.error = null;
    this.blocked = false;

    if (target >= totalMs) {
      this._opToken += 1;
      const last = this.chunks.length - 1;
      this._pendingOffsetMs = null;
      this._pendingResume = false;
      if (this.index !== last) {
        this.index = last;
        this._setSource(last);
      }
      const lastDurationSec = (this.durations[last] || 0) / 1000;
      if (lastDurationSec > 0) {
        try {
          this.audio.currentTime = lastDurationSec;
        } catch {
          /* 忽略 */
        }
      }
      this.status = 'ended';
      this._emit();
      return target;
    }

    const { index, offsetMs } = locateChunk(this.durations, target);
    if (index === this.index) {
      this._pendingOffsetMs = null;
      this._pendingResume = false;
      try {
        this.audio.currentTime = offsetMs / 1000;
      } catch {
        /* 忽略 */
      }
      if (wasPlaying) {
        this.status = 'playing';
        this.audio.playbackRate = this.speed;
        try {
          const playing = this.audio.play();
          if (playing && typeof playing.catch === 'function') playing.catch(() => {});
        } catch {
          /* 忽略 */
        }
      } else if (prevStatus === 'ended' || prevStatus === 'blocked') {
        this.status = 'paused';
      }
      this._emit();
      return target;
    }

    this._opToken += 1;
    this.index = index;
    this._pendingOffsetMs = offsetMs;
    this._pendingResume = wasPlaying;
    this._setSource(index);
    this.status = wasPlaying ? 'loading' : 'paused';
    this._emit();
    return target;
  }

  /** 以当前位置为基准前后跳转（毫秒，可为负数）。 */
  seekBy(deltaMs) {
    if (!this.chunks.length) return 0;
    const delta = Number(deltaMs);
    if (!Number.isFinite(delta)) return this.getState().currentTimeMs;
    return this.seekTo(this.getState().currentTimeMs + delta);
  }

  async _handleEnded() {
    if (!this.chunks.length) return;
    if (this.index >= this.chunks.length - 1 && this.generating) {
      // 下一句还在合成：停在 buffering，appendChunk 到了会自动续播。
      this.status = 'buffering';
      this._emit();
      return;
    }
    if (this.index < this.chunks.length - 1) {
      const token = ++this._opToken;
      this.index += 1;
      this._pendingOffsetMs = null;
      this._pendingResume = false;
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
    this.speed = clampPlaybackSpeed(value);
    this.audio.defaultPlaybackRate = this.speed;
    this.audio.playbackRate = this.speed;
    this._emit();
  }

  cycleSpeed() {
    this.setSpeed(nextPlaybackSpeed(this.speed));
  }

  /** 开始“边合成边播放”：先清空播放器并标记后续还会有分片追加。 */
  beginStream({ speed = 1.0 } = {}) {
    this._opToken += 1;
    this._cleanupUrls();
    this._clearAudio();
    this.chunks = [];
    this.urls = [];
    this.durations = [];
    this.index = 0;
    this.speed = clampPlaybackSpeed(speed);
    this.status = 'empty';
    this.blocked = false;
    this.error = null;
    this.generating = true;
    this._pendingOffsetMs = null;
    this._pendingResume = false;
    this._emit();
  }

  /**
   * 追加一句已合成的语音分片。
   * 第一片到达后播放器进入 ready；播放到上一片末尾而下一片还没到时进入 buffering，
   * 下一片追加后自动接着播放，不需要重新装载整段音频。
   */
  appendChunk(chunk) {
    if (!chunk || !chunk.blob) return;
    const url = URL.createObjectURL(chunk.blob);
    this.chunks.push({
      blob: chunk.blob,
      durationMs: Number(chunk.durationMs) || 0,
      charCount: Number(chunk.charCount) || 0,
      text: chunk.text || '',
      sentenceIndex: chunk.sentenceIndex != null ? chunk.sentenceIndex : null
    });
    this.urls.push(url);
    this.durations.push(Number(chunk.durationMs) || 0);

    if (this.chunks.length === 1) {
      if (this.status === 'empty' || this.status === 'ready' || this.status === 'paused') {
        this.status = 'ready';
        this._setSource(0);
        this._emit();
      }
      return;
    }

    if (this.status === 'buffering') {
      const token = ++this._opToken;
      this.index = this.chunks.length - 1;
      this._pendingOffsetMs = null;
      this._pendingResume = false;
      this.status = 'loading';
      this._setSource(this.index);
      this._emit();
      Promise.resolve()
        .then(() => this.audio.play())
        .then(() => {
          if (token !== this._opToken) return;
          this.status = 'playing';
          this.blocked = false;
          this.error = null;
          this._emit();
        })
        .catch((error) => {
          if (token !== this._opToken) return;
          this._handlePlayFailure(error, token);
        });
      return;
    }
    this._emit();
  }

  /** 所有分片都追加完了。 */
  finishStream() {
    this.generating = false;
    if (this.status === 'buffering') {
      this.status = 'ended';
    }
    this._emit();
  }

  /** 停止并释放音频与 Blob URL，回到空状态。 */
  stop() {
    this._opToken += 1;
    this.generating = false;
    this.status = 'empty';
    this._clearAudio();
    this._cleanupUrls();
    this.chunks = [];
    this.durations = [];
    this.index = 0;
    this.blocked = false;
    this.error = null;
    this._pendingOffsetMs = null;
    this._pendingResume = false;
    this._emit();
  }

  destroy() {
    this.stop();
    this.onChange = () => {};
  }
}
