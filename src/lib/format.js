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

/** 循环切换语速：0.75 → 1.0 → 1.25 → 1.5 → 2.0 → 0.75。 */
export const PLAYBACK_SPEEDS = Object.freeze([0.75, 1.0, 1.25, 1.5, 2.0]);

export function nextPlaybackSpeed(current) {
  const nearly = (a, b) => Math.abs(a - b) < 0.011;
  const index = PLAYBACK_SPEEDS.findIndex((speed) => nearly(speed, current));
  if (index === -1) return 1.0;
  return PLAYBACK_SPEEDS[(index + 1) % PLAYBACK_SPEEDS.length];
}

export function formatSpeed(speed) {
  return (Math.round(speed * 100) / 100).toFixed(2).replace(/\.?0+$/, '') + '×';
}
