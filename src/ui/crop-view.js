import { clampPoint, computeOutputSize, defaultQuad, distance, isConvexQuad } from '../lib/warp.js';

/**
 * 裁剪画布交互层：显示源图 + 暗化遮罩 + 可拖动的四个角。
 * 四个角的顺序固定为：左上、右上、右下、左下；拖动后由透视变换拉正成矩形。
 * 坐标全部以源画布像素为单位，显示尺寸变化时自动换算。
 */
export class CropView {
  constructor(canvas, imageCanvas, quad, { onChange = () => {} } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.image = imageCanvas;
    this.onChange = onChange;
    this.quad = quad.map((point) => ({ x: point.x, y: point.y }));
    this.dragging = -1;
    this.valid = true;
    canvas.width = imageCanvas.width;
    canvas.height = imageCanvas.height;

    this._onPointerDown = (event) => this.handlePointerDown(event);
    this._onPointerMove = (event) => this.handlePointerMove(event);
    this._onPointerUp = (event) => this.handlePointerUp(event);
    canvas.addEventListener('pointerdown', this._onPointerDown);
    canvas.addEventListener('pointermove', this._onPointerMove);
    canvas.addEventListener('pointerup', this._onPointerUp);
    canvas.addEventListener('pointercancel', this._onPointerUp);
    canvas.addEventListener('pointerleave', (event) => this.handlePointerMove(event));

    this._resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.draw()) : null;
    this._resizeObserver?.observe(canvas);
    this._windowResize = () => this.draw();
    window.addEventListener('resize', this._windowResize);
    this.draw();
    this.emitChange();
  }

  destroy() {
    this.canvas.removeEventListener('pointerdown', this._onPointerDown);
    this.canvas.removeEventListener('pointermove', this._onPointerMove);
    this.canvas.removeEventListener('pointerup', this._onPointerUp);
    this.canvas.removeEventListener('pointercancel', this._onPointerUp);
    this._resizeObserver?.disconnect();
    window.removeEventListener('resize', this._windowResize);
  }

  get scaleX() {
    const rect = this.canvas.getBoundingClientRect();
    return rect.width > 0 ? this.canvas.width / rect.width : 1;
  }

  get scaleY() {
    const rect = this.canvas.getBoundingClientRect();
    return rect.height > 0 ? this.canvas.height / rect.height : 1;
  }

  eventToCanvas(event) {
    const rect = this.canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? this.canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? this.canvas.height / rect.height : 1;
    return { x: (event.clientX - rect.left) * scaleX, y: (event.clientY - rect.top) * scaleY };
  }

  handlePointerDown(event) {
    if (event.button !== undefined && event.button !== 0) return;
    const point = this.eventToCanvas(event);
    const hitRadius = Math.max(30 * this.scaleX, 28 * this.scaleY, 36);
    let nearest = -1;
    let nearestDistance = Number.POSITIVE_INFINITY;
    this.quad.forEach((corner, index) => {
      const d = distance(point, corner);
      if (d < nearestDistance) {
        nearestDistance = d;
        nearest = index;
      }
    });
    if (nearestDistance <= hitRadius) {
      event.preventDefault();
      this.dragging = nearest;
      this.canvas.classList.add('is-dragging');
      try {
        this.canvas.setPointerCapture(event.pointerId);
      } catch {
        /* 忽略：部分浏览器/合成事件不支持 pointer capture */
      }
      this.draw();
    }
  }

  handlePointerMove(event) {
    const point = this.eventToCanvas(event);
    if (this.dragging < 0) {
      // 悬停在角附近时给出抓取光标，方便桌面端调试。
      const hitRadius = Math.max(30 * this.scaleX, 28 * this.scaleY, 36);
      const near = this.quad.some((corner) => distance(point, corner) <= hitRadius);
      this.canvas.style.cursor = near ? 'grab' : 'crosshair';
      return;
    }
    event.preventDefault();
    const clamped = clampPoint(point, this.image.width, this.image.height);
    this.quad[this.dragging] = clamped;
    this.draw();
    this.emitChange();
  }

  handlePointerUp(event) {
    if (this.dragging < 0) return;
    this.dragging = -1;
    this.canvas.classList.remove('is-dragging');
    this.canvas.style.cursor = 'grab';
    try {
      this.canvas.releasePointerCapture(event.pointerId);
    } catch {
      /* 忽略 */
    }
    this.emitChange();
  }

  reset(quad) {
    this.quad = (quad && quad.length === 4 ? quad : defaultQuad(this.image.width, this.image.height)).map((point) => ({ x: point.x, y: point.y }));
    this.dragging = -1;
    this.draw();
    this.emitChange();
  }

  getInfo() {
    const valid = isConvexQuad(this.quad);
    let size = null;
    if (valid) {
      try {
        size = computeOutputSize(this.quad);
      } catch {
        size = null;
      }
    }
    return { quad: this.quad.map((point) => ({ ...point })), valid: valid && Boolean(size), size };
  }

  emitChange() {
    this.onChange(this.getInfo());
  }

  draw() {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const scale = this.scaleX || 1;
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(this.image, 0, 0, w, h);

    // 暗化四边形以外的区域（evenodd）
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    ctx.moveTo(this.quad[0].x, this.quad[0].y);
    for (let i = 1; i < 4; i += 1) ctx.lineTo(this.quad[i].x, this.quad[i].y);
    ctx.closePath();
    ctx.fillStyle = 'rgba(9, 22, 18, 0.56)';
    ctx.fill('evenodd');
    ctx.restore();

    const valid = isConvexQuad(this.quad);
    // 四边连线
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(this.quad[0].x, this.quad[0].y);
    for (let i = 1; i < 4; i += 1) ctx.lineTo(this.quad[i].x, this.quad[i].y);
    ctx.closePath();
    ctx.lineWidth = Math.max(2, 2.2 * scale);
    ctx.strokeStyle = valid ? 'rgba(255, 250, 238, 0.92)' : 'rgba(255, 150, 130, 0.95)';
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();

    // 四个可拖动圆点
    const radius = Math.max(9, 14 * scale);
    this.quad.forEach((corner, index) => {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.35)';
      ctx.shadowBlur = 10 * scale;
      ctx.shadowOffsetY = 2 * scale;
      ctx.beginPath();
      ctx.arc(corner.x, corner.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = valid ? '#FFFDF7' : '#FFD9CF';
      ctx.fill();
      ctx.restore();

      ctx.save();
      ctx.beginPath();
      ctx.arc(corner.x, corner.y, radius, 0, Math.PI * 2);
      ctx.lineWidth = Math.max(2, (this.dragging === index ? 4.5 : 3) * scale);
      ctx.strokeStyle = valid ? '#1F5C4D' : '#B54437';
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(corner.x, corner.y, radius * 0.32, 0, Math.PI * 2);
      ctx.fillStyle = valid ? '#E2963F' : '#B54437';
      ctx.fill();
      ctx.restore();
    });
  }
}
