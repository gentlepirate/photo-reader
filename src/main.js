import './styles.css';
import { Capacitor } from '@capacitor/core';
import {
  createMiniMaxClient,
  REGION_OPTIONS,
  TTS_MODELS,
  VOICES,
  DEFAULT_BASE_URL
} from './lib/minimax.js';
import {
  loadSettings,
  saveSettings,
  normalizeSettings,
  hasApiKey,
  regionIdForBaseUrl,
  THEMES,
  OCR_QUALITIES
} from './lib/settings.js';
import { HistoryStore, HISTORY_LIMIT } from './lib/history.js';
import { ReadPlayer } from './lib/player.js';
import {
  loadImageFile,
  createSourceCanvas,
  cropQuadToCanvas,
  canvasToJpegBlob,
  canvasToJpegDataUrl,
  makeThumbBlob
} from './lib/image.js';
import { defaultQuad, computeOutputSize, isConvexQuad } from './lib/warp.js';
import { detectDocumentQuad } from './lib/detect.js';
import { makeTitle, makeSnippet, countChars, paragraphsForDisplay, readingSegments } from './lib/text.js';
import {
  formatTime,
  formatDurationLong,
  formatBytes,
  formatDateTime,
  escapeHtml,
  formatSpeed,
  PLAYBACK_SPEEDS,
  MIN_PLAYBACK_SPEED,
  MAX_PLAYBACK_SPEED,
  SPEED_SLIDER_STEPS,
  FINE_SPEED_STEP,
  speedToSlider,
  sliderToSpeed,
  stepSpeed
} from './lib/format.js';
import { AppError, ErrorCodes, friendlyMessage, isAbortError } from './lib/errors.js';
import { icon } from './ui/icons.js';
import { CropView } from './ui/crop-view.js';
import { UpdateService, isValidManifestUrl, compareVersions } from './lib/updater.js';

const APP_VERSION = typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '1.0.0';
const esc = escapeHtml;

function newId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function paragraphsHtml(text) {
  return paragraphsForDisplay(text)
    .map((lines) => '<p>' + lines.map((line) => esc(line)).join('<br>') + '</p>')
    .join('');
}

/** 渲染可按句高亮的正文：每句一个 span，data-sentence 与朗读分片一一对应。 */
function readingHtml(text) {
  const segments = readingSegments(text);
  if (segments.length === 0) return paragraphsHtml(text);
  let html = '';
  let currentParagraph = -1;
  for (const segment of segments) {
    if (segment.paragraphIndex !== currentParagraph) {
      if (currentParagraph !== -1) html += '</p>';
      html += '<p>';
      currentParagraph = segment.paragraphIndex;
    } else {
      html += ' ';
    }
    html += '<span class="sentence" data-sentence="' + segment.index + '">' + esc(segment.displayText) + '</span>';
  }
  if (currentParagraph !== -1) html += '</p>';
  return html;
}

const OCR_IMAGE_SIDES = Object.freeze({ fast: 1400, hd: 2000 });

function ocrLooksUnreliable(text) {
  const value = String(text ?? '');
  if (countChars(value) < 12) return true;
  const uncertain = (value.match(/〔\?〕|\[\?\]|〔无法辨认〕/g) || []).length;
  return uncertain >= 2;
}

function safeLocalStorage() {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

class PhotoReaderApp {
  constructor() {
    this.view = document.getElementById('view');
    this.tabbar = document.getElementById('tabbar');
    this.toastEl = document.getElementById('toast');
    this.overlayRoot = document.getElementById('overlay-root');
    this.storage = safeLocalStorage();
    this.settings = loadSettings(this.storage);
    this.store = new HistoryStore();
    this.player = new ReadPlayer({ onChange: (state) => this.onPlayerState(state) });
    this.playerState = this.player.getState();

    this.isNative = Capacitor.isNativePlatform();
    this.screen = 'home';
    this.runToken = 0;
    this.abortController = null;
    this.crop = null;
    this.cropView = null;
    this.cropBusy = false;
    this.current = null;
    this.detail = null;
    this.detailBusy = false;
    this.historyEntries = [];
    this.historyError = '';
    this.stats = { count: 0, bytes: 0 };
    this.tempUrls = [];
    this.connectionTest = { status: 'idle', message: '' };
    this.updateStatus = { status: 'idle', message: '' };
    this.pendingUpdate = null;
    this.toastTimer = null;
    this.keySaveTimer = null;
    this.modalOpen = false;
    this.speedPanelOpen = false;
    this.seeking = false;
    this.speedDragging = false;
    this.cropDirty = false;
    this.pendingAutoplay = false;

    this.applyTheme();
    this.bindThemeMedia();

    this.updater = new UpdateService({
      isNative: this.isNative,
      getManifestUrl: () => this.settings.updateManifestUrl,
      currentVersion: APP_VERSION,
      isPluginAvailable: () => Capacitor.isPluginAvailable('CapacitorUpdater'),
      onEvent: (event) => this.handleUpdaterEvent(event)
    });

    this.bindGlobalEvents();
    void this.boot();
  }

  async boot() {
    // 先渲染首屏，再初始化更新服务：原生插件调用即便卡住也不能挡住界面。
    await this.go('home');
    try {
      await this.updater.init({ autoCheck: this.settings.autoUpdate });
    } catch {
      /* 更新服务失败不影响主功能 */
    }
  }

  bindGlobalEvents() {
    window.addEventListener('popstate', () => this.handleBack());
    this.view.addEventListener('click', (event) => {
      const target = event.target.closest('[data-action]');
      if (!target || target.disabled) return;
      event.preventDefault();
      void this.handleAction(target.dataset.action, target, event);
    });
    this.tabbar.addEventListener('click', (event) => {
      const target = event.target.closest('[data-tab]');
      if (!target) return;
      event.preventDefault();
      void this.go(target.dataset.tab);
    });
  }

  async handleAction(action, target) {
    switch (action) {
      case 'go-settings':
        await this.go('settings');
        break;
      case 'tab':
        await this.go(target.dataset.tab);
        break;
      case 'pick-camera':
        this.view.querySelector('#camera-input')?.click();
        break;
      case 'pick-gallery':
        this.view.querySelector('#gallery-input')?.click();
        break;
      case 'open-latest':
      case 'open-detail':
        await this.openDetail(target.dataset.id, { autoplay: action === 'open-latest' });
        break;
      case 'history-play':
        await this.openDetail(target.dataset.id, { autoplay: true });
        break;
      case 'crop-cancel':
        this.leaveCrop();
        await this.go('home');
        break;
      case 'crop-reset':
        this.cropView?.reset(this.crop?.autoQuad);
        break;
      case 'crop-retake':
        this.leaveCrop();
        await this.go('home');
        this.view.querySelector('#camera-input')?.click();
        break;
      case 'crop-submit':
        await this.handleCropSubmit();
        break;
      case 'crop-resubmit':
        await this.handleCropResubmit();
        break;
      case 'crop-quality': {
        const quality = target.dataset.quality;
        this.persistSettings({ ocrQuality: quality });
        if (this.current) await this.handleCropResubmit();
        break;
      }
      case 'result-back':
      case 'result-again':
        await this.go('home');
        break;
      case 'result-tts-model': {
        const model = target.dataset.model;
        if (!TTS_MODELS.some((item) => item.id === model) || model === this.settings.ttsModel) break;
        this.persistSettings({ ttsModel: model });
        await this.retryTts();
        break;
      }
      case 'result-resynth':
        await this.retryTts();
        break;
      case 'ocr-quality': {
        const quality = target.dataset.quality;
        if (!OCR_QUALITIES.some((item) => item.id === quality) || quality === this.settings.ocrQuality) break;
        this.persistSettings({ ocrQuality: quality });
        await this.retryOcr();
        break;
      }
      case 'cycle-theme': {
        const order = ['system', 'light', 'dark'];
        const index = order.indexOf(this.settings.theme);
        const next = order[(index + 1) % order.length];
        this.persistSettings({ theme: next });
        this.applyTheme();
        this.showToast('外观：' + (THEMES.find((item) => item.id === next)?.label || next), { duration: 1600 });
        if (this.screen === 'home' || this.screen === 'settings') this.render();
        break;
      }
      case 'retry-ocr':
        await this.retryOcr();
        break;
      case 'retry-tts':
        await this.retryTts();
        break;
      case 'player-toggle':
        await this.player.toggle();
        break;
      case 'player-restart':
        await this.player.restart();
        break;
      case 'player-back':
        this.player.seekBy(-10000);
        break;
      case 'player-forward':
        this.player.seekBy(10000);
        break;
      case 'player-speed':
        this.speedPanelOpen = !this.speedPanelOpen;
        this.syncPlayerUI(this.player.getState());
        break;
      case 'player-speed-preset': {
        const speed = Number(target.dataset.speed);
        this.player.setSpeed(speed);
        this.persistSpeed(speed);
        break;
      }
      case 'player-speed-down':
      case 'player-speed-up': {
        const delta = action === 'player-speed-up' ? FINE_SPEED_STEP : -FINE_SPEED_STEP;
        const speed = stepSpeed(this.player.getState().speed, delta);
        this.player.setSpeed(speed);
        this.persistSpeed(speed);
        this.showToast('语速 ' + formatSpeed(speed), { duration: 1200 });
        break;
      }
      case 'setting-speed-preset': {
        const speed = Number(target.dataset.speed);
        this.syncSettingSpeedUI(speed);
        break;
      }
      case 'setting-speed-down':
      case 'setting-speed-up': {
        const current = Number(this.view.querySelector('#setting-speed')?.value) || this.settings.speed;
        const speed = stepSpeed(current, action === 'setting-speed-up' ? FINE_SPEED_STEP : -FINE_SPEED_STEP);
        this.syncSettingSpeedUI(speed);
        break;
      }
      case 'detail-back':
        await this.go('history');
        break;
      case 'detail-synth':
      case 'detail-resynth':
        await this.synthesizeDetail(true);
        break;
      case 'detail-delete':
        await this.deleteDetail();
        break;
      case 'save-settings':
        this.saveSettingsFromForm();
        break;
      case 'test-connection':
        await this.testConnection();
        break;
      case 'toggle-key': {
        const input = this.view.querySelector('#setting-key');
        if (!input) break;
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        target.innerHTML = icon(show ? 'eyeOff' : 'eye', 20);
        target.setAttribute('aria-label', show ? '隐藏 API Key' : '显示 API Key');
        break;
      }
      case 'clear-history':
        await this.clearHistory();
        break;
      case 'check-update':
        await this.checkForUpdate();
        break;
      default:
        break;
    }
  }

  // ---------------------------------------------------------------- 主题

  resolvedTheme() {
    if (this.settings.theme === 'light' || this.settings.theme === 'dark') return this.settings.theme;
    try {
      return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  }

  applyTheme() {
    const resolved = this.resolvedTheme();
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', resolved === 'dark' ? '#0f1a16' : '#1f5c4d');
    const scheme = document.querySelector('meta[name="color-scheme"]');
    if (scheme) scheme.setAttribute('content', resolved);
  }

  bindThemeMedia() {
    try {
      this.themeMedia = window.matchMedia('(prefers-color-scheme: dark)');
      this.themeMedia.addEventListener('change', () => {
        if (this.settings.theme === 'system') {
          this.applyTheme();
          if (this.screen === 'home' || this.screen === 'settings') this.render();
        }
      });
    } catch {
      /* 忽略：不支持 matchMedia 的旧环境 */
    }
  }

  /** 立即保存某些设置项（主题、语速、音色、模型等），无需再点“保存设置”。 */
  persistSettings(patch) {
    try {
      this.settings = saveSettings({ ...this.settings, ...patch }, this.storage);
    } catch {
      this.showToast('设置保存失败', { type: 'error' });
    }
    return this.settings;
  }

  // ---------------------------------------------------------------- 导航与渲染

  handleBack() {
    if (this.modalOpen) {
      this.overlayRoot?.querySelector('[data-modal="cancel"]')?.click();
      return;
    }
    if (this.speedPanelOpen) {
      this.speedPanelOpen = false;
      this.syncPlayerUI(this.player.getState());
      return;
    }
    if (this.screen === 'crop') {
      void this.go('home', { push: false });
      return;
    }
    if (this.screen === 'result') {
      if (this.crop) {
        this.player.pause();
        this.screen = 'crop';
        this.render();
        window.scrollTo(0, 0);
      } else {
        void this.go('home', { push: false });
      }
      return;
    }
    if (this.screen === 'detail') {
      void this.go('history', { push: false });
      return;
    }
    if (this.screen === 'settings' || this.screen === 'history') {
      void this.go('home', { push: false });
    }
  }

  /** 丢弃尚未给用户看过的后台识别结果（重新拍照 / 重新识别时），避免历史里留重复记录。 */
  discardPendingCurrent() {
    const current = this.current;
    if (!current || current.revealed) return;
    const id = current.id;
    if (current.saved) {
      void this.store.delete(id).catch(() => {});
    }
  }

  pushHistory(screen) {
    try {
      if (history.state?.pr !== screen) history.pushState({ pr: screen }, '');
    } catch {
      /* 忽略 */
    }
  }

  cancelWork() {
    this.runToken += 1;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
  }

  startRun() {
    this.runToken += 1;
    if (this.abortController) this.abortController.abort();
    this.abortController = new AbortController();
    return { run: this.runToken, signal: this.abortController.signal };
  }

  stopPlayer() {
    this.player.stop();
    this.playerState = this.player.getState();
  }

  /** 记住用户在播放器里调好的语速，下次朗读沿用。 */
  persistSpeed(speed) {
    try {
      this.settings = saveSettings({ ...this.settings, speed }, this.storage);
    } catch {
      /* 忽略：本地存储不可用时只影响记忆 */
    }
  }

  destroyCropView() {
    if (this.cropView) {
      this.cropView.destroy();
      this.cropView = null;
    }
  }

  leaveCrop() {
    this.destroyCropView();
    this.crop = null;
    this.cropBusy = false;
  }

  revokeTempUrls() {
    for (const url of this.tempUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* 忽略 */
      }
    }
    this.tempUrls = [];
  }

  objectUrl(blob) {
    if (!blob) return '';
    const url = URL.createObjectURL(blob);
    this.tempUrls.push(url);
    return url;
  }

  async go(screen, { push = true } = {}) {
    const previous = this.screen;
    this.cancelWork();
    this.stopPlayer();
    this.discardPendingCurrent();
    this.destroyCropView();
    this.crop = null;
    this.cropBusy = false;
    this.cropDirty = false;
    this.current = null;
    this.detail = null;
    this.detailBusy = false;
    this.pendingAutoplay = false;
    this.speedPanelOpen = false;
    this.seeking = false;
    this.speedDragging = false;
    if (screen === 'home' || screen === 'history') await this.loadHistoryList();
    if (screen === 'settings') await this.loadStats();
    this.screen = screen;
    if (push && previous && previous !== screen) this.pushHistory(screen);
    this.render();
    window.scrollTo(0, 0);
  }

  async loadHistoryList() {
    try {
      this.historyEntries = await this.store.list();
      this.historyError = '';
    } catch (error) {
      this.historyEntries = [];
      this.historyError = friendlyMessage(error);
    }
  }

  async loadStats() {
    try {
      this.stats = await this.store.stats();
    } catch {
      this.stats = { count: 0, bytes: 0 };
    }
  }

  render() {
    this.revokeTempUrls();
    this.view.innerHTML = this.renderScreen();
    const showTabbar = ['home', 'history', 'settings'].includes(this.screen);
    this.tabbar.innerHTML = showTabbar ? this.renderTabbar() : '';
    this.tabbar.hidden = !showTabbar;
    document.body.dataset.screen = this.screen;
    this.attachScreenEvents();
    this.syncPlayerUI(this.player.getState());
  }

  renderScreen() {
    switch (this.screen) {
      case 'crop':
        return this.renderCrop();
      case 'result':
        return this.renderResult();
      case 'history':
        return this.renderHistory();
      case 'detail':
        return this.renderDetail();
      case 'settings':
        return this.renderSettings();
      case 'home':
      default:
        return this.renderHome();
    }
  }

  renderTabbar() {
    const items = [
      { tab: 'home', label: '拍读', icon: 'camera' },
      { tab: 'history', label: '历史', icon: 'clock' },
      { tab: 'settings', label: '设置', icon: 'settings' }
    ];
    return (
      '<div class="tabbar-inner">' +
      items
        .map((item) => {
          const active = this.screen === item.tab;
          return (
            '<button class="tab-btn' + (active ? ' is-active' : '') + '" data-tab="' + item.tab + '" data-testid="tab-' + item.tab + '" aria-current="' + (active ? 'page' : 'false') + '">' +
            icon(item.icon, 22) +
            '<span>' + item.label + '</span></button>'
          );
        })
        .join('') +
      '</div>'
    );
  }

  attachScreenEvents() {
    if (this.screen === 'home') {
      for (const id of ['camera-input', 'gallery-input']) {
        const input = this.view.querySelector('#' + id);
        input?.addEventListener('change', (event) => {
          const file = event.target.files && event.target.files[0];
          event.target.value = '';
          if (file) void this.handleFile(file);
        });
      }
    }
    if (this.screen === 'crop') this.mountCrop();
    if (this.screen === 'result' || this.screen === 'detail') {
      this.bindPlayerEvents();
      const voiceSelect = this.view.querySelector('#result-voice');
      voiceSelect?.addEventListener('change', () => {
        const voiceId = voiceSelect.value;
        if (!VOICES.some((voice) => voice.id === voiceId) || voiceId === this.settings.voiceId) return;
        this.persistSettings({ voiceId });
        this.showToast('已切换音色，正在重新生成…', { duration: 1800 });
        void this.retryTts();
      });
    }
    if (this.screen === 'settings') {
      const range = this.view.querySelector('#setting-speed');
      range?.addEventListener('input', () => this.syncSettingSpeedUI());
      const themeSelect = this.view.querySelector('#setting-theme');
      themeSelect?.addEventListener('change', () => {
        this.persistSettings({ theme: themeSelect.value });
        this.applyTheme();
      });
      const keyInput = this.view.querySelector('#setting-key');
      if (keyInput) {
        // 填完自动记住 API Key：输入停顿 400ms 或失焦时立即写入本地，无需再点“保存设置”。
        keyInput.addEventListener('input', () => {
          if (this.keySaveTimer) clearTimeout(this.keySaveTimer);
          this.keySaveTimer = setTimeout(() => {
            this.keySaveTimer = null;
            this.autoSaveApiKey();
          }, 400);
        });
        keyInput.addEventListener('change', () => {
          if (this.keySaveTimer) clearTimeout(this.keySaveTimer);
          this.keySaveTimer = null;
          this.autoSaveApiKey();
        });
      }
    }
  }

  /** 同步设置页的语速对数滑块、数值与档位高亮。 */
  syncSettingSpeedUI(speed) {
    const range = this.view.querySelector('#setting-speed');
    if (!range) return;
    if (speed != null) range.value = String(speedToSlider(speed));
    const value = sliderToSpeed(Number(range.value));
    const out = this.view.querySelector('#speed-value');
    if (out) out.textContent = formatSpeed(value);
    for (const chip of this.view.querySelectorAll('[data-setting-speed-chips] .speed-chip')) {
      chip.classList.toggle('is-active', Math.abs(Number(chip.dataset.speed) - value) < 0.005);
    }
  }

  /** 绑定播放器的进度拖动与无级调速事件（结果页 / 详情页的卡片每次渲染都会重建）。 */
  bindPlayerEvents() {
    const seek = this.view.querySelector('[data-player-seek]');
    if (seek) {
      seek.addEventListener('input', () => {
        this.seeking = true;
        const ms = Number(seek.value);
        const total = this.playerState.totalMs || 0;
        const pct = total > 0 ? Math.max(0, Math.min(100, (ms / total) * 100)) : 0;
        seek.style.setProperty('--seek-pct', pct.toFixed(2) + '%');
        const cur = this.view.querySelector('[data-player-current]');
        if (cur) cur.textContent = formatTime(ms);
      });
      seek.addEventListener('change', () => {
        const ms = Number(seek.value);
        this.seeking = false;
        this.player.seekTo(ms);
      });
    }
    const speedRange = this.view.querySelector('[data-player-speed-range]');
    if (speedRange) {
      speedRange.addEventListener('input', () => {
        this.speedDragging = true;
        this.player.setSpeed(sliderToSpeed(Number(speedRange.value)));
      });
      speedRange.addEventListener('change', () => {
        this.speedDragging = false;
        const speed = sliderToSpeed(Number(speedRange.value));
        this.player.setSpeed(speed);
        this.persistSpeed(speed);
      });
    }
  }

  // ---------------------------------------------------------------- 首页

  renderHome() {
    const keyReady = hasApiKey(this.settings);
    const latest = this.historyEntries[0];
    const latestHtml = latest
      ? (() => {
          const thumb = latest.thumbBlob
            ? '<img src="' + this.objectUrl(latest.thumbBlob) + '" alt="" />'
            : icon('book', 22);
          return (
            '<section class="latest-section">' +
            '<div class="section-head"><h3>上次读到</h3><button class="text-btn" data-action="tab" data-tab="history">全部历史' + icon('chevronRight', 14) + '</button></div>' +
            '<article class="latest-card">' +
            '<button class="latest-main" data-action="open-latest" data-id="' + esc(latest.id) + '" data-testid="latest-card">' +
            '<span class="latest-thumb">' + thumb + '</span>' +
            '<span class="latest-info"><strong>' + esc(latest.title || '未命名书页') + '</strong>' +
            '<small>' + esc(latest.snippet || '') + '</small>' +
            '<em>' + esc(formatDateTime(latest.createdAt)) + ' · ' + (latest.hasAudio ? formatDurationLong(latest.durationMs) : '语音未生成') + '</em></span>' +
            '</button>' +
            '<button class="latest-play" data-action="open-latest" data-id="' + esc(latest.id) + '" aria-label="继续朗读" data-testid="latest-play">' + icon('play', 20) + '</button>' +
            '</article></section>'
          );
        })()
      : '';

    const keyBanner = keyReady
      ? ''
      : '<button class="key-banner" data-action="go-settings" data-testid="key-banner">' +
        '<span class="key-banner-icon">' + icon('key', 18) + '</span>' +
        '<span class="key-banner-text"><strong>还差一步：填写 MiniMax API Key</strong><small>填好后就能识字和朗读，只需设置一次</small></span>' +
        icon('chevronRight', 18) +
        '</button>';

    const art =
      '<svg class="hero-svg" viewBox="0 0 240 220" fill="none" aria-hidden="true">' +
      '<circle cx="176" cy="112" r="96" fill="rgba(255,253,247,0.06)"/>' +
      '<circle cx="176" cy="112" r="64" fill="rgba(255,253,247,0.05)"/>' +
      '<g transform="rotate(7 160 110)">' +
      '<rect x="108" y="30" width="112" height="150" rx="12" fill="rgba(255,253,247,0.16)" stroke="rgba(255,253,247,0.35)" stroke-width="1.5"/>' +
      '<rect x="96" y="42" width="112" height="150" rx="12" fill="#FFF9EC" stroke="rgba(31,92,77,0.18)" stroke-width="1.5"/>' +
      '<rect x="114" y="64" width="52" height="9" rx="4.5" fill="#1F5C4D"/>' +
      '<rect x="114" y="86" width="76" height="5" rx="2.5" fill="#C9D6CD"/>' +
      '<rect x="114" y="100" width="66" height="5" rx="2.5" fill="#C9D6CD"/>' +
      '<rect x="114" y="114" width="74" height="5" rx="2.5" fill="#C9D6CD"/>' +
      '<rect x="114" y="128" width="48" height="5" rx="2.5" fill="#C9D6CD"/>' +
      '<rect x="114" y="150" width="50" height="20" rx="10" fill="#F1B15E"/>' +
      '</g>' +
      '<g stroke="#F3C27D" stroke-width="3.2" stroke-linecap="round">' +
      '<path d="M46 150v-22"/><path d="M58 160v-42"/><path d="M70 168v-58"/><path d="M82 158v-38"/><path d="M94 148v-18"/>' +
      '</g>' +
      '</svg>';

    return (
      '<section class="screen home" data-testid="screen-home">' +
      '<header class="home-top">' +
      '<div class="brand"><span class="brand-mark">' + icon('volume', 22) + '</span><div><h1>拍读</h1><p>拍下书页，听见文字</p></div></div>' +
      '<div class="home-actions">' +
      '<button class="icon-btn" data-action="cycle-theme" data-testid="theme-cycle" aria-label="切换主题（当前：' + esc(THEMES.find((item) => item.id === this.settings.theme)?.label || '跟随系统') + '）" title="切换主题">' + icon(this.settings.theme === 'system' ? 'monitor' : this.settings.theme === 'dark' ? 'moon' : 'sun', 21) + '</button>' +
      '<button class="icon-btn" data-action="go-settings" aria-label="打开设置" data-testid="home-settings">' + icon('settings', 22) + '</button>' +
      '</div>' +
      '</header>' +
      keyBanner +
      '<section class="hero-card">' +
      '<div class="hero-art" aria-hidden="true">' + art + '</div>' +
      '<p class="hero-kicker">' + icon('spark', 15) + ' 书页识字 · 自然朗读</p>' +
      '<h2>把书页拍下来<br>让文字读给你听</h2>' +
      '<p class="hero-sub">自动拉正成矩形，精准识别成段文字，<br>还能自动朗读并保存到历史。</p>' +
      '<div class="hero-actions">' +
      '<button class="btn btn-amber btn-lg" data-action="pick-camera" data-testid="pick-camera">' + icon('camera', 22) + ' 拍照识字</button>' +
      '<button class="btn btn-hero-ghost" data-action="pick-gallery" data-testid="pick-gallery">' + icon('image', 19) + ' 从相册选图</button>' +
      '</div>' +
      '<input id="camera-input" data-testid="camera-input" class="visually-hidden" type="file" accept="image/*" capture="environment" tabindex="-1" aria-hidden="true" />' +
      '<input id="gallery-input" data-testid="gallery-input" class="visually-hidden" type="file" accept="image/*" tabindex="-1" aria-hidden="true" />' +
      '</section>' +
      '<div class="feature-row">' +
      '<div class="feature-item"><span class="feature-icon">' + icon('crop', 20) + '</span><strong>四角拉正</strong><small>拖一下，斜拍书页变矩形</small></div>' +
      '<div class="feature-item"><span class="feature-icon">' + icon('book', 20) + '</span><strong>成段识字</strong><small>自动整理自然段，不碎行</small></div>' +
      '<div class="feature-item"><span class="feature-icon">' + icon('volume', 20) + '</span><strong>自动朗读</strong><small>可暂停重听，历史永久留存</small></div>' +
      '</div>' +
      latestHtml +
      '<p class="home-foot">拍书页时尽量一次拍全、保持光线均匀；下一步可以拖动四角，把页面拉正成矩形。</p>' +
      '</section>'
    );
  }

  // ---------------------------------------------------------------- 选择照片 / 裁剪

  async handleFile(file) {
    this.cancelWork();
    this.stopPlayer();
    this.discardPendingCurrent();
    this.destroyCropView();
    this.current = null;
    this.crop = null;
    this.cropBusy = false;
    this.cropDirty = false;
    this.pendingAutoplay = false;
    try {
      const loaded = await loadImageFile(file);
      let source;
      try {
        source = createSourceCanvas(loaded.image);
      } finally {
        loaded.release();
      }
      let detected = null;
      try {
        detected = detectDocumentQuad(source);
      } catch {
        detected = null;
      }
      const quad = detected || defaultQuad(source.width, source.height);
      this.crop = {
        sourceCanvas: source,
        quad,
        autoQuad: quad.map((point) => ({ ...point })),
        autoDetected: Boolean(detected),
        scannedQuad: quad.map((point) => ({ ...point })),
        valid: true,
        size: null
      };
      this.screen = 'crop';
      this.pushHistory('crop');
      this.render();
      window.scrollTo(0, 0);
      // 拍照后立刻开始识字与朗读，不等用户确认边框。
      const cropped = cropQuadToCanvas(source, quad);
      void this.beginRecognition(cropped, { reveal: false });
    } catch (error) {
      this.showToast(friendlyMessage(error), { type: 'error', duration: 3600 });
    }
  }

  cropInfo() {
    if (!this.crop) return { valid: false, size: null };
    const valid = isConvexQuad(this.crop.quad);
    let size = null;
    if (valid) {
      try {
        size = computeOutputSize(this.crop.quad);
      } catch {
        size = null;
      }
    }
    return { valid: valid && Boolean(size), size };
  }

  cropStatusInfo() {
    const current = this.current;
    if (this.cropDirty) {
      return { text: '边框已调整，点“重新识别”会按新边框重做识字和语音。', tone: 'warn' };
    }
    if (!current) return { text: '已自动找到边框，正在准备识别…', tone: '' };
    if (current.stage === 'ocr') return { text: '正在后台识别文字…不用等边框确认，结果会自动送到结果页。', tone: 'working' };
    if (current.stage === 'error') return { text: '这次识别没有成功：' + (current.error?.message || '请点重新识别'), tone: 'error' };
    if (current.stage === 'tts') return { text: '文字已识别，正在合成语音…', tone: 'working' };
    if (current.stage === 'tts_error') return { text: '文字已识别，语音合成失败，可查看结果后重试。', tone: 'warn' };
    if (current.stage === 'ready') {
      return { text: '识别和语音已就绪' + (this.playerState.status === 'playing' ? '，正在朗读…' : '，点“查看结果”开始朗读。'), tone: 'done' };
    }
    return { text: '', tone: '' };
  }

  renderCrop() {
    const info = this.cropInfo();
    const sizeText = info.valid ? '输出约 ' + info.size.width + ' × ' + info.size.height + ' 像素' : '—';
    const quality = this.settings.ocrQuality || 'auto';
    const qualityChips = OCR_QUALITIES.map((item) =>
      '<button class="speed-chip' + (item.id === quality ? ' is-active' : '') + '" type="button" data-action="crop-quality" data-quality="' + item.id + '" data-testid="crop-quality-' + item.id + '" title="' + esc(item.hint) + '">' + esc(item.label) + '</button>'
    ).join('');
    const status = this.cropStatusInfo();
    return (
      '<section class="screen crop" data-testid="screen-crop">' +
      '<header class="sub-header">' +
      '<button class="icon-btn" data-action="crop-cancel" aria-label="取消并返回首页" data-testid="crop-cancel">' + icon('back', 22) + '</button>' +
      '<div class="sub-title"><h2>确认书页边框</h2><p>' + (this.crop?.autoDetected ? '已自动找到边框，正在后台识别' : '拖动四个圆点，对准书页的四条边') + '</p></div>' +
      '<button class="text-btn" data-action="crop-reset" data-testid="crop-reset">' + icon('refresh', 15) + ' 重置</button>' +
      '</header>' +
      '<div class="crop-auto" data-crop-status data-testid="crop-status" data-tone="' + status.tone + '">' +
      '<span class="crop-auto-dot" aria-hidden="true"></span><span data-crop-status-text>' + esc(status.text) + '</span></div>' +
      '<div class="crop-stage"><canvas id="crop-canvas" data-testid="crop-canvas" aria-label="书页裁剪区域，可拖动四角"></canvas></div>' +
      '<div class="crop-bar">' +
      '<div class="crop-info"><span id="crop-size" data-testid="crop-size">' + sizeText + '</span><span id="crop-warn" class="crop-warn" data-testid="crop-warn">' + (info.valid ? '' : '四个角交叉或太近，请调整') + '</span></div>' +
      '<div class="crop-quality-row"><span class="crop-quality-label">识字精度</span><div class="speed-chips" role="group" aria-label="识字图片精度">' + qualityChips + '</div></div>' +
      '<div class="crop-actions">' +
      '<button class="btn btn-ghost btn-sm" data-action="crop-retake" data-testid="crop-retake">' + icon('camera', 17) + ' 重拍</button>' +
      '<button class="btn btn-soft btn-sm" data-action="crop-resubmit" data-testid="crop-resubmit">' + icon('refresh', 17) + ' 重新识别</button>' +
      '<button class="btn btn-primary" id="crop-submit" data-action="crop-submit" data-testid="crop-submit"' + (info.valid ? '' : ' disabled') + '>' + icon('spark', 18) + ' 查看结果</button>' +
      '</div></div>' +
      '<p class="crop-tip">识字已经在后台开始，不用等边框确认。如果自动边框不准，拖好四角后点“重新识别”即可。</p>' +
      '</section>'
    );
  }

  mountCrop() {
    if (!this.crop) return;
    const canvas = this.view.querySelector('#crop-canvas');
    if (!canvas) return;
    this.destroyCropView();
    this.cropView = new CropView(canvas, this.crop.sourceCanvas, this.crop.quad, {
      onChange: (info) => {
        if (!this.crop) return;
        this.crop.quad = info.quad;
        this.crop.valid = info.valid;
        const scanned = this.crop.scannedQuad;
        if (scanned && scanned.length === 4) {
          const moved = info.quad.some((point, index) => Math.hypot(point.x - scanned[index].x, point.y - scanned[index].y) > 3);
          this.cropDirty = moved;
        }
        this.updateCropMeta(info);
        this.updateCropStatus();
      }
    });
    this.updateCropMeta(this.cropView.getInfo());
    this.updateCropStatus();
  }

  updateCropMeta(info) {
    const sizeEl = this.view.querySelector('#crop-size');
    const warnEl = this.view.querySelector('#crop-warn');
    const submit = this.view.querySelector('#crop-submit');
    if (sizeEl) {
      sizeEl.textContent = info.valid && info.size ? '输出约 ' + info.size.width + ' × ' + info.size.height + ' 像素' : '—';
    }
    if (warnEl) warnEl.textContent = info.valid ? '' : '四个角交叉或太近，请调整';
    if (submit) submit.disabled = !info.valid || this.cropBusy;
  }

  updateCropStatus() {
    if (this.screen !== 'crop') return;
    const status = this.cropStatusInfo();
    const el = this.view.querySelector('[data-crop-status]');
    if (el) {
      el.dataset.tone = status.tone;
      const textEl = el.querySelector('[data-crop-status-text]');
      if (textEl) textEl.textContent = status.text;
    }
    const submit = this.view.querySelector('#crop-submit');
    if (submit) {
      submit.disabled = this.cropBusy || !this.cropInfo().valid;
      const label = this.cropDirty || !this.current ? '按新边框识别' : '查看结果';
      submit.innerHTML = icon('spark', 18) + ' ' + label;
    }
    for (const chip of this.view.querySelectorAll('[data-action="crop-quality"]')) {
      chip.classList.toggle('is-active', chip.dataset.quality === (this.settings.ocrQuality || 'auto'));
    }
  }

  async handleCropSubmit() {
    if (!this.crop || this.cropBusy) return;
    const info = this.cropView ? this.cropView.getInfo() : this.cropInfo();
    if (!info.valid) {
      this.showToast('四个角交叉或太近，请调整后再识别。', { type: 'error' });
      return;
    }
    if (this.cropDirty || !this.current || this.current.stage === 'error') {
      await this.recognizeCrop({ reveal: true });
      return;
    }
    await this.openResultFromCrop();
  }

  /** “重新识别”：按当前四角重新裁剪并在后台重做识字+语音；停留在边框确认页。 */
  async handleCropResubmit() {
    if (!this.crop || this.cropBusy) return;
    const info = this.cropView ? this.cropView.getInfo() : this.cropInfo();
    if (!info.valid) {
      this.showToast('四个角交叉或太近，请调整后再识别。', { type: 'error' });
      return;
    }
    await this.recognizeCrop({ reveal: false });
  }

  async recognizeCrop({ reveal }) {
    if (!this.crop) return;
    const info = this.cropView ? this.cropView.getInfo() : this.cropInfo();
    if (!info.valid) return;
    this.cropBusy = true;
    const button = this.view.querySelector('#crop-submit');
    if (button && reveal) {
      button.disabled = true;
      button.innerHTML = '<span class="mini-spinner light"></span> 正在校正书页…';
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    let cropped;
    try {
      cropped = cropQuadToCanvas(this.crop.sourceCanvas, info.quad);
    } catch (error) {
      this.cropBusy = false;
      if (button) {
        button.disabled = false;
        button.innerHTML = icon('spark', 18) + ' 查看结果';
      }
      this.showToast(friendlyMessage(error), { type: 'error' });
      return;
    }
    this.crop.scannedQuad = info.quad.map((point) => ({ ...point }));
    this.cropDirty = false;
    this.cropBusy = false;
    await this.beginRecognition(cropped, { reveal });
  }

  async openResultFromCrop() {
    if (!this.current) return;
    this.current.revealed = true;
    this.screen = 'result';
    this.pushHistory('result');
    this.render();
    window.scrollTo(0, 0);
    const state = this.player.getState();
    if (this.current.stage === 'ready' && this.settings.autoRead && state.status === 'ready') {
      await this.player.play();
    } else if (this.current.stage === 'tts') {
      this.pendingAutoplay = this.settings.autoRead;
    }
  }

  // ---------------------------------------------------------------- 识字与朗读流水线

  makeClient(overrides = {}) {
    const options = { ...this.settings, ...overrides };
    if (!hasApiKey(options)) {
      throw new AppError(ErrorCodes.CONFIG_MISSING, '还没有填写 MiniMax API Key，请先到设置里填写并保存。');
    }
    return createMiniMaxClient({
      apiKey: options.apiKey,
      baseUrl: options.baseUrl,
      ocrModel: options.ocrModel,
      ttsModel: options.ttsModel,
      voiceId: options.voiceId,
      timeoutMs: overrides.timeoutMs,
      retries: overrides.retries
    });
  }

  async beginRecognition(croppedCanvas, { reveal = true } = {}) {
    this.stopPlayer();
    this.discardPendingCurrent();
    this.pendingAutoplay = this.settings.autoRead;
    const { run, signal } = this.startRun();
    const photoBlob = await canvasToJpegBlob(croppedCanvas, 0.86);
    const thumbBlob = await makeThumbBlob(croppedCanvas);
    if (run !== this.runToken) return;
    this.current = {
      id: newId(),
      createdAt: Date.now(),
      stage: 'ocr',
      cropCanvas: croppedCanvas,
      ocrQuality: this.settings.ocrQuality,
      photoBlob,
      thumbBlob,
      photoWidth: croppedCanvas.width,
      photoHeight: croppedCanvas.height,
      text: '',
      title: '',
      snippet: '',
      audioChunks: [],
      voiceId: '',
      ttsModel: '',
      saved: false,
      revealed: reveal,
      saveWarning: '',
      error: null,
      ttsError: null,
      ttsProgress: '',
      usage: { ocr: null, tts: { chars: 0, calls: 0, segments: 0, ms: 0, model: '', voiceId: '' } }
    };
    if (reveal) {
      this.screen = 'result';
      this.pushHistory('result');
      this.render();
      window.scrollTo(0, 0);
    } else {
      this.updateCropStatus();
    }
    await this.runOcr(run, signal);
  }

  /** 界面当前展示的是结果页就整页刷新，是裁剪页就只更新后台状态，避免把画布刷掉。 */
  refreshScanView() {
    if (this.screen === 'result' || this.screen === 'detail') this.render();
    else if (this.screen === 'crop') this.updateCropStatus();
  }

  async runOcr(run, signal) {
    const current = this.current;
    if (!current) return;
    const quality = current.ocrQuality || this.settings.ocrQuality || 'auto';
    const plans = quality === 'hd' ? ['hd'] : quality === 'fast' ? ['fast'] : ['fast', 'hd'];
    const usage = { model: this.settings.ocrModel, promptTokens: 0, completionTokens: 0, totalTokens: 0, calls: 0, ms: 0, quality: '', imageSide: 0 };
    let result = null;
    let firstResult = null;
    let lastError = null;
    try {
      const client = this.makeClient();
      for (const plan of plans) {
        if (signal.aborted) return;
        const startedAt = performance.now();
        try {
          const dataUrl = canvasToJpegDataUrl(current.cropCanvas, plan === 'hd' ? 0.9 : 0.86, OCR_IMAGE_SIDES[plan]);
          const attempt = await client.transcribe({ imageDataUrl: dataUrl, signal });
          usage.calls += 1;
          usage.ms += Math.round(performance.now() - startedAt);
          const u = attempt.usage || {};
          usage.promptTokens += Number(u.prompt_tokens) || 0;
          usage.completionTokens += Number(u.completion_tokens) || 0;
          usage.totalTokens += Number(u.total_tokens) || (Number(u.prompt_tokens) || 0) + (Number(u.completion_tokens) || 0);
          firstResult = firstResult || { ...attempt, quality: plan, side: OCR_IMAGE_SIDES[plan] };
          const unreliable = ocrLooksUnreliable(attempt.text);
          if (plan === 'fast' && plans.length > 1 && unreliable) {
            // 快速档看不清：自动用高清再识别一次，以高清结果为准。
            continue;
          }
          result = { ...attempt, quality: plan, side: OCR_IMAGE_SIDES[plan] };
          break;
        } catch (error) {
          usage.calls += 1;
          usage.ms += Math.round(performance.now() - startedAt);
          if (isAbortError(error)) return;
          lastError = error;
          if (plan === 'fast' && plans.length > 1 && error.code === ErrorCodes.NO_TEXT) continue;
          if (plan === 'hd' && firstResult) break;
          throw error;
        }
      }
      if (!result && firstResult) result = firstResult;
      if (!result) throw lastError || new AppError(ErrorCodes.API, '识别服务没有返回结果，请重试。');
      if (run !== this.runToken) return;
      usage.quality = result.quality;
      usage.imageSide = result.side;
      current.usage.ocr = usage;
      current.text = result.text;
      current.title = makeTitle(result.text);
      current.snippet = makeSnippet(result.text);
      current.error = null;
      current.audioChunks = [];
      current.usage.tts = { chars: 0, calls: 0, segments: 0, ms: 0, model: '', voiceId: '' };
      try {
        await this.store.addReading({
          id: current.id,
          createdAt: current.createdAt,
          text: current.text,
          photoBlob: current.photoBlob,
          thumbBlob: current.thumbBlob,
          photoWidth: current.photoWidth,
          photoHeight: current.photoHeight,
          ocrModel: this.settings.ocrModel,
          title: current.title,
          snippet: current.snippet,
          usage: current.usage
        });
        current.saved = true;
        current.saveWarning = '';
      } catch (error) {
        current.saved = false;
        current.saveWarning = '历史记录保存失败：' + friendlyMessage(error);
        this.showToast(friendlyMessage(error), { type: 'error', duration: 4200 });
      }
      if (run !== this.runToken) return;
      current.stage = 'tts';
      current.ttsError = null;
      current.ttsProgress = '';
      this.refreshScanView();
      await this.runTts(run, signal);
    } catch (error) {
      if (run !== this.runToken || isAbortError(error)) return;
      current.usage.ocr = usage;
      current.stage = 'error';
      current.error = { code: error.code || ErrorCodes.UNKNOWN, message: friendlyMessage(error) };
      this.refreshScanView();
    }
  }

  async runTts(run, signal) {
    const current = this.current;
    if (!current || !current.text) return;
    const segments = readingSegments(current.text);
    if (segments.length === 0) {
      current.stage = 'tts_error';
      current.ttsError = { code: ErrorCodes.NO_TEXT, message: '没有可朗读的文字。' };
      this.refreshScanView();
      return;
    }
    const model = this.settings.ttsModel;
    const voiceId = this.settings.voiceId;
    current.ttsError = null;
    current.ttsProgress = '';
    current.audioChunks = [];
    current.voiceId = voiceId;
    current.ttsModel = model;
    current.usage.tts = { chars: 0, calls: 0, segments: segments.length, ms: 0, model, voiceId };
    this.player.beginStream({ speed: this.settings.speed });
    const startedAt = performance.now();
    const client = this.makeClient();
    let started = false;
    try {
      for (let i = 0; i < segments.length; i += 1) {
        if (run !== this.runToken) return;
        const segment = segments[i];
        const result = await client.synthesize({ text: segment.text, signal });
        if (run !== this.runToken) return;
        const chunk = {
          blob: new Blob([result.audio], { type: 'audio/mpeg' }),
          durationMs: result.durationMs,
          charCount: countChars(segment.text),
          text: segment.displayText,
          sentenceIndex: segment.index
        };
        current.audioChunks.push(chunk);
        current.usage.tts.chars += result.usageCharacters || countChars(segment.text);
        current.usage.tts.calls += 1;
        this.player.appendChunk(chunk);
        if (!started) {
          started = true;
          current.stage = 'ready';
          current.usage.tts.ms = Math.round(performance.now() - startedAt);
          if (this.screen === 'result') this.render();
          else this.updateCropStatus();
          if (this.settings.autoRead) {
            this.pendingAutoplay = false;
            void this.player.play();
          }
        }
        current.ttsProgress = '正在合成第 ' + (i + 1) + ' / ' + segments.length + ' 句…';
        this.updateTtsProgressUI();
        this.updateUsageUI();
      }
      this.player.finishStream();
      current.ttsProgress = '';
      current.usage.tts.ms = Math.round(performance.now() - startedAt);
      this.updateTtsProgressUI();
      this.updateUsageUI();
      if (current.saved) {
        try {
          await this.store.saveAudio(current.id, current.audioChunks, {
            voiceId,
            ttsModel: model,
            usage: current.usage
          });
          this.updateReadingUsage(current.id, current.usage);
        } catch (error) {
          current.saveWarning = '语音已生成，但保存到历史失败：' + friendlyMessage(error);
          this.showToast(friendlyMessage(error), { type: 'error', duration: 4200 });
        }
      }
    } catch (error) {
      if (run !== this.runToken || isAbortError(error)) return;
      this.player.finishStream();
      current.ttsError = { code: error.code || ErrorCodes.UNKNOWN, message: friendlyMessage(error) };
      if (started) {
        // 已经播出了开头几句：保留已生成的语音，用户可以继续听或点重新生成。
        current.stage = 'ready';
        current.ttsProgress = '';
        this.refreshScanView();
      } else {
        current.stage = 'tts_error';
        this.refreshScanView();
      }
    }
  }

  updateReadingUsage(id, usage) {
    if (!this.store?.updateReadingMeta) return;
    void this.store.updateReadingMeta(id, { usage }).catch(() => {});
  }

  updateTtsProgressUI() {
    const current = this.current;
    if (!current) return;
    const el = this.view.querySelector('[data-tts-progress]');
    if (el) el.textContent = current.ttsProgress || '';
    if (this.screen === 'crop') this.updateCropStatus();
  }

  async retryOcr() {
    const current = this.current;
    if (!current) return;
    this.stopPlayer();
    const { run, signal } = this.startRun();
    current.ocrQuality = this.settings.ocrQuality;
    current.stage = 'ocr';
    current.error = null;
    current.ttsError = null;
    current.saved = false;
    this.refreshScanView();
    await this.runOcr(run, signal);
  }

  async retryTts() {
    if (this.screen === 'detail' && this.detail) {
      await this.synthesizeDetail(true);
      return;
    }
    const current = this.current;
    if (!current || !current.text) return;
    this.stopPlayer();
    const { run, signal } = this.startRun();
    current.stage = 'tts';
    current.ttsError = null;
    current.ttsProgress = '';
    this.refreshScanView();
    await this.runTts(run, signal);
  }

  updateUsageUI() {
    const current = this.current || this.detail;
    const el = this.view.querySelector('#usage-card');
    if (!el || !current) return;
    el.innerHTML = this.usageCardInner(current.usage);
  }

  usageCardInner(usage) {
    if (!usage) return '';
    const ocr = usage.ocr;
    const tts = usage.tts;
    const rows = [];
    if (ocr && (ocr.totalTokens || ocr.calls)) {
      const model = ocr.model || this.settings.ocrModel;
      const parts = [];
      if (ocr.totalTokens) parts.push((ocr.totalTokens || 0).toLocaleString('zh-CN') + ' tokens');
      if (ocr.promptTokens || ocr.completionTokens) parts.push('输入 ' + (ocr.promptTokens || 0).toLocaleString('zh-CN') + ' / 输出 ' + (ocr.completionTokens || 0).toLocaleString('zh-CN'));
      if (ocr.quality) parts.push(ocr.quality === 'hd' ? '高清 ' + (ocr.imageSide || 2000) + 'px' : '快速 ' + (ocr.imageSide || 1400) + 'px');
      if (ocr.ms) parts.push((ocr.ms / 1000).toFixed(1) + ' 秒');
      rows.push('<li><span>识字 · ' + esc(model) + '</span><strong>' + esc(parts.join(' · ') || '已完成') + '</strong></li>');
    }
    if (tts && (tts.chars || tts.calls)) {
      const parts = [];
      parts.push((tts.chars || 0).toLocaleString('zh-CN') + ' 字');
      parts.push((tts.calls || 0) + ' 次请求 / ' + (tts.segments || 0) + ' 句');
      if (tts.ms) parts.push((tts.ms / 1000).toFixed(1) + ' 秒');
      rows.push('<li><span>语音 · ' + esc(tts.model || this.settings.ttsModel) + '</span><strong>' + esc(parts.join(' · ')) + '</strong></li>');
    }
    if (rows.length === 0) return '<p class="usage-empty">还没有消耗记录。</p>';
    const calls = (ocr?.calls || 0) + (tts?.calls || 0);
    const tokens = ocr?.totalTokens || 0;
    const chars = tts?.chars || 0;
    const total = ['共 ' + calls + ' 次模型调用'];
    if (tokens) total.push(tokens.toLocaleString('zh-CN') + ' tokens');
    if (chars) total.push(chars.toLocaleString('zh-CN') + ' 字');
    return (
      '<div class="usage-head"><span>本次 AI 资源</span><em>按接口返回用量统计</em></div>' +
      '<ul class="usage-list">' + rows.join('') + '</ul>' +
      '<p class="usage-total" data-testid="usage-total">合计：' + esc(total.join(' · ')) + '</p>'
    );
  }

  // ---------------------------------------------------------------- 结果页

  renderTtsControls(current, { showOcr = true } = {}) {
    const quality = this.settings.ocrQuality || 'auto';
    const qualityChips = OCR_QUALITIES.map((item) =>
      '<button class="speed-chip' + (item.id === quality ? ' is-active' : '') + '" type="button" data-action="ocr-quality" data-quality="' + item.id + '" data-testid="ocr-quality-' + item.id + '" title="' + esc(item.hint) + '">' + esc(item.label) + '</button>'
    ).join('');
    const modelChips = TTS_MODELS.map((item) =>
      '<button class="speed-chip' + (item.id === this.settings.ttsModel ? ' is-active' : '') + '" type="button" data-action="result-tts-model" data-model="' + esc(item.id) + '" data-testid="result-tts-model-' + esc(item.id) + '" title="' + esc(item.hint) + '">' + esc(item.id.replace('speech-2.8-', '')) + '</button>'
    ).join('');
    const voiceOptions = VOICES.map((voice) =>
      '<option value="' + esc(voice.id) + '"' + (voice.id === this.settings.voiceId ? ' selected' : '') + '>' + esc(voice.label) + ' · ' + esc(voice.hint) + '</option>'
    ).join('');
    return (
      '<section class="tuning-card" data-testid="tuning-card">' +
      (showOcr ? '<div class="tuning-row"><span class="tuning-label">识字精度</span><div class="speed-chips" role="group" aria-label="识字精度">' + qualityChips + '</div></div>' : '') +
      '<div class="tuning-row"><span class="tuning-label">朗读模型</span><div class="speed-chips" role="group" aria-label="朗读模型">' + modelChips + '</div></div>' +
      '<label class="tuning-row tuning-voice"><span class="tuning-label">音色</span><select class="select-input" id="result-voice" data-testid="result-voice">' + voiceOptions + '</select></label>' +
      '<button class="btn btn-soft btn-sm tuning-resynth" data-action="result-resynth" data-testid="result-resynth">' + icon('refresh', 16) + ' 用当前设置重新生成语音</button>' +
      '<p class="tuning-note">换音色或模型会立刻重新合成；进度条、±10 秒和语速设置都会保留。</p>' +
      '</section>'
    );
  }

  renderResult() {
    const current = this.current;
    if (!current) return this.renderHome();
    const photoUrl = (current.photoUrl = this.objectUrl(current.photoBlob));
    const pillText = { ocr: '正在识字', error: '未完成', tts: '合成语音中', ready: '已完成', tts_error: '文字已识别' }[current.stage] || '';
    let body = '';
    if (current.stage === 'ocr') {
      body =
        '<div class="state-card" data-testid="ocr-loading">' +
        '<div class="spinner" aria-hidden="true"></div>' +
        '<h3>正在识别书页上的文字…</h3>' +
        '<p>先发 1400px 小图，约 2 秒；看不清会自动用高清再试。请保持网络畅通。</p>' +
        '<ol class="step-list">' +
        '<li class="done">' + icon('check', 16) + ' 校正书页为矩形</li>' +
        '<li class="active"><span class="mini-spinner"></span> 识别文字</li>' +
        '<li>按句合成语音并立即朗读</li>' +
        '</ol></div>';
    } else if (current.stage === 'error') {
      body = this.renderOcrError(current.error || { code: 'UNKNOWN', message: '识别失败，请重试。' });
    } else {
      body =
        '<article class="paper-card" data-testid="text-card">' +
        '<div class="paper-head"><span class="paper-label">' + icon('book', 16) + ' 识别文字</span><span>' + countChars(current.text) + ' 字</span></div>' +
        '<div class="ocr-text" data-testid="ocr-text">' + readingHtml(current.text) + '</div>' +
        '</article>' +
        this.renderPlayerCard(current) +
        (current.ttsError && current.stage === 'ready' ? '<p class="inline-warning" data-testid="tts-partial-warning">' + icon('alert', 15) + ' 后续语音未完成：' + esc(current.ttsError.message) + '，可点“重新生成语音”。</p>' : '') +
        this.renderTtsControls(current) +
        '<section class="usage-card" id="usage-card" data-testid="usage-card">' + this.usageCardInner(current.usage) + '</section>' +
        (current.saveWarning ? '<p class="inline-warning" data-testid="save-warning">' + icon('alert', 15) + ' ' + esc(current.saveWarning) + '</p>' : '') +
        '<div class="result-footer"><button class="btn btn-soft" data-action="result-again" data-testid="result-again">' + icon('camera', 18) + ' 再拍一页</button></div>';
    }
    return (
      '<section class="screen result" data-testid="screen-result" data-stage="' + current.stage + '">' +
      '<header class="sub-header">' +
      '<button class="icon-btn" data-action="result-back" aria-label="返回首页" data-testid="result-back">' + icon('back', 22) + '</button>' +
      '<div class="sub-title"><h2>识别结果</h2><p>' + esc(formatDateTime(current.createdAt)) + ' · 书页</p></div>' +
      '<span class="status-pill" data-result-pill data-stage="' + current.stage + '">' + pillText + '</span>' +
      '</header>' +
      '<div class="result-photo"><img src="' + photoUrl + '" alt="拉正后的书页照片" data-testid="result-photo" /></div>' +
      body +
      '</section>'
    );
  }

  renderOcrError(error) {
    const needsSettings = error.code === 'AUTH' || error.code === 'CONFIG_MISSING';
    const canRetry = error.code !== 'NO_TEXT';
    const primary = needsSettings
      ? '<button class="btn btn-primary" data-action="go-settings" data-testid="error-settings">' + icon('key', 18) + ' 去设置检查</button>'
      : canRetry
        ? '<button class="btn btn-primary" data-action="retry-ocr" data-testid="retry-ocr">' + icon('refresh', 18) + ' 重试识字</button>'
        : '';
    return (
      '<div class="state-card error-card" data-testid="ocr-error">' +
      '<span class="state-icon error">' + icon('alert', 28) + '</span>' +
      '<h3>这次没有识别成功</h3>' +
      '<p class="error-msg" data-testid="error-message">' + esc(error.message) + '</p>' +
      '<div class="state-actions">' + primary +
      '<button class="btn btn-ghost" data-action="result-again" data-testid="error-again">' + icon('camera', 18) + ' 重新拍摄</button>' +
      '</div>' +
      '<p class="state-note">识别失败时不会保存到历史记录。</p>' +
      '</div>'
    );
  }

  playerCardHtml({ title = '朗读' } = {}) {
    const speed = this.playerState.speed;
    return (
      '<div class="player-card" data-player-card data-status="ready" data-testid="player">' +
      '<div class="player-top">' +
      '<button class="play-btn" data-action="player-toggle" data-testid="player-toggle" aria-label="播放或暂停">' + icon('play', 26) + '</button>' +
      '<div class="player-meta"><strong>' + esc(title) + '</strong><small data-player-hint data-testid="player-hint">语音已就绪</small></div>' +
      '<button class="icon-btn subtle" data-action="player-restart" data-testid="player-restart" aria-label="重听">' + icon('restart', 20) + '</button>' +
      '<button class="speed-btn" data-action="player-speed" data-testid="player-speed" aria-label="调整语速" aria-expanded="false">' + formatSpeed(speed) + '</button>' +
      '</div>' +
      '<input class="seek-input" type="range" min="0" max="1000" step="100" value="0" data-player-seek data-testid="player-seek" aria-label="播放进度" />' +
      '<div class="time-row"><span data-player-current>0:00</span><span data-player-total>0:00</span></div>' +
      '<div class="player-controls">' +
      '<button class="jump-btn" data-action="player-back" data-testid="player-back" aria-label="后退 10 秒">' + icon('skipBack', 15) + '<span>10 秒</span></button>' +
      '<button class="jump-btn" data-action="player-forward" data-testid="player-forward" aria-label="前进 10 秒"><span>10 秒</span>' + icon('skipForward', 15) + '</button>' +
      '</div>' +
      '<div class="speed-panel" data-speed-panel hidden>' +
      '<div class="speed-panel-head"><span>语速（对数刻度）</span><output data-player-speed-value>' + formatSpeed(speed) + '</output></div>' +
      '<div class="speed-fine-row">' +
      '<button class="speed-fine-btn" type="button" data-action="player-speed-down" data-testid="player-speed-down" aria-label="减慢 0.05 倍">− 0.05×</button>' +
      '<button class="speed-fine-btn" type="button" data-action="player-speed-up" data-testid="player-speed-up" aria-label="加快 0.05 倍">+ 0.05×</button>' +
      '</div>' +
      '<div class="speed-slider-row">' +
      '<span class="speed-bound">' + formatSpeed(MIN_PLAYBACK_SPEED) + '</span>' +
      '<input class="range-input speed-range" type="range" min="0" max="' + SPEED_SLIDER_STEPS + '" step="1" value="' + speedToSlider(speed) + '" data-player-speed-range data-testid="player-speed-range" aria-label="对数调速，0.1 倍到 5 倍" />' +
      '<span class="speed-bound">' + formatSpeed(MAX_PLAYBACK_SPEED) + '</span>' +
      '</div>' +
      '<div class="speed-scale"><span>0.1×</span><span>0.5×</span><span>1×</span><span>2×</span><span>5×</span></div>' +
      '<div class="speed-chips" role="group" aria-label="常用语速档位">' +
      PLAYBACK_SPEEDS.map((item) => '<button class="speed-chip" type="button" data-action="player-speed-preset" data-speed="' + item + '">' + formatSpeed(item) + '</button>').join('') +
      '</div>' +
      '</div>' +
      '</div>'
    );
  }

  renderPlayerCard(current) {
    if (current.stage === 'tts') {
      return (
        '<div class="player-card is-loading" data-player-card data-status="loading" data-testid="tts-loading">' +
        '<div class="player-row"><span class="spinner small" aria-hidden="true"></span>' +
        '<div><strong>正在合成语音…</strong><small data-tts-progress>' + esc(current.ttsProgress || '马上就好，会自动开始朗读') + '</small></div></div>' +
        '</div>'
      );
    }
    if (current.stage === 'tts_error') {
      const error = current.ttsError || { code: 'UNKNOWN', message: '语音合成失败，请重试。' };
      const needsSettings = error.code === 'AUTH' || error.code === 'CONFIG_MISSING';
      return (
        '<div class="player-card is-error" data-player-card data-status="error" data-testid="tts-error">' +
        '<div class="player-row"><span class="state-icon small error">' + icon('alert', 22) + '</span>' +
        '<div><strong>语音合成失败</strong><small data-testid="tts-error-message">' + esc(error.message) + '</small></div></div>' +
        '<div class="state-actions compact">' +
        (needsSettings
          ? '<button class="btn btn-primary btn-sm" data-action="go-settings">' + icon('key', 16) + ' 去设置检查</button>'
          : '<button class="btn btn-primary btn-sm" data-action="retry-tts" data-testid="retry-tts">' + icon('refresh', 16) + ' 重试朗读</button>') +
        '</div>' +
        '<p class="state-note">' + (current.saved ? '识别文字已经保存到历史记录，可以稍后在历史里再生成语音。' : '') + '</p>' +
        '</div>'
      );
    }
    return this.playerCardHtml();
  }

  // ---------------------------------------------------------------- 历史记录

  renderHistory() {
    const entries = this.historyEntries;
    let content;
    if (this.historyError) {
      content = '<div class="state-card error-card" data-testid="history-error"><span class="state-icon error">' + icon('alert', 26) + '</span><h3>历史记录暂时打不开</h3><p class="error-msg">' + esc(this.historyError) + '</p></div>';
    } else if (entries.length === 0) {
      content =
        '<div class="empty-state" data-testid="history-empty">' +
        '<span class="empty-art">' + icon('book', 34) + '</span>' +
        '<h3>还没有读到任何书页</h3>' +
        '<p>拍下一页书，识别文字并自动朗读后，照片、文字和语音都会保存在这里。</p>' +
        '<button class="btn btn-primary" data-action="tab" data-tab="home" data-testid="empty-go-home">' + icon('camera', 18) + ' 去拍一页</button>' +
        '</div>';
    } else {
      content =
        '<div class="history-list" data-testid="history-list">' +
        entries
          .map((entry) => {
            const thumb = entry.thumbBlob
              ? '<img src="' + this.objectUrl(entry.thumbBlob) + '" alt="" />'
              : icon('book', 24);
            return (
              '<article class="history-card" data-testid="history-card" data-id="' + esc(entry.id) + '">' +
              '<button class="history-main" data-action="open-detail" data-id="' + esc(entry.id) + '">' +
              '<span class="history-thumb">' + thumb + '</span>' +
              '<span class="history-info"><strong>' + esc(entry.title || '未命名书页') + '</strong>' +
              '<small>' + esc(entry.snippet || '') + '</small>' +
              '<em>' + esc(formatDateTime(entry.createdAt)) + ' · ' + countChars(entry.text) + ' 字 · ' + (entry.hasAudio ? formatDurationLong(entry.durationMs) : '语音未生成') + '</em></span>' +
              '</button>' +
              '<button class="history-play" data-action="history-play" data-id="' + esc(entry.id) + '" data-testid="history-play" aria-label="朗读这条记录">' + icon('play', 20) + '</button>' +
              '</article>'
            );
          })
          .join('') +
        '</div>'
      ;
    }
    return (
      '<section class="screen history" data-testid="screen-history">' +
      '<header class="page-head"><div><p class="eyebrow">本机保存 · 最多 ' + HISTORY_LIMIT + ' 条</p><h2>历史记录</h2></div>' +
      (entries.length ? '<span class="count-pill" data-testid="history-count">' + entries.length + ' 条</span>' : '') +
      '</header>' +
      content +
      '</section>'
    );
  }

  async openDetail(id, { autoplay = false } = {}) {
    if (!id) return;
    this.cancelWork();
    this.stopPlayer();
    this.destroyCropView();
    this.crop = null;
    this.current = null;
    let record;
    try {
      record = await this.store.get(id);
    } catch (error) {
      this.showToast(friendlyMessage(error), { type: 'error' });
      return;
    }
    if (!record) {
      this.showToast('这条记录不存在或已被删除。', { type: 'error' });
      return;
    }
    record.error = null;
    this.detail = record;
    this.detailBusy = false;
    this.screen = 'detail';
    this.pushHistory('detail');
    this.render();
    window.scrollTo(0, 0);
    if (record.audioChunks && record.audioChunks.length > 0) {
      this.player.load(record.audioChunks, { speed: this.settings.speed });
      this.syncPlayerUI(this.player.getState());
      if (autoplay) await this.player.play();
    } else if (autoplay) {
      await this.synthesizeDetail(true);
    }
  }

  renderDetail() {
    const detail = this.detail;
    if (!detail) return this.renderHistory();
    const photoUrl = this.objectUrl(detail.photoBlob);
    const hasAudio = Array.isArray(detail.audioChunks) && detail.audioChunks.length > 0;
    const voiceLabel = VOICES.find((voice) => voice.id === detail.voiceId)?.label || detail.voiceId || '';
    const metaBits = [formatDateTime(detail.createdAt), countChars(detail.text) + ' 字'];
    if (hasAudio) metaBits.push(formatDurationLong(detail.durationMs));
    if (voiceLabel && hasAudio) metaBits.push('音色：' + voiceLabel);

    let playerSection;
    if (this.detailBusy) {
      playerSection =
        '<div class="player-card is-loading" data-player-card data-status="loading" data-testid="detail-tts-loading">' +
        '<div class="player-row"><span class="spinner small" aria-hidden="true"></span><div><strong>正在合成语音…</strong><small>完成后会自动保存并朗读</small></div></div></div>';
    } else if (hasAudio) {
      playerSection = this.playerCardHtml();
    } else {
      playerSection =
        '<div class="player-card is-empty" data-testid="no-audio">' +
        '<div class="player-row"><span class="state-icon small">' + icon('volume', 22) + '</span>' +
        '<div><strong>这条记录还没有语音</strong><small>点一下，用当前音色生成并朗读</small></div></div>' +
        '<button class="btn btn-primary" data-action="detail-synth" data-testid="detail-synth">' + icon('volume', 18) + ' 生成语音并朗读</button>' +
        '</div>';
    }

    const error = detail.error;
    const errorBanner = error
      ? '<div class="inline-error" data-testid="detail-error">' +
        '<span>' + icon('alert', 17) + ' ' + esc(error.message) + '</span>' +
        ((error.code === 'AUTH' || error.code === 'CONFIG_MISSING')
          ? '<button class="text-btn" data-action="go-settings">去设置' + icon('chevronRight', 14) + '</button>'
          : '') +
        '</div>'
      : '';

    return (
      '<section class="screen detail" data-testid="screen-detail">' +
      '<header class="sub-header">' +
      '<button class="icon-btn" data-action="detail-back" aria-label="返回历史记录" data-testid="detail-back">' + icon('back', 22) + '</button>' +
      '<div class="sub-title"><h2>历史详情</h2><p>' + esc(metaBits[0]) + '</p></div>' +
      '<span class="status-pill" data-stage="' + (hasAudio ? 'ready' : 'pending') + '">' + (hasAudio ? '可朗读' : '待生成语音') + '</span>' +
      '</header>' +
      '<div class="result-photo"><img src="' + photoUrl + '" alt="当时拍摄的书页照片" data-testid="detail-photo" /></div>' +
      '<p class="detail-meta" data-testid="detail-meta">' + esc(metaBits.join(' · ')) + '</p>' +
      errorBanner +
      playerSection +
      '<article class="paper-card" data-testid="detail-text-card">' +
      '<div class="paper-head"><span class="paper-label">' + icon('book', 16) + ' 识别文字</span><span>' + countChars(detail.text) + ' 字</span></div>' +
      '<div class="ocr-text" data-testid="detail-text">' + readingHtml(detail.text) + '</div>' +
      '</article>' +
      this.renderTtsControls(detail, { showOcr: false }) +
      '<section class="usage-card" id="usage-card" data-testid="usage-card">' + this.usageCardInner(detail.usage) + '</section>' +
      '<div class="detail-actions">' +
      '<button class="btn btn-soft" data-action="detail-resynth" data-testid="detail-resynth"' + (this.detailBusy ? ' disabled' : '') + '>' + icon('refresh', 18) + (hasAudio ? ' 用当前音色重新合成' : ' 重新生成语音') + '</button>' +
      '<button class="btn btn-danger-ghost" data-action="detail-delete" data-testid="detail-delete"' + (this.detailBusy ? ' disabled' : '') + '>' + icon('trash', 18) + ' 删除记录</button>' +
      '</div>' +
      '</section>'
    );
  }

  async synthesizeDetail(autoplay = true) {
    const detail = this.detail;
    if (!detail || this.detailBusy) return;
    const segments = readingSegments(detail.text);
    if (segments.length === 0) {
      detail.error = { code: ErrorCodes.NO_TEXT, message: '没有可朗读的文字。' };
      this.render();
      return;
    }
    this.stopPlayer();
    const { run, signal } = this.startRun();
    const model = this.settings.ttsModel;
    const voiceId = this.settings.voiceId;
    this.detailBusy = true;
    detail.error = null;
    detail.audioChunks = [];
    detail.usage = { ...(detail.usage || {}), tts: { chars: 0, calls: 0, segments: segments.length, ms: 0, model, voiceId } };
    this.player.beginStream({ speed: this.settings.speed });
    this.render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    const chunks = [];
    const startedAt = performance.now();
    let started = false;
    try {
      const client = this.makeClient();
      for (let i = 0; i < segments.length; i += 1) {
        if (run !== this.runToken) return;
        const segment = segments[i];
        const result = await client.synthesize({ text: segment.text, signal });
        if (run !== this.runToken) return;
        const chunk = {
          blob: new Blob([result.audio], { type: 'audio/mpeg' }),
          durationMs: result.durationMs,
          charCount: countChars(segment.text),
          text: segment.displayText,
          sentenceIndex: segment.index
        };
        chunks.push(chunk);
        detail.audioChunks = chunks;
        detail.usage.tts.chars += result.usageCharacters || countChars(segment.text);
        detail.usage.tts.calls += 1;
        this.player.appendChunk(chunk);
        if (!started) {
          started = true;
          this.detailBusy = false;
          detail.voiceId = voiceId;
          detail.ttsModel = model;
          detail.hasAudio = true;
          detail.durationMs = chunks.reduce((sum, item) => sum + (item.durationMs || 0), 0);
          detail.usage.tts.ms = Math.round(performance.now() - startedAt);
          this.render();
          if (autoplay) void this.player.play();
        }
        const el = this.view.querySelector('[data-testid="detail-tts-loading"] small');
        if (el) el.textContent = '正在合成第 ' + (i + 1) + ' / ' + segments.length + ' 句…';
      }
      this.player.finishStream();
      detail.usage.tts.ms = Math.round(performance.now() - startedAt);
      detail.durationMs = chunks.reduce((sum, item) => sum + (item.durationMs || 0), 0);
      let updated = null;
      try {
        updated = await this.store.saveAudio(detail.id, chunks, { voiceId, ttsModel: model, usage: detail.usage });
      } catch (error) {
        this.showToast(friendlyMessage(error), { type: 'error', duration: 4200 });
      }
      if (run !== this.runToken) return;
      this.detail = {
        ...detail,
        ...(updated || {}),
        audioChunks: chunks,
        voiceId,
        ttsModel: model,
        durationMs: chunks.reduce((sum, item) => sum + (item.durationMs || 0), 0),
        hasAudio: true,
        usage: detail.usage,
        error: null
      };
      this.detailBusy = false;
      if (this.screen === 'detail') this.render();
      this.showToast('语音已生成并保存');
    } catch (error) {
      if (run !== this.runToken || isAbortError(error)) return;
      this.player.finishStream();
      this.detailBusy = false;
      if (this.detail) {
        this.detail.audioChunks = chunks;
        this.detail.hasAudio = chunks.length > 0;
        if (chunks.length === 0) this.detail.error = { code: error.code || ErrorCodes.UNKNOWN, message: friendlyMessage(error) };
      }
      this.render();
    }
  }

  async deleteDetail() {
    const detail = this.detail;
    if (!detail) return;
    const confirmed = await this.confirmDialog({
      title: '删除这条记录？',
      message: '照片、识别文字和已保存的语音都会被删除，且无法恢复。',
      confirmText: '删除',
      danger: true
    });
    if (!confirmed) return;
    try {
      await this.store.delete(detail.id);
    } catch (error) {
      this.showToast(friendlyMessage(error), { type: 'error' });
      return;
    }
    this.stopPlayer();
    this.detail = null;
    this.showToast('已删除这条记录');
    await this.go('history');
  }

  // ---------------------------------------------------------------- 设置页

  settingFieldSettings() {
    const get = (id) => this.view.querySelector('#' + id);
    const regionValue = get('setting-region')?.value || 'cn';
    const baseUrl = regionValue === 'custom'
      ? this.settings.baseUrl
      : (REGION_OPTIONS.find((region) => region.id === regionValue)?.baseUrl || DEFAULT_BASE_URL);
    const updateUrlRaw = (get('setting-update-url')?.value || '').trim();
    const next = normalizeSettings({
      apiKey: get('setting-key')?.value || '',
      baseUrl,
      ocrModel: this.settings.ocrModel,
      ocrQuality: get('setting-ocr-quality')?.value,
      ttsModel: get('setting-tts-model')?.value,
      voiceId: get('setting-voice')?.value,
      speed: sliderToSpeed(Number(get('setting-speed')?.value)),
      autoRead: get('setting-auto-read')?.checked !== false,
      theme: get('setting-theme')?.value || this.settings.theme,
      updateManifestUrl: updateUrlRaw,
      autoUpdate: get('setting-auto-update')?.checked !== false
    });
    return { next, updateUrlRaw };
  }

  /** 只自动保存 API Key（其余选项仍由“保存设置”统一保存），失败时给出提示。 */
  autoSaveApiKey() {
    if (this.screen !== 'settings') return;
    const input = this.view.querySelector('#setting-key');
    if (!input) return;
    const apiKey = String(input.value || '').trim();
    if (apiKey === this.settings.apiKey) return;
    try {
      this.settings = saveSettings({ ...this.settings, apiKey }, this.storage);
    } catch (error) {
      this.showToast('API Key 保存失败：' + friendlyMessage(error), { type: 'error' });
      return;
    }
    if (this.screen !== 'settings') return;
    const hint = this.view.querySelector('#save-hint');
    if (hint) hint.textContent = apiKey ? 'API Key 已自动保存 · 填一次就会记住' : 'API Key 已清空';
  }

  saveSettingsFromForm() {
    const { next, updateUrlRaw } = this.settingFieldSettings();
    if (updateUrlRaw && !isValidManifestUrl(updateUrlRaw)) {
      this.setUpdateStatus('error', '更新清单地址格式无效，请填写 https:// 开头的地址。');
      this.showToast('更新清单地址格式无效，设置尚未保存。', { type: 'error' });
      return;
    }
    try {
      this.settings = saveSettings(next, this.storage);
    } catch (error) {
      this.showToast('设置保存失败：' + friendlyMessage(error), { type: 'error' });
      return;
    }
    this.applyTheme();
    this.showToast('设置已保存');
    const hint = this.view.querySelector('#save-hint');
    if (hint) hint.textContent = '已保存 · 下一次识字与朗读生效';
  }

  async testConnection() {
    const { next } = this.settingFieldSettings();
    this.autoSaveApiKey();
    if (!hasApiKey(next)) {
      this.connectionTest = { status: 'error', message: '请先填写 API Key。' };
      this.refreshConnectionStatus();
      return;
    }
    const button = this.view.querySelector('[data-testid="test-connection"]');
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="mini-spinner"></span> 正在检测…';
    }
    this.connectionTest = { status: 'testing', message: '正在连接 MiniMax…' };
    this.refreshConnectionStatus();
    try {
      const client = createMiniMaxClient({
        apiKey: next.apiKey,
        baseUrl: next.baseUrl,
        ocrModel: next.ocrModel,
        retries: 0,
        timeoutMs: { chat: 20000 }
      });
      const result = await client.testConnection();
      this.connectionTest = {
        status: 'success',
        message: '连接正常（' + result.model + '，' + (result.latencyMs / 1000).toFixed(1) + ' 秒）'
      };
    } catch (error) {
      this.connectionTest = { status: 'error', message: friendlyMessage(error) };
    }
    if (this.screen !== 'settings') return;
    const buttonAfter = this.view.querySelector('[data-testid="test-connection"]');
    if (buttonAfter) {
      buttonAfter.disabled = false;
      buttonAfter.innerHTML = icon('wifi', 16) + ' 检测连接';
    }
    this.refreshConnectionStatus();
  }

  refreshConnectionStatus() {
    const el = this.view.querySelector('#connection-status');
    if (!el) return;
    const { status, message } = this.connectionTest;
    el.className = 'connection-status ' + status;
    el.dataset.status = status;
    if (status === 'testing') el.innerHTML = '<span class="mini-spinner"></span>' + esc(message);
    else if (status === 'success') el.innerHTML = icon('check', 16) + esc(message);
    else if (status === 'error') el.innerHTML = icon('alert', 16) + esc(message);
    else el.textContent = message;
  }

  async clearHistory() {
    const confirmed = await this.confirmDialog({
      title: '清空全部历史记录？',
      message: '所有照片、识别文字和已保存的语音都会被删除，且无法恢复。',
      confirmText: '全部清空',
      danger: true
    });
    if (!confirmed) return;
    try {
      await this.store.clear();
    } catch (error) {
      this.showToast(friendlyMessage(error), { type: 'error' });
      return;
    }
    this.stopPlayer();
    this.historyEntries = [];
    await this.loadStats();
    this.showToast('历史记录已清空');
    this.render();
  }

  renderSettings() {
    const settings = this.settings;
    const regionId = regionIdForBaseUrl(settings.baseUrl);
    const regionOptions =
      REGION_OPTIONS.map((region) => '<option value="' + region.id + '"' + (region.id === regionId ? ' selected' : '') + '>' + esc(region.label) + '（' + esc(region.hint) + '）</option>').join('') +
      (regionId === null ? '<option value="custom" selected>自定义地址（' + esc(settings.baseUrl) + '）</option>' : '');
    const voiceOptions = VOICES.map((voice) => '<option value="' + esc(voice.id) + '"' + (voice.id === settings.voiceId ? ' selected' : '') + '>' + esc(voice.label) + ' · ' + esc(voice.hint) + '</option>').join('');
    const ttsOptions = TTS_MODELS.map((model) => '<option value="' + esc(model.id) + '"' + (model.id === settings.ttsModel ? ' selected' : '') + '>' + esc(model.label) + ' · ' + esc(model.hint) + '</option>').join('');
    const ocrQualityOptions = OCR_QUALITIES.map((item) => '<option value="' + item.id + '"' + (item.id === settings.ocrQuality ? ' selected' : '') + '>' + esc(item.label) + ' · ' + esc(item.hint) + '</option>').join('');
    const themeOptions = THEMES.map((item) => '<option value="' + item.id + '"' + (item.id === settings.theme ? ' selected' : '') + '>' + esc(item.label) + '</option>').join('');

    const updateFields = this.isNative
      ? '<label class="field-label" for="setting-update-url">更新清单地址（可选）</label>' +
        '<input class="text-input" id="setting-update-url" data-testid="setting-update-url" type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://…/latest.json" value="' + esc(settings.updateManifestUrl) + '" />' +
        '<label class="switch-row compact" for="setting-auto-update"><span><strong>启动时自动检查更新</strong><small>下载完成后，下次启动或切回应用时生效；失败自动回滚</small></span><input type="checkbox" id="setting-auto-update" data-testid="setting-auto-update"' + (settings.autoUpdate ? ' checked' : '') + ' /><span class="switch" aria-hidden="true"></span></label>'
      : '<p class="muted-text">当前是网页版：部署新版本后，刷新页面即可自动获取最新版，无需重新安装；安卓 APK 安装后则通过更新清单接收热更新包。</p>';

    return (
      '<section class="screen settings" data-testid="screen-settings">' +
      '<header class="page-head"><div><p class="eyebrow">接口、朗读与本地数据</p><h2>设置</h2></div>' +
      '<button class="btn btn-primary btn-sm" data-action="save-settings" data-testid="save-settings">' + icon('check', 16) + ' 保存设置</button></header>' +
      '<p class="save-hint" id="save-hint">API Key 填完会自动记住；其他选项改后点右上角“保存设置”</p>' +

      '<section class="settings-card">' +
      '<div class="card-title">' + icon('key', 19) + '<h3>MiniMax 接口</h3></div>' +
      '<label class="field-label" for="setting-key">API Key</label>' +
      '<div class="key-field">' +
      '<input class="text-input" id="setting-key" data-testid="setting-key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="粘贴 MiniMax API Key（sk-…）" value="' + esc(settings.apiKey) + '" />' +
      '<button class="key-eye" type="button" data-action="toggle-key" aria-label="显示 API Key" data-testid="toggle-key">' + icon('eye', 20) + '</button>' +
      '</div>' +
      '<p class="field-help">' + icon('shield', 14) + ' Key 填一次会自动保存在这台设备上，以后不用再填；不会写进安装包，也不会发给我们自己的服务器；识字与朗读请求会直接发送给 MiniMax。公用手机请勿保存 Key。</p>' +
      '<label class="field-label" for="setting-region">接口区域</label>' +
      '<select class="select-input" id="setting-region" data-testid="setting-region">' + regionOptions + '</select>' +
      '<p class="field-help">国内站账号选“国内站”，国际站账号选“国际站”。选错会提示 API Key 无效。</p>' +
      '<div class="static-row"><div><strong>识字模型</strong><small>MiniMax-M3 · 已关闭思考模式，保证只返回书页文字</small></div><span class="version-tag">已固定</span></div>' +
      '<label class="field-label" for="setting-ocr-quality">识字图片精度</label>' +
      '<select class="select-input" id="setting-ocr-quality" data-testid="setting-ocr-quality">' + ocrQualityOptions + '</select>' +
      '<p class="field-help">默认“自动”：先发 1400px 小图快速识别，遇到看不清或字数异常时自动改用 2000px 高清重试。</p>' +
      '<div class="test-row">' +
      '<button class="btn btn-soft btn-sm" data-action="test-connection" data-testid="test-connection">' + icon('wifi', 16) + ' 检测连接</button>' +
      '<span class="connection-status ' + this.connectionTest.status + '" id="connection-status" data-testid="connection-status" data-status="' + this.connectionTest.status + '">' + esc(this.connectionTest.message || '保存前也可以先检测当前填写的 Key') + '</span>' +
      '</div>' +
      '</section>' +

      '<section class="settings-card">' +
      '<div class="card-title">' + icon('volume', 19) + '<h3>朗读</h3></div>' +
      '<label class="field-label" for="setting-voice">朗读音色</label>' +
      '<select class="select-input" id="setting-voice" data-testid="setting-voice">' + voiceOptions + '</select>' +
      '<label class="field-label" for="setting-tts-model">语音模型</label>' +
      '<select class="select-input" id="setting-tts-model" data-testid="setting-tts-model">' + ttsOptions + '</select>' +
      '<label class="field-label" for="setting-speed">播放语速 <output id="speed-value" data-testid="speed-value">' + formatSpeed(settings.speed) + '</output></label>' +
      '<div class="speed-fine-row">' +
      '<button class="speed-fine-btn" type="button" data-action="setting-speed-down" data-testid="setting-speed-down">− 0.05×</button>' +
      '<button class="speed-fine-btn" type="button" data-action="setting-speed-up" data-testid="setting-speed-up">+ 0.05×</button>' +
      '</div>' +
      '<div class="speed-slider-row">' +
      '<span class="speed-bound">' + formatSpeed(MIN_PLAYBACK_SPEED) + '</span>' +
      '<input class="range-input speed-range" id="setting-speed" data-testid="setting-speed" type="range" min="0" max="' + SPEED_SLIDER_STEPS + '" step="1" value="' + speedToSlider(settings.speed) + '" />' +
      '<span class="speed-bound">' + formatSpeed(MAX_PLAYBACK_SPEED) + '</span>' +
      '</div>' +
      '<div class="speed-scale"><span>0.1×</span><span>0.5×</span><span>1×</span><span>2×</span><span>5×</span></div>' +
      '<div class="speed-chips" data-setting-speed-chips role="group" aria-label="常用语速档位">' +
      PLAYBACK_SPEEDS.map((item) => '<button class="speed-chip' + (Math.abs(item - settings.speed) < 0.005 ? ' is-active' : '') + '" type="button" data-action="setting-speed-preset" data-speed="' + item + '">' + formatSpeed(item) + '</button>').join('') +
      '</div>' +
      '<label class="switch-row" for="setting-auto-read"><span><strong>识别后自动朗读</strong><small>关闭后先显示文字，点播放键才开始读</small></span><input type="checkbox" id="setting-auto-read" data-testid="setting-auto-read"' + (settings.autoRead ? ' checked' : '') + ' /><span class="switch" aria-hidden="true"></span></label>' +
      '</section>' +

      '<section class="settings-card">' +
      '<div class="card-title">' + icon('sun', 19) + '<h3>外观</h3></div>' +
      '<label class="field-label" for="setting-theme">主题</label>' +
      '<select class="select-input" id="setting-theme" data-testid="setting-theme">' + themeOptions + '</select>' +
      '<p class="field-help">“跟随系统”会随手机的深色 / 浅色模式自动切换；“浅色”“深色”则固定不变。首页右上角的主题按钮也能快速切换。</p>' +
      '</section>' +

      '<section class="settings-card" data-testid="update-section">' +
      '<div class="card-title">' + icon('update', 19) + '<h3>应用更新</h3><span class="version-tag">v' + esc(APP_VERSION) + '</span></div>' +
      '<p class="muted-text">常规的界面、提示词与功能更新通过热更新包下发，不需要重装 APK；只有新增原生权限、原生插件或签名变化时，才需要安装新 APK。更新失败会自动回滚到上一个可用版本。</p>' +
      updateFields +
      '<div class="update-row">' +
      '<button class="btn btn-soft btn-sm" data-action="check-update" data-testid="check-update">' + icon('refresh', 16) + ' 检查更新</button>' +
      '<span class="connection-status ' + this.updateStatus.status + '" data-testid="update-status" data-status="' + this.updateStatus.status + '">' + esc(this.updateStatus.message || (this.isNative ? '尚未检查更新' : '网页版会在刷新后使用最新版本')) + '</span>' +
      '</div>' +
      '</section>' +

      '<section class="settings-card">' +
      '<div class="card-title">' + icon('shield', 19) + '<h3>数据与隐私</h3></div>' +
      '<p class="stats-line" data-testid="stats-line">历史记录 ' + this.stats.count + ' 条 · 约 ' + formatBytes(this.stats.bytes) + '（最多保留 ' + HISTORY_LIMIT + ' 条）</p>' +
      '<p class="muted-text">照片、识别文字和语音都保存在本机（IndexedDB / WebView 本地存储）。卸载应用或清除应用数据会一并删除，不会同步到其他设备。识别时裁剪后的照片会发送给 MiniMax；MiniMax API Key 保存在本机设置中。</p>' +
      '<button class="btn btn-danger-ghost btn-sm" data-action="clear-history" data-testid="clear-history">' + icon('trash', 16) + ' 清空历史记录</button>' +
      '</section>' +

      '<section class="settings-card">' +
      '<div class="card-title">' + icon('book', 19) + '<h3>使用说明</h3></div>' +
      '<ol class="how-list">' +
      '<li><strong>准备：</strong>到 MiniMax 开放平台创建 API Key，填入上方并保存；点“检测连接”确认可用。</li>' +
      '<li><strong>拍摄：</strong>点“拍照识字”或“从相册选图”，建议一次拍全整页、光线均匀、尽量正对书页。</li>' +
      '<li><strong>拉正：</strong>拖动四个圆点到书页的四个角，斜拍的书页会被拉正成矩形。</li>' +
      '<li><strong>识字与朗读：</strong>点“识别文字”，等待约 3–10 秒；文字出现后会自动合成并朗读，可暂停、重听和切换语速。</li>' +
      '<li><strong>历史：</strong>每次成功的识字都会连同照片、文字与语音保存在“历史”里，随时可以再听。</li>' +
      '</ol>' +
      '</section>' +
      '<p class="settings-foot">拍读 v' + esc(APP_VERSION) + ' · 个人自用版 · 识字与语音由 MiniMax 提供</p>' +
      '</section>'
    );
  }

  // ---------------------------------------------------------------- 更新

  handleUpdaterEvent(event) {
    if (event.type === 'downloaded-next') {
      this.pendingUpdate = event;
      this.updateStatus = { status: 'success', message: '新版本 v' + event.version + ' 已下载，下次启动或切回应用时自动生效。' };
      this.showToast('新版本 v' + event.version + ' 已准备好，下次启动时生效', { duration: 3600 });
      this.refreshUpdateStatus();
    } else if (event.type === 'auto-check-failed') {
      this.updateStatus = { status: 'error', message: '自动检查更新失败：' + event.message };
      this.refreshUpdateStatus();
    }
  }

  setUpdateStatus(status, message) {
    this.updateStatus = { status, message };
    this.refreshUpdateStatus();
  }

  refreshUpdateStatus() {
    const el = this.view.querySelector('[data-testid="update-status"]');
    if (!el) return;
    const { status, message } = this.updateStatus;
    el.className = 'connection-status ' + status;
    el.dataset.status = status;
    if (status === 'checking') el.innerHTML = '<span class="mini-spinner"></span>' + esc(message);
    else if (status === 'success') el.innerHTML = icon('check', 16) + esc(message);
    else if (status === 'error') el.innerHTML = icon('alert', 16) + esc(message);
    else el.textContent = message;
  }

  async checkForUpdate() {
    if (!this.isNative) {
      this.setUpdateStatus('info', '网页版：部署新版本后刷新页面即可获取最新版；无需重新安装。');
      return;
    }
    const manifestUrl = this.settings.updateManifestUrl;
    if (!isValidManifestUrl(manifestUrl)) {
      this.setUpdateStatus('error', '请先填写有效的更新清单地址并保存设置。');
      return;
    }
    this.setUpdateStatus('checking', '正在检查更新…');
    try {
      const result = await this.updater.checkAndDownload();
      if (result.status === 'unavailable') {
        this.setUpdateStatus('error', '当前安装包不支持热更新，请安装新版 APK。');
        return;
      }
      if (result.status === 'unconfigured') {
        this.setUpdateStatus('error', '请先填写有效的更新清单地址并保存设置。');
        return;
      }
      if (result.status === 'up-to-date') {
        this.setUpdateStatus('success', '已是最新版本（v' + (result.current || APP_VERSION) + '）。');
        return;
      }
      if (result.status === 'downloaded') {
        const manifest = result.manifest;
        this.updateStatus = { status: 'success', message: '已下载新版本 v' + manifest.version + '。' };
        this.refreshUpdateStatus();
        const confirmed = await this.confirmDialog({
          title: '发现新版本 v' + manifest.version,
          message: (manifest.notes ? manifest.notes + '\n\n' : '') + '更新包已下载完成。立即重启应用生效，或下次启动时自动生效。',
          confirmText: '立即重启生效',
          cancelText: '下次启动生效'
        });
        if (confirmed) {
          await this.updater.applyNow(result.bundle);
        } else {
          await this.updater.applyNext(result.bundle);
          this.pendingUpdate = { version: manifest.version };
          this.setUpdateStatus('success', '新版本 v' + manifest.version + ' 将在下次启动时生效。');
        }
      }
    } catch (error) {
      this.setUpdateStatus('error', friendlyMessage(error));
    }
  }

  // ---------------------------------------------------------------- 播放器同步

  onPlayerState(state) {
    this.playerState = state;
    this.syncPlayerUI(state);
    if (this.screen === 'crop') this.updateCropStatus();
  }

  syncPlayerUI(state) {
    const scope = this.view.querySelector('[data-player-card][data-testid="player"]');
    if (!scope) return;
    const totalMs = state.totalMs || 0;
    const pct = totalMs > 0 ? Math.max(0, Math.min(100, (state.currentTimeMs / totalMs) * 100)) : 0;
    const seek = scope.querySelector('[data-player-seek]');
    if (seek) {
      seek.max = String(Math.max(1, Math.round(totalMs)));
      if (!this.seeking) seek.value = String(Math.round(state.currentTimeMs));
      seek.style.setProperty('--seek-pct', pct.toFixed(2) + '%');
      seek.disabled = !state.canSeek;
      seek.setAttribute('aria-valuetext', formatTime(state.currentTimeMs) + ' / ' + formatTime(totalMs));
    }
    const currentEl = scope.querySelector('[data-player-current]');
    if (currentEl && !this.seeking) currentEl.textContent = formatTime(state.currentTimeMs);
    const totalEl = scope.querySelector('[data-player-total]');
    if (totalEl) totalEl.textContent = formatTime(totalMs);
    const speedEl = scope.querySelector('[data-action="player-speed"]');
    if (speedEl) {
      speedEl.textContent = formatSpeed(state.speed);
      speedEl.setAttribute('aria-expanded', this.speedPanelOpen ? 'true' : 'false');
      speedEl.classList.toggle('is-open', this.speedPanelOpen);
    }
    const speedPanel = scope.querySelector('[data-speed-panel]');
    if (speedPanel) speedPanel.hidden = !this.speedPanelOpen;
    const speedRange = scope.querySelector('[data-player-speed-range]');
    if (speedRange && !this.speedDragging) speedRange.value = String(speedToSlider(state.speed));
    const speedValue = scope.querySelector('[data-player-speed-value]');
    if (speedValue) speedValue.textContent = formatSpeed(state.speed);
    for (const chip of scope.querySelectorAll('.speed-chip')) {
      chip.classList.toggle('is-active', Math.abs(Number(chip.dataset.speed) - state.speed) < 0.005);
    }
    const backBtn = scope.querySelector('[data-action="player-back"]');
    if (backBtn) backBtn.disabled = !state.canSeek;
    const forwardBtn = scope.querySelector('[data-action="player-forward"]');
    if (forwardBtn) forwardBtn.disabled = !state.canSeek;

    const toggle = scope.querySelector('[data-action="player-toggle"]');
    if (toggle) {
      const busy = state.status === 'loading';
      toggle.disabled = busy;
      toggle.classList.toggle('is-playing', state.status === 'playing');
      toggle.setAttribute('aria-label', state.status === 'playing' ? '暂停朗读' : '播放朗读');
      toggle.innerHTML = busy ? '<span class="spinner small light"></span>' : icon(state.status === 'playing' ? 'pause' : 'play', 26);
    }

    const hint = scope.querySelector('[data-player-hint]');
    if (hint) {
      let text;
      if (state.status === 'loading') text = '正在继续朗读…';
      else if (state.status === 'buffering') text = '正在等下一句合成…';
      else if (state.status === 'blocked') text = '浏览器阻止了自动播放，点一下播放键开始朗读';
      else if (state.status === 'error') text = state.error || '播放失败，请点重听';
      else if (state.status === 'playing') text = state.generating ? '正在朗读 · 后续语音合成中' : '正在朗读';
      else if (state.status === 'paused') text = '已暂停';
      else if (state.status === 'ended') text = '朗读完毕，可点重听';
      else if (state.generating) text = this.settings.autoRead ? '第一句已就绪，点播放键开始朗读' : '点播放键开始朗读';
      else if (this.settings.autoRead) text = '已准备好，点播放键开始朗读';
      else text = '点播放键开始朗读';
      hint.textContent = text;
      hint.dataset.status = state.status;
    }
    scope.dataset.status = state.status;
    this.syncTextHighlight(state);
  }

  /** 正在朗读的句子在正文里高亮（与朗读分片一一对应）。 */
  syncTextHighlight(state) {
    const container = this.view.querySelector('.ocr-text');
    if (!container) return;
    const active = state && state.activeSentenceIndex != null ? String(state.activeSentenceIndex) : null;
    for (const span of container.querySelectorAll('.sentence')) {
      span.classList.toggle('is-active', active != null && span.dataset.sentence === active);
    }
  }

  // ---------------------------------------------------------------- 通用 UI

  showToast(message, { type = 'info', duration = 2600 } = {}) {
    if (!this.toastEl) return;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastEl.textContent = message;
    this.toastEl.className = 'toast show ' + type;
    this.toastTimer = setTimeout(() => {
      this.toastEl.className = 'toast ' + type;
    }, duration);
  }

  confirmDialog({ title, message, confirmText = '确定', cancelText = '取消', danger = false }) {
    return new Promise((resolve) => {
      if (!this.overlayRoot) {
        resolve(false);
        return;
      }
      this.modalOpen = true;
      this.overlayRoot.innerHTML =
        '<div class="modal-backdrop" data-testid="modal">' +
        '<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title">' +
        '<h3 id="modal-title">' + esc(title) + '</h3>' +
        '<p>' + esc(message).replace(/\n/g, '<br>') + '</p>' +
        '<div class="modal-actions">' +
        '<button class="btn btn-ghost" type="button" data-modal="cancel" data-testid="modal-cancel">' + esc(cancelText) + '</button>' +
        '<button class="btn ' + (danger ? 'btn-danger' : 'btn-primary') + '" type="button" data-modal="confirm" data-testid="modal-confirm">' + esc(confirmText) + '</button>' +
        '</div></div></div>';
      const cleanup = (value) => {
        this.modalOpen = false;
        this.overlayRoot.innerHTML = '';
        document.removeEventListener('keydown', onKey);
        resolve(value);
      };
      const onKey = (event) => {
        if (event.key === 'Escape') cleanup(false);
      };
      this.overlayRoot.querySelector('[data-modal="cancel"]').addEventListener('click', () => cleanup(false));
      this.overlayRoot.querySelector('[data-modal="confirm"]').addEventListener('click', () => cleanup(true));
      this.overlayRoot.querySelector('.modal-backdrop').addEventListener('click', (event) => {
        if (event.target === event.currentTarget) cleanup(false);
      });
      document.addEventListener('keydown', onKey);
      this.overlayRoot.querySelector('[data-modal="confirm"]')?.focus();
    });
  }
}

window.__photoReaderApp = new PhotoReaderApp();
