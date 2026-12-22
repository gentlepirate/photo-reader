import { AppError, ErrorCodes } from './errors.js';

/**
 * 计算把四边形 from 映射到四边形 to 的透视变换（单应矩阵）。
 * 返回 8 个系数 [a,b,c,d,e,f,g,h]，满足：
 *   u = (a*x + b*y + c) / (g*x + h*y + 1)
 *   v = (d*x + e*y + f) / (g*x + h*y + 1)
 * 点的顺序约定为：左上、右上、右下、左下。
 *
 * @param {{x:number,y:number}[]} from
 * @param {{x:number,y:number}[]} to
 * @returns {number[]}
 */
export function solveHomography(from, to) {
  if (!Array.isArray(from) || !Array.isArray(to) || from.length !== 4 || to.length !== 4) {
    throw new AppError(ErrorCodes.INVALID_CROP, '裁剪区域无效，请重新调整四角。');
  }
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i += 1) {
    const { x, y } = from[i];
    const { x: u, y: v } = to[i];
    if (![x, y, u, v].every(Number.isFinite)) {
      throw new AppError(ErrorCodes.INVALID_CROP, '裁剪区域无效，请重新调整四角。');
    }
    A.push([x, y, 1, 0, 0, 0, -x * u, -y * u]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -x * v, -y * v]);
    b.push(v);
  }
  // 高斯消元（列主元）
  for (let col = 0; col < 8; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < 8; row += 1) {
      if (Math.abs(A[row][col]) > Math.abs(A[pivot][col])) pivot = row;
    }
    if (Math.abs(A[pivot][col]) < 1e-10) {
      throw new AppError(ErrorCodes.INVALID_CROP, '四个角的位置无法构成有效矩形，请重新调整。');
    }
    if (pivot !== col) {
      [A[pivot], A[col]] = [A[col], A[pivot]];
      [b[pivot], b[col]] = [b[col], b[pivot]];
    }
    const divisor = A[col][col];
    for (let j = col; j < 8; j += 1) A[col][j] /= divisor;
    b[col] /= divisor;
    for (let row = 0; row < 8; row += 1) {
      if (row === col) continue;
      const factor = A[row][col];
      if (factor === 0) continue;
      for (let j = col; j < 8; j += 1) A[row][j] -= factor * A[col][j];
      b[row] -= factor * b[col];
    }
  }
  return b;
}

/** 应用 8 系数透视变换；分母接近 0 时返回 null。 */
export function applyHomography(h, x, y) {
  const denominator = h[6] * x + h[7] * y + 1;
  if (Math.abs(denominator) < 1e-12) return null;
  return {
    x: (h[0] * x + h[1] * y + h[2]) / denominator,
    y: (h[3] * x + h[4] * y + h[5]) / denominator
  };
}

export function distance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** 四边形默认位置：按比例内缩的矩形（顺序：左上、右上、右下、左下）。 */
export function defaultQuad(width, height, insetRatio = 0.055) {
  const dx = Math.round(width * insetRatio);
  const dy = Math.round(height * insetRatio);
  return [
    { x: dx, y: dy },
    { x: width - dx, y: dy },
    { x: width - dx, y: height - dy },
    { x: dx, y: height - dy }
  ];
}

export function clampPoint(point, width, height) {
  return {
    x: Math.min(Math.max(point.x, 0), Math.max(0, width - 1)),
    y: Math.min(Math.max(point.y, 0), Math.max(0, height - 1))
  };
}

/**
 * 判断四个角能否围成一个不自交、面积可用的凸四边形。
 * 允许任意旋转方向（顺时针或逆时针），但叉积必须同号。
 */
export function isConvexQuad(quad, minEdge = 24) {
  if (!Array.isArray(quad) || quad.length !== 4) return false;
  if (!quad.every((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))) return false;
  for (let i = 0; i < 4; i += 1) {
    if (distance(quad[i], quad[(i + 1) % 4]) < minEdge) return false;
  }
  let sign = 0;
  for (let i = 0; i < 4; i += 1) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const c = quad[(i + 2) % 4];
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (Math.abs(cross) < 1e-6) return false;
    const currentSign = Math.sign(cross);
    if (sign === 0) sign = currentSign;
    else if (currentSign !== sign) return false;
  }
  return true;
}

/**
 * 根据四边形估算拉正后矩形输出的像素尺寸。
 * 默认最长边限制在 maxLongSide 以内，短边过小时放大到 minLongSide，便于模型识字。
 */
export function computeOutputSize(quad, { maxLongSide = 2000, minLongSide = 900 } = {}) {
  const [tl, tr, br, bl] = quad;
  const rawWidth = (distance(tl, tr) + distance(bl, br)) / 2;
  const rawHeight = (distance(tl, bl) + distance(tr, br)) / 2;
  if (!Number.isFinite(rawWidth) || !Number.isFinite(rawHeight) || rawWidth < 1 || rawHeight < 1) {
    throw new AppError(ErrorCodes.INVALID_CROP, '裁剪区域太小，请重新调整四角。');
  }
  const longSide = Math.max(rawWidth, rawHeight);
  let scale = 1;
  if (longSide > maxLongSide) scale = maxLongSide / longSide;
  else if (longSide < minLongSide) scale = minLongSide / longSide;
  const width = Math.max(32, Math.round(rawWidth * scale));
  const height = Math.max(32, Math.round(rawHeight * scale));
  return { width, height, rawWidth, rawHeight };
}

/**
 * 把源图像 RGBA 数据按四边形拉正到 outW × outH 的矩形，返回新的 RGBA 数据。
 * 纯函数，不依赖 DOM，便于在 Node 中做单元测试；浏览器端由 image.js 包装成 Canvas。
 *
 * 采用反向映射 + 双线性采样：遍历目标像素，用单应矩阵找到它在原图中的位置。
 *
 * @param {Uint8ClampedArray} srcData
 * @param {number} srcW
 * @param {number} srcH
 * @param {{x:number,y:number}[]} quad 顺序：左上、右上、右下、左下（源图像像素坐标）
 * @param {number} outW
 * @param {number} outH
 * @returns {Uint8ClampedArray}
 */
export function warpRgba(srcData, srcW, srcH, quad, outW, outH) {
  if (!srcData || srcData.length !== srcW * srcH * 4) {
    throw new AppError(ErrorCodes.INVALID_IMAGE, '图片数据不完整，无法校正。');
  }
  if (!Number.isInteger(outW) || !Number.isInteger(outH) || outW < 1 || outH < 1 || outW > 4096 || outH > 4096) {
    throw new AppError(ErrorCodes.INVALID_CROP, '输出尺寸超出范围，请重新调整裁剪区域。');
  }
  const h = solveHomography(
    [
      { x: 0, y: 0 },
      { x: outW, y: 0 },
      { x: outW, y: outH },
      { x: 0, y: outH }
    ],
    quad
  );
  const [a, b, c, d, e, f, g, hh] = h;
  const out = new Uint8ClampedArray(outW * outH * 4);
  const maxX = srcW - 1;
  const maxY = srcH - 1;

  for (let y = 0; y < outH; y += 1) {
    const py = y + 0.5;
    // 沿 x 方向分子/分母都是线性的，用累加代替逐像素乘法。
    let numU = b * py + c + a * 0.5;
    let numV = e * py + f + d * 0.5;
    let den = hh * py + 1 + g * 0.5;
    const stepU = a;
    const stepV = d;
    const stepDen = g;
    let outIndex = y * outW * 4;
    for (let x = 0; x < outW; x += 1) {
      let u;
      let v;
      if (Math.abs(den) < 1e-12) {
        u = 0;
        v = 0;
      } else {
        u = numU / den - 0.5;
        v = numV / den - 0.5;
      }
      const x0 = Math.floor(u);
      const y0 = Math.floor(v);
      const fx = u - x0;
      const fy = v - y0;
      let xa = x0;
      let xb = x0 + 1;
      let ya = y0;
      let yb = y0 + 1;
      if (xa < 0) xa = 0;
      else if (xa > maxX) xa = maxX;
      if (xb < 0) xb = 0;
      else if (xb > maxX) xb = maxX;
      if (ya < 0) ya = 0;
      else if (ya > maxY) ya = maxY;
      if (yb < 0) yb = 0;
      else if (yb > maxY) yb = maxY;

      const rowA = ya * srcW * 4;
      const rowB = yb * srcW * 4;
      const i00 = rowA + xa * 4;
      const i10 = rowA + xb * 4;
      const i01 = rowB + xa * 4;
      const i11 = rowB + xb * 4;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;

      out[outIndex] = srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
      out[outIndex + 1] = srcData[i00 + 1] * w00 + srcData[i10 + 1] * w10 + srcData[i01 + 1] * w01 + srcData[i11 + 1] * w11;
      out[outIndex + 2] = srcData[i00 + 2] * w00 + srcData[i10 + 2] * w10 + srcData[i01 + 2] * w01 + srcData[i11 + 2] * w11;
      out[outIndex + 3] = 255;

      outIndex += 4;
      numU += stepU;
      numV += stepV;
      den += stepDen;
    }
  }
  return out;
}
