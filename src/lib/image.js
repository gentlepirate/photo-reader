import { AppError, ErrorCodes } from './errors.js';
import { computeOutputSize, isConvexQuad, warpRgba } from './warp.js';

export const MAX_SOURCE_SIDE = 2400;
export const MAX_OUTPUT_SIDE = 2000;
export const MIN_OUTPUT_LONG_SIDE = 900;
export const THUMB_MAX_SIDE = 360;

/**
 * 从用户选择的文件解码图片。浏览器会自动处理 JPEG 的 EXIF 方向。
 * @param {File} file
 */
export async function loadImageFile(file) {
  if (!file) throw new AppError(ErrorCodes.INVALID_IMAGE, '没有选择图片。');
  const looksLikeImage = (file.type && file.type.startsWith('image/')) || /\.(jpe?g|png|webp|bmp|gif|heic|heif)$/i.test(file.name || '');
  if (!looksLikeImage) {
    throw new AppError(ErrorCodes.INVALID_IMAGE, '请选择 JPG、PNG 等图片文件。');
  }
  const objectUrl = URL.createObjectURL(file);
  const image = new Image();
  image.decoding = 'async';
  try {
    await new Promise((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('image decode failed'));
      image.src = objectUrl;
    });
  } catch (error) {
    URL.revokeObjectURL(objectUrl);
    throw new AppError(ErrorCodes.INVALID_IMAGE, '这张图片无法读取，请换一张 JPG 或 PNG 照片。', { cause: error });
  }
  if (!image.naturalWidth || !image.naturalHeight) {
    URL.revokeObjectURL(objectUrl);
    throw new AppError(ErrorCodes.INVALID_IMAGE, '图片尺寸无效，请重新选择。');
  }
  return {
    image,
    width: image.naturalWidth,
    height: image.naturalHeight,
    release: () => URL.revokeObjectURL(objectUrl)
  };
}

/** 把任意尺寸的原图缩到最长边 maxSide 以内，作为裁剪界面的工作画布。 */
export function createSourceCanvas(image, maxSide = MAX_SOURCE_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
  const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
  const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, 0, 0, width, height);
  return canvas;
}

/**
 * 按四边形裁剪并透视拉正成矩形，返回新的 Canvas。
 * @param {HTMLCanvasElement} sourceCanvas
 * @param {{x:number,y:number}[]} quad 源画布像素坐标，顺序：左上、右上、右下、左下
 * @param {{maxLongSide?: number, minLongSide?: number}} [options]
 */
export function cropQuadToCanvas(sourceCanvas, quad, options = {}) {
  if (!isConvexQuad(quad)) {
    throw new AppError(ErrorCodes.INVALID_CROP, '四个角交叉或太近，请重新调整。');
  }
  const { maxLongSide = MAX_OUTPUT_SIDE, minLongSide = MIN_OUTPUT_LONG_SIDE } = options;
  const size = computeOutputSize(quad, { maxLongSide, minLongSide });
  const srcCtx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  const imageData = srcCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
  const outData = warpRgba(imageData.data, sourceCanvas.width, sourceCanvas.height, quad, size.width, size.height);
  const out = document.createElement('canvas');
  out.width = size.width;
  out.height = size.height;
  out.getContext('2d').putImageData(new ImageData(outData, size.width, size.height), 0, 0);
  return out;
}

export function canvasToJpegBlob(canvas, quality = 0.88) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new AppError(ErrorCodes.INVALID_IMAGE, '图片编码失败，请重试。'));
      },
      'image/jpeg',
      quality
    );
  });
}

/** 把画布按比例缩到最长边不超过 maxSide；不放大。 */
export function resizeCanvasLongSide(canvas, maxSide) {
  const longSide = Math.max(canvas.width, canvas.height);
  if (!Number.isFinite(maxSide) || maxSide <= 0 || longSide <= maxSide) return canvas;
  const scale = maxSide / longSide;
  const width = Math.max(1, Math.round(canvas.width * scale));
  const height = Math.max(1, Math.round(canvas.height * scale));
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, 0, 0, width, height);
  return out;
}

/** JPEG data URL；可选 maxSide 用于识字时先发小图（分级识别）。 */
export function canvasToJpegDataUrl(canvas, quality = 0.9, maxSide = 0) {
  const target = maxSide ? resizeCanvasLongSide(canvas, maxSide) : canvas;
  return target.toDataURL('image/jpeg', quality);
}

/** 生成历史列表用的小缩略图。 */
export function makeThumbCanvas(sourceCanvas, maxSide = THUMB_MAX_SIDE) {
  const scale = Math.min(1, maxSide / Math.max(sourceCanvas.width, sourceCanvas.height));
  const width = Math.max(1, Math.round(sourceCanvas.width * scale));
  const height = Math.max(1, Math.round(sourceCanvas.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(sourceCanvas, 0, 0, width, height);
  return canvas;
}

export async function makeThumbBlob(sourceCanvas) {
  return canvasToJpegBlob(makeThumbCanvas(sourceCanvas), 0.72);
}
