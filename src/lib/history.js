import { AppError, ErrorCodes } from './errors.js';

export const HISTORY_DB_NAME = 'photo-reader';
export const HISTORY_DB_VERSION = 1;
export const HISTORY_LIMIT = 40;

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed'));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted'));
    transaction.onerror = () => reject(transaction.error || new Error('IndexedDB transaction failed'));
  });
}

function isQuotaError(error) {
  return Boolean(error) && (error.name === 'QuotaExceededError' || error.code === 22 || /quota/i.test(String(error.message || '')));
}

/**
 * 历史记录存储（IndexedDB）。
 * 两个对象仓库：
 *  - readings：元数据 + 小缩略图（列表只读它，避免把大照片/音频全部载入内存）
 *  - media：完整照片 Blob + 分段音频 Blob 数组（打开详情时才读取）
 */
export class HistoryStore {
  constructor(options = {}) {
    const { indexedDBImpl = globalThis.indexedDB, dbName = HISTORY_DB_NAME, limit = HISTORY_LIMIT } = options;
    if (!indexedDBImpl) throw new AppError(ErrorCodes.STORAGE, '当前环境不支持本地存储，历史记录无法使用。');
    this.indexedDB = indexedDBImpl;
    this.dbName = dbName;
    this.limit = limit;
    this._db = null;
    this._opening = null;
  }

  async _open() {
    if (this._db) return this._db;
    if (this._opening) return this._opening;
    this._opening = new Promise((resolve, reject) => {
      const request = this.indexedDB.open(this.dbName, HISTORY_DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('readings')) {
          const store = db.createObjectStore('readings', { keyPath: 'id' });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
        if (!db.objectStoreNames.contains('media')) {
          db.createObjectStore('media', { keyPath: 'id' });
        }
      };
      request.onsuccess = () => {
        this._db = request.result;
        resolve(this._db);
      };
      request.onerror = () => reject(request.error || new Error('无法打开本地数据库'));
      request.onblocked = () => reject(new Error('本地数据库被其他页面占用'));
    }).catch((error) => {
      this._opening = null;
      throw new AppError(ErrorCodes.STORAGE, '无法打开本地存储，请检查浏览器/应用是否允许保存数据。', { cause: error });
    });
    return this._opening;
  }

  /** 按创建时间倒序返回全部历史元数据（含 thumbBlob）。 */
  async list() {
    const db = await this._open();
    const tx = db.transaction('readings', 'readonly');
    const all = await requestToPromise(tx.objectStore('readings').getAll());
    await transactionDone(tx);
    return all.sort((a, b) => b.createdAt - a.createdAt);
  }

  /** 读取一条完整记录：元数据 + photoBlob + audioChunks。 */
  async get(id) {
    const db = await this._open();
    const tx = db.transaction(['readings', 'media'], 'readonly');
    const reading = await requestToPromise(tx.objectStore('readings').get(id));
    const media = reading ? await requestToPromise(tx.objectStore('media').get(id)) : null;
    await transactionDone(tx);
    if (!reading) return null;
    return {
      ...reading,
      photoBlob: media?.photoBlob || null,
      audioChunks: Array.isArray(media?.audioChunks) ? media.audioChunks : []
    };
  }

  /**
   * 保存一条新的识字记录（照片 + 文字，此时还没有语音）。
   * 如果超出条数上限，自动删除最旧的记录。
   */
  async addReading({ id, createdAt = Date.now(), text, photoBlob, thumbBlob = null, photoWidth = 0, photoHeight = 0, ocrModel = '', title = '', snippet = '', usage = null }) {
    if (!id || !text || !photoBlob) {
      throw new AppError(ErrorCodes.STORAGE, '历史记录数据不完整，无法保存。');
    }
    const meta = {
      id,
      createdAt,
      text,
      thumbBlob,
      charCount: Array.from(String(text).replace(/\s+/g, '')).length,
      photoWidth,
      photoHeight,
      ocrModel,
      voiceId: '',
      ttsModel: '',
      durationMs: 0,
      audioBytes: 0,
      hasAudio: false,
      title: '',
      snippet: '',
      usage: usage || null
    };
    // 标题/摘要交给调用方传入更合适，但这里也提供兜底，避免列表空白。
    const firstLine = String(text).split('\n').map((line) => line.trim()).find(Boolean) || '未命名书页';
    meta.title = title || Array.from(firstLine).slice(0, 18).join('');
    meta.snippet = snippet || Array.from(String(text).replace(/\s+/g, ' ').trim()).slice(0, 56).join('');
    try {
      const db = await this._open();
      const tx = db.transaction(['readings', 'media'], 'readwrite');
      tx.objectStore('readings').put(meta);
      tx.objectStore('media').put({ id, photoBlob, audioChunks: [] });
      await transactionDone(tx);
    } catch (error) {
      if (isQuotaError(error)) {
        throw new AppError(ErrorCodes.STORAGE_FULL, '设备存储空间不足，无法保存这条记录。可以先在设置里清空历史记录。', { cause: error });
      }
      throw new AppError(ErrorCodes.STORAGE, '保存历史记录失败，请稍后重试。', { cause: error });
    }
    await this.enforceLimit();
    return meta;
  }

  /** 更新标题与摘要（界面层在 OCR 后统一生成）。 */
  async updateReadingMeta(id, patch = {}) {
    const db = await this._open();
    const tx = db.transaction('readings', 'readwrite');
    const store = tx.objectStore('readings');
    const current = await requestToPromise(store.get(id));
    if (current) {
      const allowed = ['title', 'snippet', 'text', 'charCount', 'usage'];
      for (const key of allowed) {
        if (patch[key] !== undefined) current[key] = patch[key];
      }
      store.put(current);
    }
    await transactionDone(tx);
    return current || null;
  }

  /** 保存（或覆盖）某条记录的语音分片，并更新元数据。 */
  async saveAudio(id, chunks, { voiceId = '', ttsModel = '', usage = null } = {}) {
    if (!Array.isArray(chunks)) throw new AppError(ErrorCodes.STORAGE, '语音数据无效，无法保存。');
    try {
      const db = await this._open();
      const tx = db.transaction(['readings', 'media'], 'readwrite');
      const mediaStore = tx.objectStore('media');
      const readingsStore = tx.objectStore('readings');
      const media = await requestToPromise(mediaStore.get(id));
      const reading = await requestToPromise(readingsStore.get(id));
      if (!media || !reading) {
        tx.abort();
        throw new AppError(ErrorCodes.STORAGE, '这条历史记录已不存在。');
      }
      const normalized = chunks.map((chunk) => ({
        blob: chunk.blob,
        durationMs: Number(chunk.durationMs) || 0,
        charCount: Number(chunk.charCount) || 0,
        text: typeof chunk.text === 'string' ? chunk.text : '',
        sentenceIndex: chunk.sentenceIndex != null ? Number(chunk.sentenceIndex) : null
      }));
      media.audioChunks = normalized;
      const audioBytes = normalized.reduce((sum, chunk) => sum + (chunk.blob?.size || 0), 0);
      const durationMs = normalized.reduce((sum, chunk) => sum + chunk.durationMs, 0);
      reading.hasAudio = normalized.length > 0;
      reading.audioBytes = audioBytes;
      reading.durationMs = durationMs;
      reading.voiceId = voiceId;
      reading.ttsModel = ttsModel;
      if (usage) reading.usage = usage;
      mediaStore.put(media);
      readingsStore.put(reading);
      await transactionDone(tx);
      return reading;
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (isQuotaError(error)) {
        throw new AppError(ErrorCodes.STORAGE_FULL, '设备存储空间不足，语音没有保存。可以删除旧记录后再试。', { cause: error });
      }
      throw new AppError(ErrorCodes.STORAGE, '保存语音失败，请稍后重试。', { cause: error });
    }
  }

  async delete(id) {
    const db = await this._open();
    const tx = db.transaction(['readings', 'media'], 'readwrite');
    tx.objectStore('readings').delete(id);
    tx.objectStore('media').delete(id);
    await transactionDone(tx);
  }

  async clear() {
    const db = await this._open();
    const tx = db.transaction(['readings', 'media'], 'readwrite');
    tx.objectStore('readings').clear();
    tx.objectStore('media').clear();
    await transactionDone(tx);
  }

  /** 超出上限时删除最旧记录（含媒体）。 */
  async enforceLimit() {
    const entries = await this.list();
    if (entries.length <= this.limit) return [];
    const removed = entries.slice(this.limit);
    for (const entry of removed) {
      await this.delete(entry.id);
    }
    return removed.map((entry) => entry.id);
  }

  /** 粗略统计条数与占用字节数，用于设置页展示。 */
  async stats() {
    const db = await this._open();
    const tx = db.transaction(['readings', 'media'], 'readonly');
    const readings = await requestToPromise(tx.objectStore('readings').getAll());
    const media = await requestToPromise(tx.objectStore('media').getAll());
    await transactionDone(tx);
    let bytes = 0;
    for (const item of readings) bytes += item.thumbBlob?.size || 0;
    for (const item of media) {
      bytes += item.photoBlob?.size || 0;
      for (const chunk of item.audioChunks || []) bytes += chunk.blob?.size || 0;
    }
    return { count: readings.length, bytes };
  }
}
