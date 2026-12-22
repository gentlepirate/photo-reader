/** 通用格式化工具。 */

export function formatTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes + ':' + String(seconds).padStart(2, '0');
}

export function formatDurationLong(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return '语音未生成';
  const totalSeconds = Math.round(ms / 1000);
  if (totalSeconds < 60) return totalSeconds + ' 秒';
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return minutes + ' 分 ' + String(seconds).padStart(2, '0') + ' 秒';
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) return Math.max(1, Math.round(bytes / 1024)) + ' KB';
  return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

export function formatDateTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const hm = pad(date.getHours()) + ':' + pad(date.getMinutes());
  const sameDay = date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  if (sameDay) return '今天 ' + hm;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (date.getFullYear() === yesterday.getFullYear() && date.getMonth() === yesterday.getMonth() && date.getDate() === yesterday.getDate()) {
    return '昨天 ' + hm;
  }
  const md = pad(date.getMonth() + 1) + '月' + pad(date.getDate()) + '日 ' + hm;
  return date.getFullYear() === now.getFullYear() ? md : date.getFullYear() + '年' + md;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** 语速范围：朗读播放支持 0.1×–5× 无级调速，也提供常用档位快速选择。 */
export const MIN_PLAYBACK_SPEED = 0.1;
export const MAX_PLAYBACK_SPEED = 5;
export const PLAYBACK_SPEED_STEP = 0.01;
/** 微调按钮每次调整的倍速。 */
export const FINE_SPEED_STEP = 0.05;
/** 对数滑块的刻度总数（0…1000），拖动时约每格 0.4%。 */
export const SPEED_SLIDER_STEPS = 1000;

/** 常用语速档位：比旧版 9 档更细，慢读、原速与快速浏览之间都有过渡档。 */
export const PLAYBACK_SPEEDS = Object.freeze([
  0.5, 0.6, 0.7, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0
]);

/** 把任意输入校正到 0.1–5 之间，保留两位小数；非数字回退到 1.0。 */
export function clampPlaybackSpeed(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 1.0;
  const clamped = Math.min(MAX_PLAYBACK_SPEED, Math.max(MIN_PLAYBACK_SPEED, number));
  return Math.round(clamped * 100) / 100;
}

export function nextPlaybackSpeed(current) {
  const nearly = (a, b) => Math.abs(a - b) < 0.011;
  const index = PLAYBACK_SPEEDS.findIndex((speed) => nearly(speed, current));
  if (index === -1) {
    return PLAYBACK_SPEEDS.find((speed) => speed > current + 0.011) ?? PLAYBACK_SPEEDS[0];
  }
  return PLAYBACK_SPEEDS[(index + 1) % PLAYBACK_SPEEDS.length];
}

/**
 * 语速 → 对数滑块刻度（0…1000）。
 * 拖动条用对数坐标：0.1× 到 1× 和 1× 到 5× 在条上占同样长度，
 * 低速区间每一格的变化更小，方便细调。
 */
export function speedToSlider(speed) {
  const value = clampPlaybackSpeed(speed);
  const ratio = Math.log(value / MIN_PLAYBACK_SPEED) / Math.log(MAX_PLAYBACK_SPEED / MIN_PLAYBACK_SPEED);
  return Math.round(Math.min(1, Math.max(0, ratio)) * SPEED_SLIDER_STEPS);
}

/** 对数滑块刻度 → 语速（保留两位小数）。 */
export function sliderToSpeed(position) {
  const number = Number(position);
  if (!Number.isFinite(number)) return 1.0;
  const ratio = Math.min(1, Math.max(0, number / SPEED_SLIDER_STEPS));
  const raw = MIN_PLAYBACK_SPEED * Math.pow(MAX_PLAYBACK_SPEED / MIN_PLAYBACK_SPEED, ratio);
  return clampPlaybackSpeed(raw);
}

/** 微调语速：在当前值上加减 step（默认 0.05×），结果仍限制在 0.1–5。 */
export function stepSpeed(current, delta = FINE_SPEED_STEP) {
  const base = clampPlaybackSpeed(current);
  const deltaNumber = Number(delta);
  if (!Number.isFinite(deltaNumber)) return base;
  return clampPlaybackSpeed(base + deltaNumber);
}

export function formatSpeed(speed) {
  return (Math.round(speed * 100) / 100).toFixed(2).replace(/\.?0+$/, '') + '×';
}
