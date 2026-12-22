import { describe, it, expect } from 'vitest';
import {
  cleanOcrText,
  isNoText,
  toParagraphs,
  countChars,
  makeTitle,
  makeSnippet,
  prepareTtsText,
  splitForTts,
  paragraphsForDisplay,
  TTS_CHUNK_MAX_CHARS
} from '../../src/lib/text.js';

describe('cleanOcrText', () => {
  it('去掉 <think> 思考块，只留下正文', () => {
    expect(cleanOcrText('<think>先想一想\n正文</think>\n\n第一章 认识身体')).toBe('第一章 认识身体');
  });

  it('去掉没有闭合的 <think> 残片', () => {
    expect(cleanOcrText('<think>输出被截断，还没有正文')).toBe('');
  });

  it('去掉包住整段文字的 Markdown 代码围栏', () => {
    const raw = '\u0060\u0060\u0060text\n第一章 测试\n\n正文内容。\n\u0060\u0060\u0060';
    expect(cleanOcrText(raw)).toBe('第一章 测试\n\n正文内容。');
  });

  it('统一换行、去掉行尾空白、压缩连续空行', () => {
    const raw = '第一段。   \r\n\r\n\r\n\r\n第二段。\t\n';
    expect(cleanOcrText(raw)).toBe('第一段。\n\n第二段。');
  });

  it('对空值安全', () => {
    expect(cleanOcrText(null)).toBe('');
    expect(cleanOcrText(undefined)).toBe('');
  });
});

describe('isNoText', () => {
  it('识别各种“无文字”表达', () => {
    expect(isNoText('')).toBe(true);
    expect(isNoText('   ')).toBe(true);
    expect(isNoText('〔无文字〕')).toBe(true);
    expect(isNoText('[无文字]')).toBe(true);
    expect(isNoText('图片中没有可读文字')).toBe(true);
    expect(isNoText('没有可读文字。')).toBe(true);
  });

  it('正常文字不会被误判', () => {
    expect(isNoText('第一章 认识我们的身体')).toBe(false);
    expect(isNoText('这一页介绍了无文字记录的历史。')).toBe(false);
  });
});

describe('标题、摘要与字数', () => {
  const text = '第一章 认识我们的身体\n\n人体就像一座精密运转的城市。\n\n肺是气体交换的场所。';

  it('toParagraphs 按空行分段', () => {
    expect(toParagraphs(text)).toEqual(['第一章 认识我们的身体', '人体就像一座精密运转的城市。', '肺是气体交换的场所。']);
  });

  it('paragraphsForDisplay 保留段内单换行', () => {
    expect(paragraphsForDisplay('标题\n副标题\n\n正文第一行\n正文第二行')).toEqual([
      ['标题', '副标题'],
      ['正文第一行', '正文第二行']
    ]);
  });

  it('makeTitle 取第一行，过长截断并加省略号', () => {
    expect(makeTitle(text)).toBe('第一章 认识我们的身体');
    expect(makeTitle('## 一个非常非常非常非常非常长的标题需要被截断')).toBe('一个非常非常非常非常非常长的标题需…');
    expect(makeTitle('')).toBe('未命名书页');
    expect(makeTitle('\n\n第二行才是标题')).toBe('第二行才是标题');
  });

  it('makeSnippet 去掉看不清标记并压缩空白', () => {
    expect(makeSnippet('第一段〔?〕内容。\n\n第二段[?]内容。')).toBe('第一段内容。 第二段内容。');
    expect(makeSnippet('一二三四五六七八九十', 5)).toBe('一二三四…');
  });

  it('countChars 不计空白', () => {
    expect(countChars('你好，世界。\n测试')).toBe(8);
    expect(countChars('   ')).toBe(0);
  });
});

describe('prepareTtsText', () => {
  it('去掉“看不清”占位标记，避免读出方括号问号', () => {
    expect(prepareTtsText('第一段〔?〕内容。\n\n〔无法辨认〕')).toBe('第一段内容。');
    expect(prepareTtsText('保留[?]中间[无法辨认]文字')).toBe('保留中间文字');
  });

  it('清理代码围栏与多余空行', () => {
    const raw = '\u0060\u0060\u0060\n第一段。\n\n\n\n第二段。\n\u0060\u0060\u0060';
    expect(prepareTtsText(raw)).toBe('第一段。\n\n第二段。');
  });
});

describe('splitForTts 长文本分片', () => {
  const strip = (value) => value.replace(/\s+/g, '');

  it('短文本保持为单段', () => {
    expect(splitForTts('第一段。\n\n第二段。', 1200)).toEqual(['第一段。\n第二段。']);
  });

  it('空文本返回空数组', () => {
    expect(splitForTts('', 1200)).toEqual([]);
    expect(splitForTts('   \n\n  ', 1200)).toEqual([]);
  });

  it('全部分片不超过上限，且不丢失任何非空白字符', () => {
    const paragraphs = [];
    for (let i = 0; i < 12; i += 1) {
      paragraphs.push('这是第' + (i + 1) + '段。' + '人体就像一座精密运转的城市，每一天都在不停工作。'.repeat(6));
    }
    const text = paragraphs.join('\n\n');
    const chunks = splitForTts(text, 200);
    expect(chunks.length).toBeGreaterThan(5);
    for (const chunk of chunks) {
      expect(Array.from(chunk).length).toBeLessThanOrEqual(200);
    }
    expect(strip(chunks.join(''))).toBe(strip(prepareTtsText(text)));
  });

  it('没有标点的超长串会按上限硬切', () => {
    const text = '字'.repeat(2500);
    const chunks = splitForTts(text, 300);
    expect(chunks.length).toBe(9);
    expect(chunks.every((chunk) => Array.from(chunk).length <= 300)).toBe(true);
    expect(chunks.join('')).toBe(text);
  });

  it('长句优先在句号处断开，不会把句子从中间切碎', () => {
    const sentence = '这是一个完整的句子，用来测试分片边界。';
    const text = sentence.repeat(20); // 400 字
    const chunks = splitForTts(text, 100);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.endsWith('。')).toBe(true);
      expect(Array.from(chunk).length).toBeLessThanOrEqual(100);
    }
    expect(strip(chunks.join(''))).toBe(strip(text));
  });

  it('“看不清”标记被清掉，不占用朗读内容', () => {
    const chunks = splitForTts('第一句〔?〕。\n\n〔?〕', 100);
    expect(chunks).toEqual(['第一句。']);
  });

  it('默认分片上限是 1200 字', () => {
    expect(TTS_CHUNK_MAX_CHARS).toBe(1200);
    const chunks = splitForTts('字'.repeat(2500));
    expect(chunks.map((chunk) => Array.from(chunk).length)).toEqual([1200, 1200, 100]);
  });

  it('非法上限会抛错', () => {
    expect(() => splitForTts('abc', 5)).toThrowError();
  });
});
