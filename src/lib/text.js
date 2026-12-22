import { AppError, ErrorCodes } from './errors.js';
import { NO_TEXT_MARKER } from './prompts.js';

/** 默认单段 TTS 最大字符数。低于接口 10000 字符上限，也便于进度与失败重试。 */
export const TTS_CHUNK_MAX_CHARS = 1200;

const THINK_BLOCK_RE = /<think>[\s\S]*?<\/think>/gi;
const FENCE_RE = /^\u0060{3}[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n\u0060{3}\s*$/;
const ILLEGIBLE_RE = /(?:〔\?〕|\[\?\]|〔无法辨认〕|\[无法辨认\]|（无法辨认）|\(无法辨认\))/g;

/**
 * 清洗 OCR 模型输出：
 * - 去掉可能残留的 <think> 思考块；
 * - 去掉包住整段文字的 Markdown 代码围栏；
 * - 统一换行、去掉行尾空白、压缩多余空行。
 */
export function cleanOcrText(raw) {
  if (raw == null) return '';
  let text = String(raw).replace(/\r\n?/g, '\n');
  text = text.replace(THINK_BLOCK_RE, '');
  // 只有开头 <think> 而没有闭合（例如输出被截断）时，整段都不是正文。
  text = text.replace(/^\s*<think>[\s\S]*$/i, '');
  text = text.trim();
  const fenced = text.match(FENCE_RE);
  if (fenced) text = fenced[1].trim();
  text = text
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text;
}

/** 判断 OCR 结果是否表示“没有可读文字”。 */
export function isNoText(text) {
  const value = String(text ?? '').trim();
  if (!value) return true;
  if (value === NO_TEXT_MARKER) return true;
  return /^[〔\[（(【]?\s*(无文字|没有文字|没有可读文字|图片中没有可读文字|无可见文字)\s*[〕\]）)】]?[。.]?$/.test(value);
}

/** 用于界面展示的自然段数组。 */
export function toParagraphs(text) {
  return String(text ?? '')
    .split(/\n{2,}/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** 统计非空白字符数（中文按字计）。 */
export function countChars(text) {
  return Array.from(String(text ?? '').replace(/\s+/g, '')).length;
}

/** 从 OCR 文本生成历史记录标题：取第一行，过长截断。 */
export function makeTitle(text, maxLength = 18) {
  const firstLine = String(text ?? '')
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find(Boolean);
  if (!firstLine) return '未命名书页';
  const chars = Array.from(firstLine.replace(/\s+/g, ' '));
  return chars.length > maxLength ? chars.slice(0, maxLength - 1).join('') + '…' : chars.join('');
}

/** 历史列表摘要：取开头一段可读文字。 */
export function makeSnippet(text, maxLength = 56) {
  const plain = String(text ?? '')
    .replace(ILLEGIBLE_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = Array.from(plain);
  return chars.length > maxLength ? chars.slice(0, maxLength - 1).join('') + '…' : chars.join('');
}

/**
 * 准备用于朗读的文本：去掉“看不清”的占位标记，避免 TTS 把“方括号问号”读出来；
 * 保留段落之间的空行，让语音有自然停顿。
 */
export function prepareTtsText(text) {
  const cleaned = cleanOcrText(text);
  return cleaned
    .replace(ILLEGIBLE_RE, '')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\s+|\s+$/g, '');
}

/**
 * 按句读拆分一个超长段落。
 * 先按中文句末标点切句，再按逗号/顿号/分号/空白切短语；最后才硬切。
 */
function splitLongParagraph(paragraph, maxLength) {
  const sentences = paragraph.match(/[^。！？!?；;…\n]+(?:[。！？!?；;…]+[”’」』）)》】]*)?/g) || [paragraph];
  const pieces = [];
  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) continue;
    if (Array.from(trimmed).length <= maxLength) {
      pieces.push(trimmed);
      continue;
    }
    // 句子仍过长：按次级标点切成短语，再打包。
    const phrases = trimmed.match(/[^，,、：:\s]+[，,、：:\s]*/g) || [trimmed];
    let buffer = '';
    let bufferLength = 0;
    const pushBuffer = () => {
      if (buffer.trim()) pieces.push(buffer.trim());
      buffer = '';
      bufferLength = 0;
    };
    for (const phrase of phrases) {
      const chars = Array.from(phrase);
      if (chars.length > maxLength) {
        pushBuffer();
        // 极端情况：没有标点的超长串，硬切。
        for (let i = 0; i < chars.length; i += maxLength) {
          pieces.push(chars.slice(i, i + maxLength).join(''));
        }
        continue;
      }
      if (bufferLength + chars.length > maxLength) pushBuffer();
      buffer += phrase;
      bufferLength += chars.length;
    }
    pushBuffer();
  }
  return pieces;
}

/**
 * 把任意长文本切成每段不超过 maxLength 的朗读分片。
 * 规则：优先在自然段/句子边界切；短段落会合并进同一个分片（用换行分隔）；
 * 不丢失任何非空白字符（清洗后的文本）。
 *
 * @param {string} text
 * @param {number} [maxLength=1200]
 * @returns {string[]}
 */
export function splitForTts(text, maxLength = TTS_CHUNK_MAX_CHARS) {
  if (!Number.isFinite(maxLength) || maxLength < 20) {
    throw new AppError(ErrorCodes.UNKNOWN, '朗读分片长度设置无效。');
  }
  const prepared = prepareTtsText(text);
  if (!prepared) return [];

  const paragraphs = prepared.split(/\n{2,}/).map((p) => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const chunks = [];
  let current = '';
  let currentLength = 0;

  const flush = () => {
    const value = current.trim();
    if (value) chunks.push(value);
    current = '';
    currentLength = 0;
  };

  for (const paragraph of paragraphs) {
    const paragraphLength = Array.from(paragraph).length;
    const pieces = paragraphLength <= maxLength ? [paragraph] : splitLongParagraph(paragraph, maxLength);
    for (const piece of pieces) {
      const pieceLength = Array.from(piece).length;
      const separator = current ? 1 : 0; // 合并到同一分片时用换行分隔
      if (current && currentLength + separator + pieceLength > maxLength) flush();
      current = current ? current + '\n' + piece : piece;
      currentLength = Array.from(current).length;
      // 一个分片正好装满时立即结束，避免下一段拼接后依赖后续判断。
      if (currentLength >= maxLength) flush();
    }
  }
  flush();
  return chunks;
}

/** 把识别文本拆成可安全渲染的段落（保留段内单换行）。 */
export function paragraphsForDisplay(text) {
  return toParagraphs(text).map((paragraph) =>
    paragraph
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
  );
}


/** 把一段文字按句末标点切成句子（保留句末标点）。 */
export function splitSentences(text) {
  // 先把 OCR 的“看不清”占位符保护起来，里面的 ? 不能当成句末标点。
  const protectedText = String(text ?? '')
    .replace(/〔\?〕|\[\?\]|〔无法辨认〕/g, '\u0001')
    .replace(/\s+/g, ' ')
    .trim();
  if (!protectedText) return [];
  const matches = protectedText.match(/[^。！？!?；;…]+(?:[。！？!?；;…]+[”’」』）)》】]*)?/g) || [protectedText];
  return matches.map((sentence) => sentence.replace(/\u0001/g, '〔?〕').trim()).filter(Boolean);
}

/**
 * 把识别文本切成“朗读句”：每句一段，用于边合成边播放和逐句高亮。
 * 每段同时保留用于展示的原文和用于 TTS 的清洗文本（去掉〔?〕占位符）。
 * 超长句会按逗号等次级标点再切到 maxChars 以内。
 *
 * @param {string} text
 * @param {number} [maxChars=120]
 * @returns {{text: string, displayText: string, paragraphIndex: number, index: number}[]}
 */
export function readingSegments(text, maxChars = 120) {
  const paragraphs = toParagraphs(text);
  const segments = [];
  paragraphs.forEach((paragraph, paragraphIndex) => {
    const flat = paragraph.replace(/\n+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!flat) return;
    for (const sentence of splitSentences(flat)) {
      const ttsBase = sentence.replace(ILLEGIBLE_RE, '').replace(/\s+/g, ' ').trim();
      if (!ttsBase) continue;
      const pieces = Array.from(ttsBase).length > maxChars ? splitLongParagraph(ttsBase, maxChars) : [ttsBase];
      const displayPieces = pieces.length === 1 ? [sentence] : splitLongParagraph(sentence.replace(ILLEGIBLE_RE, ''), maxChars);
      pieces.forEach((piece, pieceIndex) => {
        segments.push({
          text: piece,
          displayText: displayPieces[pieceIndex] || piece,
          paragraphIndex,
          index: segments.length
        });
      });
    }
  });
  return segments;
}
