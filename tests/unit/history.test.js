import 'fake-indexeddb/auto';
import { describe, it, expect, beforeEach } from 'vitest';
import { HistoryStore, HISTORY_LIMIT } from '../../src/lib/history.js';
import { ErrorCodes } from '../../src/lib/errors.js';

let counter = 0;
function createStore(options = {}) {
  counter += 1;
  return new HistoryStore({ dbName: 'photo-reader-test-' + counter, ...options });
}

function blob(text, type = 'text/plain') {
  return new Blob([text], { type });
}

async function readBlobText(b) {
  return await b.text();
}

describe('HistoryStore（IndexedDB）', () => {
  let store;
  beforeEach(() => {
    store = createStore();
  });

  it('新增记录后可按时间倒序列出，并保留缩略图', async () => {
    await store.addReading({ id: 'a', createdAt: 1000, text: '第一页\n\n正文甲。', photoBlob: blob('photo-a', 'image/jpeg'), thumbBlob: blob('thumb-a', 'image/jpeg'), photoWidth: 800, photoHeight: 1200, ocrModel: 'MiniMax-M3', title: '第一页', snippet: '正文甲。' });
    await store.addReading({ id: 'b', createdAt: 2000, text: '第二页\n\n正文乙。', photoBlob: blob('photo-b', 'image/jpeg'), thumbBlob: blob('thumb-b', 'image/jpeg'), photoWidth: 900, photoHeight: 1300, title: '第二页', snippet: '正文乙。' });
    const list = await store.list();
    expect(list.map((entry) => entry.id)).toEqual(['b', 'a']);
    expect(list[0]).toMatchObject({ title: '第二页', snippet: '正文乙。', hasAudio: false, durationMs: 0, ocrModel: '' });
    expect(list[0].charCount).toBe(7); // 第二页正文乙。
    expect(await readBlobText(list[0].thumbBlob)).toBe('thumb-b');
    // 列表元数据不应携带完整照片
    expect(list[0].photoBlob).toBeUndefined();
  });

  it('标题与摘要可由调用方传入，否则自动兜底', async () => {
    await store.addReading({ id: 'x', text: '这是一段很长的正文，用来检查没有传入标题时的自动摘要兜底是否生效。', photoBlob: blob('p') });
    const entry = (await store.list())[0];
    expect(entry.title).toBe('这是一段很长的正文，用来检查没有传入标题时…'.slice(0, 18));
    expect(entry.snippet.length).toBeGreaterThan(10);
  });

  it('get 返回完整照片与空语音分片', async () => {
    await store.addReading({ id: 'a', text: '正文', photoBlob: blob('FULL-PHOTO', 'image/jpeg'), thumbBlob: blob('T', 'image/jpeg') });
    const record = await store.get('a');
    expect(record.id).toBe('a');
    expect(await readBlobText(record.photoBlob)).toBe('FULL-PHOTO');
    expect(record.photoBlob.type).toBe('image/jpeg');
    expect(record.audioChunks).toEqual([]);
    expect(await store.get('missing')).toBe(null);
  });

  it('saveAudio 保存音频分片并更新元数据', async () => {
    await store.addReading({ id: 'a', createdAt: 1000, text: '正文', photoBlob: blob('P', 'image/jpeg') });
    const chunks = [
      { blob: blob('MP3-ONE', 'audio/mpeg'), durationMs: 1200, charCount: 10 },
      { blob: blob('MP3-TWO', 'audio/mpeg'), durationMs: 800, charCount: 6 }
    ];
    const updated = await store.saveAudio('a', chunks, { voiceId: 'female-yujie', ttsModel: 'speech-2.8-turbo' });
    expect(updated).toMatchObject({ hasAudio: true, durationMs: 2000, audioBytes: 14, voiceId: 'female-yujie', ttsModel: 'speech-2.8-turbo' });
    const record = await store.get('a');
    expect(record.hasAudio).toBe(true);
    expect(record.audioChunks).toHaveLength(2);
    expect(record.audioChunks[0].durationMs).toBe(1200);
    expect(await readBlobText(record.audioChunks[1].blob)).toBe('MP3-TWO');
    expect(await readBlobText(record.photoBlob)).toBe('P');
    const list = await store.list();
    expect(list[0].hasAudio).toBe(true);
    expect(list[0].durationMs).toBe(2000);
  });

  it('再次 saveAudio 会覆盖旧语音（用于重新合成）', async () => {
    await store.addReading({ id: 'a', text: '正文', photoBlob: blob('P') });
    await store.saveAudio('a', [{ blob: blob('old'), durationMs: 500 }], { voiceId: 'v1', ttsModel: 'm1' });
    await store.saveAudio('a', [{ blob: blob('new'), durationMs: 900 }], { voiceId: 'v2', ttsModel: 'm2' });
    const record = await store.get('a');
    expect(record.audioChunks).toHaveLength(1);
    expect(await readBlobText(record.audioChunks[0].blob)).toBe('new');
    expect(record.voiceId).toBe('v2');
    expect(record.durationMs).toBe(900);
  });

  it('对不存在的记录保存语音会报错', async () => {
    await expect(store.saveAudio('missing', [{ blob: blob('x'), durationMs: 1 }])).rejects.toMatchObject({ code: ErrorCodes.STORAGE });
  });

  it('updateReadingMeta 只更新允许的字段', async () => {
    await store.addReading({ id: 'a', text: '旧文本', photoBlob: blob('P') });
    const updated = await store.updateReadingMeta('a', { title: '新标题', snippet: '新摘要', hasAudio: true, evil: 'x' });
    expect(updated.title).toBe('新标题');
    expect(updated.snippet).toBe('新摘要');
    expect(updated.hasAudio).toBe(false);
    expect(updated.evil).toBeUndefined();
    expect(await store.updateReadingMeta('missing', { title: 'x' })).toBe(null);
  });

  it('delete 同时删除元数据与媒体', async () => {
    await store.addReading({ id: 'a', text: '正文', photoBlob: blob('P') });
    await store.addReading({ id: 'b', text: '正文2', photoBlob: blob('P2') });
    await store.saveAudio('a', [{ blob: blob('mp3'), durationMs: 100 }]);
    await store.delete('a');
    expect(await store.get('a')).toBe(null);
    expect((await store.list()).map((e) => e.id)).toEqual(['b']);
  });

  it('clear 清空全部记录', async () => {
    await store.addReading({ id: 'a', text: '正文', photoBlob: blob('P') });
    await store.addReading({ id: 'b', text: '正文2', photoBlob: blob('P2') });
    await store.clear();
    expect(await store.list()).toEqual([]);
    expect(await store.stats()).toEqual({ count: 0, bytes: 0 });
  });

  it('超过上限时自动删除最旧记录及其媒体', async () => {
    const small = createStore({ limit: 3 });
    for (let i = 0; i < 5; i += 1) {
      await small.addReading({ id: 'id-' + i, createdAt: 1000 + i, text: '第' + i + '页', photoBlob: blob('photo-' + i), thumbBlob: blob('thumb-' + i) });
    }
    const list = await small.list();
    expect(list.map((e) => e.id)).toEqual(['id-4', 'id-3', 'id-2']);
    expect(await small.get('id-0')).toBe(null);
    expect(await small.get('id-1')).toBe(null);
    expect(await small.get('id-2')).not.toBe(null);
  });

  it('默认上限为 40 条', () => {
    expect(HISTORY_LIMIT).toBe(40);
  });

  it('stats 统计条数与占用字节', async () => {
    await store.addReading({ id: 'a', text: '正文', photoBlob: blob('12345'), thumbBlob: blob('123') });
    await store.saveAudio('a', [{ blob: blob('1234567'), durationMs: 100 }]);
    await store.addReading({ id: 'b', text: '正文2', photoBlob: blob('12'), thumbBlob: blob('1') });
    const stats = await store.stats();
    expect(stats.count).toBe(2);
    // 3 + 5 + 7 + 1 + 2 = 18
    expect(stats.bytes).toBe(18);
  });

  it('缺少必要字段时拒绝保存并抛出 STORAGE', async () => {
    await expect(store.addReading({ id: '', text: 'x', photoBlob: blob('P') })).rejects.toMatchObject({ code: ErrorCodes.STORAGE });
    await expect(store.addReading({ id: 'a', text: '', photoBlob: blob('P') })).rejects.toMatchObject({ code: ErrorCodes.STORAGE });
    await expect(store.addReading({ id: 'a', text: 'x', photoBlob: null })).rejects.toMatchObject({ code: ErrorCodes.STORAGE });
  });

  it('没有 IndexedDB 的环境给出明确 STORAGE 错误', () => {
    expect(() => new HistoryStore({ indexedDBImpl: null })).toThrowError(/本地存储/);
  });
});
