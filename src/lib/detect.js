import { isConvexQuad } from './warp.js';

/**
 * 在纯像素数据上寻找最像“书页 / 展板”的大块四边形（纯函数，便于单测）。
 * 思路：取四周边缘的亮度中位数作为背景，分别尝试“比背景亮”和“比背景暗”的连通块，
 * 选面积大、接近矩形、没有铺满整张图的那一块，再用四个方向极值点估算四角。
 *
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 像素
 * @param {number} width
 * @param {number} height
 * @returns {{x:number,y:number}[]|null} 顺序：左上、右上、右下、左下（输入图像像素坐标）
 */
export function detectQuadFromRgba(data, width, height) {
  if (!data || width < 8 || height < 8) return null;
  const total = width * height;
  const luma = new Uint8Array(total);
  const border = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const value = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      luma[y * width + x] = value;
      if (x < 2 || y < 2 || x >= width - 2 || y >= height - 2) border.push(value);
    }
  }
  border.sort((a, b) => a - b);
  const background = border[Math.floor(border.length / 2)] ?? 128;

  let best = null;
  for (const mode of ['bright', 'dark']) {
    const threshold = mode === 'bright' ? Math.max(background + 26, 120) : Math.min(background - 26, 70);
    const mask = new Uint8Array(total);
    for (let i = 0; i < total; i += 1) {
      mask[i] = mode === 'bright' ? (luma[i] > threshold ? 1 : 0) : luma[i] < threshold ? 1 : 0;
    }
    const component = largestComponent(mask, width, height);
    if (!component || component.count < total * 0.12) continue;
    const quad = estimateQuad(component.pixels, width, height);
    if (!quad) continue;
    const quadArea = polygonArea(quad);
    const imageArea = width * height;
    const areaRatio = quadArea / imageArea;
    if (areaRatio < 0.16 || areaRatio > 0.94) continue;
    const rectFill = component.count / quadArea;
    if (rectFill < 0.62) continue;
    const score = component.count * (0.6 + rectFill) - (areaRatio > 0.88 ? imageArea * 0.2 : 0);
    if (!best || score > best.score) best = { score, quad };
  }
  return best ? best.quad.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })) : null;
}

function largestComponent(mask, width, height) {
  const total = width * height;
  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  let best = null;
  for (let start = 0; start < total; start += 1) {
    if (!mask[start] || visited[start]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    visited[start] = 1;
    const pixels = [];
    let touches = 0;
    while (head < tail) {
      const current = queue[head++];
      pixels.push(current);
      const x = current % width;
      const y = (current / width) | 0;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touches += 1;
      if (x > 0) visit(current - 1);
      if (x < width - 1) visit(current + 1);
      if (y > 0) visit(current - width);
      if (y < height - 1) visit(current + width);
    }
    function visit(next) {
      if (mask[next] && !visited[next]) {
        visited[next] = 1;
        queue[tail++] = next;
      }
    }
    if (!best || pixels.length > best.count) best = { count: pixels.length, pixels, touches };
  }
  return best;
}

function estimateQuad(pixels, width, height) {
  let tl = null;
  let tr = null;
  let br = null;
  let bl = null;
  let minSum = Infinity;
  let maxSum = -Infinity;
  let minDiff = Infinity;
  let maxDiff = -Infinity;
  for (const index of pixels) {
    const x = index % width;
    const y = (index / width) | 0;
    const sum = x + y;
    const diff = x - y;
    if (sum < minSum) { minSum = sum; tl = { x, y }; }
    if (sum > maxSum) { maxSum = sum; br = { x, y }; }
    if (diff > maxDiff) { maxDiff = diff; tr = { x, y }; }
    if (diff < minDiff) { minDiff = diff; bl = { x, y }; }
  }
  const quad = [tl, tr, br, bl];
  if (quad.some((p) => !p)) return null;
  // 向内收 1 像素，避免把背景边缘一起框进来。
  const cx = quad.reduce((sum, p) => sum + p.x, 0) / 4;
  const cy = quad.reduce((sum, p) => sum + p.y, 0) / 4;
  const inset = quad.map((p) => ({ x: p.x + (cx - p.x) * 0.004, y: p.y + (cy - p.y) * 0.004 }));
  return isConvexQuad(inset, 8) ? inset : null;
}

export function polygonArea(quad) {
  let area = 0;
  for (let i = 0; i < quad.length; i += 1) {
    const a = quad[i];
    const b = quad[(i + 1) % quad.length];
    area += a.x * b.y - b.x * a.y;
  }
  return Math.abs(area) / 2;
}

/** 在画布上自动找书页 / 展板边框；找不到时返回 null（调用方使用默认四角）。 */
export function detectDocumentQuad(sourceCanvas, maxSide = 220) {
  if (!sourceCanvas || typeof document === 'undefined') return null;
  const scale = Math.min(1, maxSide / Math.max(sourceCanvas.width, sourceCanvas.height));
  const width = Math.max(8, Math.round(sourceCanvas.width * scale));
  const height = Math.max(8, Math.round(sourceCanvas.height * scale));
  const small = document.createElement('canvas');
  small.width = width;
  small.height = height;
  const ctx = small.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, width, height);
  let imageData;
  try {
    imageData = ctx.getImageData(0, 0, width, height).data;
  } catch {
    return null;
  }
  const quad = detectQuadFromRgba(imageData, width, height);
  if (!quad) return null;
  return quad.map((p) => ({
    x: Math.round((p.x / width) * sourceCanvas.width),
    y: Math.round((p.y / height) * sourceCanvas.height)
  }));
}
