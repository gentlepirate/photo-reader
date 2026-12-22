import { describe, it, expect } from 'vitest';
import {
  solveHomography,
  applyHomography,
  defaultQuad,
  clampPoint,
  isConvexQuad,
  computeOutputSize,
  warpRgba,
  distance
} from '../../src/lib/warp.js';

function solidImage(width, height, fn) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = fn(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return data;
}

function pixel(data, width, x, y) {
  const i = (y * width + x) * 4;
  return [data[i], data[i + 1], data[i + 2], data[i + 3]];
}

describe('solveHomography / applyHomography', () => {
  it('恒等变换：单位正方形映射到自身', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 }
    ];
    const h = solveHomography(square, square);
    expect(h[0]).toBeCloseTo(1, 8);
    expect(h[1]).toBeCloseTo(0, 8);
    expect(h[2]).toBeCloseTo(0, 8);
    expect(h[3]).toBeCloseTo(0, 8);
    expect(h[4]).toBeCloseTo(1, 8);
    expect(h[5]).toBeCloseTo(0, 8);
    expect(h[6]).toBeCloseTo(0, 8);
    expect(h[7]).toBeCloseTo(0, 8);
    const p = applyHomography(h, 0.3, 0.7);
    expect(p.x).toBeCloseTo(0.3, 8);
    expect(p.y).toBeCloseTo(0.7, 8);
  });

  it('四个角精确映射到目标四边形的四个角', () => {
    const from = [
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 600 },
      { x: 0, y: 600 }
    ];
    const to = [
      { x: 80, y: 40 },
      { x: 350, y: 70 },
      { x: 390, y: 560 },
      { x: 30, y: 590 }
    ];
    const h = solveHomography(from, to);
    from.forEach((point, index) => {
      const mapped = applyHomography(h, point.x, point.y);
      expect(mapped.x).toBeCloseTo(to[index].x, 6);
      expect(mapped.y).toBeCloseTo(to[index].y, 6);
    });
  });

  it('退化四边形会抛出可识别的错误', () => {
    const square = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 }
    ];
    const collapsed = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 }
    ];
    expect(() => solveHomography(square, collapsed)).toThrowError(/无法构成有效矩形|裁剪区域无效/);
  });
});

describe('四边形工具', () => {
  it('defaultQuad 返回内缩的矩形，顺序为左上、右上、右下、左下', () => {
    const quad = defaultQuad(1000, 2000, 0.05);
    expect(quad).toEqual([
      { x: 50, y: 100 },
      { x: 950, y: 100 },
      { x: 950, y: 1900 },
      { x: 50, y: 1900 }
    ]);
    expect(isConvexQuad(quad)).toBe(true);
  });

  it('clampPoint 把点限制在图片范围内', () => {
    expect(clampPoint({ x: -20, y: 5000 }, 800, 600)).toEqual({ x: 0, y: 599 });
  });

  it('isConvexQuad 拒绝自交、过短边和重复点', () => {
    const valid = [
      { x: 10, y: 10 },
      { x: 300, y: 20 },
      { x: 280, y: 400 },
      { x: 20, y: 380 }
    ];
    expect(isConvexQuad(valid)).toBe(true);
    const crossing = [valid[0], valid[2], valid[1], valid[3]];
    expect(isConvexQuad(crossing)).toBe(false);
    const tooShort = [
      { x: 10, y: 10 },
      { x: 12, y: 12 },
      { x: 280, y: 400 },
      { x: 20, y: 380 }
    ];
    expect(isConvexQuad(tooShort)).toBe(false);
    expect(isConvexQuad(null)).toBe(false);
    expect(isConvexQuad([{ x: 0, y: 0 }])).toBe(false);
  });

  it('computeOutputSize 按长边限制和最小长边缩放', () => {
    const normal = defaultQuad(1000, 1400, 0.05);
    const normalSize = computeOutputSize(normal);
    expect(normalSize.width).toBe(900);
    expect(normalSize.height).toBe(1260);

    const big = [
      { x: 0, y: 0 },
      { x: 3000, y: 0 },
      { x: 3000, y: 4000 },
      { x: 0, y: 4000 }
    ];
    expect(computeOutputSize(big)).toMatchObject({ width: 1500, height: 2000 });

    const small = [
      { x: 0, y: 0 },
      { x: 300, y: 0 },
      { x: 300, y: 400 },
      { x: 0, y: 400 }
    ];
    expect(computeOutputSize(small)).toMatchObject({ width: 675, height: 900 });
  });

  it('computeOutputSize 对无效四边形抛错', () => {
    const zero = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 }
    ];
    expect(() => computeOutputSize(zero)).toThrowError();
  });
});

describe('warpRgba 透视拉正', () => {
  // 左半红色、右半蓝色的 100×100 测试图，分界线在 x = 50。
  const SRC_W = 100;
  const SRC_H = 100;
  const src = solidImage(SRC_W, SRC_H, (x) => (x < 50 ? [230, 30, 30] : [30, 40, 230]));

  it('整图四边形（恒等变换）逐像素复制原图', () => {
    const quad = [
      { x: 0, y: 0 },
      { x: SRC_W, y: 0 },
      { x: SRC_W, y: SRC_H },
      { x: 0, y: SRC_H }
    ];
    const out = warpRgba(src, SRC_W, SRC_H, quad, SRC_W, SRC_H);
    expect(out.length).toBe(src.length);
    for (let i = 0; i < src.length; i += 1) expect(out[i]).toBe(src[i]);
    expect(pixel(out, 100, 10, 10)).toEqual([230, 30, 30, 255]);
    expect(pixel(out, 100, 90, 10)).toEqual([30, 40, 230, 255]);
  });

  it('矩形裁剪：只保留四边形内部区域并填满输出', () => {
    const quad = [
      { x: 30, y: 10 },
      { x: 70, y: 10 },
      { x: 70, y: 90 },
      { x: 30, y: 90 }
    ];
    const outW = 40;
    const outH = 80;
    const out = warpRgba(src, SRC_W, SRC_H, quad, outW, outH);
    const leftTop = pixel(out, outW, 0, 0);
    const rightTop = pixel(out, outW, outW - 1, 0);
    expect(leftTop[0]).toBeGreaterThan(leftTop[2]); // 左侧仍是红色
    expect(rightTop[2]).toBeGreaterThan(rightTop[0]); // 右侧仍是蓝色
    expect(pixel(out, outW, 0, outH - 1)[0]).toBeGreaterThan(pixel(out, outW, 0, outH - 1)[2]);
    expect(out[3]).toBe(255);
  });

  it('透视四边形：上窄下宽也能拉正成矩形', () => {
    const quad = [
      { x: 20, y: 5 },
      { x: 80, y: 5 },
      { x: 95, y: 95 },
      { x: 5, y: 95 }
    ];
    const outW = 60;
    const outH = 90;
    const out = warpRgba(src, SRC_W, SRC_H, quad, outW, outH);
    // 四个角：左上、左下应为红；右上、右下应为蓝
    const tl = pixel(out, outW, 1, 1);
    const bl = pixel(out, outW, 1, outH - 2);
    const tr = pixel(out, outW, outW - 2, 1);
    const br = pixel(out, outW, outW - 2, outH - 2);
    expect(tl[0]).toBeGreaterThan(tl[2]);
    expect(bl[0]).toBeGreaterThan(bl[2]);
    expect(tr[2]).toBeGreaterThan(tr[0]);
    expect(br[2]).toBeGreaterThan(br[0]);
    // 已被拉正为矩形：上下两行的红蓝分界都落在第 29 / 30 列之间。
    // 如果仍是梯形，底边更宽，分界会向右偏移。
    const topLeft = pixel(out, outW, 29, 2);
    const topRight = pixel(out, outW, 30, 2);
    const bottomLeft = pixel(out, outW, 29, outH - 3);
    const bottomRight = pixel(out, outW, 30, outH - 3);
    expect(topLeft[0]).toBeGreaterThan(topLeft[2]);
    expect(topRight[2]).toBeGreaterThan(topRight[0]);
    expect(bottomLeft[0]).toBeGreaterThan(bottomLeft[2]);
    expect(bottomRight[2]).toBeGreaterThan(bottomRight[0]);
    expect(out.length).toBe(outW * outH * 4);
  });

  it('源数据长度不匹配或输出尺寸非法时抛错', () => {
    const quad = defaultQuad(100, 100);
    expect(() => warpRgba(new Uint8ClampedArray(10), 100, 100, quad, 50, 50)).toThrowError();
    expect(() => warpRgba(src, SRC_W, SRC_H, quad, 0, 50)).toThrowError();
  });

  it('距离函数', () => {
    expect(distance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
  });
});
