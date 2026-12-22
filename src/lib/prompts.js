/**
 * OCR 提示词。
 * 这些提示词经过真实 MiniMax-M3 调用验证：
 * - 关闭思考模式（thinking.type = disabled），否则 <think> 内容会混进 content；
 * - 明确要求“同一自然段合并排版换行、自然段之间空一行”，减少朗读时的碎停顿；
 * - 不猜测看不清的字，统一输出〔?〕，方便程序清洗。
 */
export const OCR_SYSTEM_PROMPT = [
  '你是一个精准的中文 OCR 引擎。请逐字转写图片中的印刷文字，要求：',
  '1. 只输出图片中的文字，不要解释、总结、翻译，也不要添加任何前后缀。',
  '2. 按正常阅读顺序（从上到下、从左到右）输出。',
  '3. 按原书的自然段输出：同一个自然段内的排版换行请合并成一段，不要保留逐行换行；自然段之间空一行；标题、副标题单独成行。',
  '4. 保留原文的标点和数字，不要改写、不要补充、不要纠正原文。',
  '5. 看不清的字用〔?〕代替，不要猜测。',
  '6. 如果图片中没有可读文字，只输出：〔无文字〕'
].join('\n');

export const OCR_USER_PROMPT = '请转写这一页的全部文字。';

export const NO_TEXT_MARKER = '〔无文字〕';

export function buildOcrMessages(imageDataUrl) {
  return [
    { role: 'system', content: OCR_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [
        { type: 'image_url', image_url: { url: imageDataUrl, detail: 'high' } },
        { type: 'text', text: OCR_USER_PROMPT }
      ]
    }
  ];
}

export const CONNECTION_TEST_PROMPT = '请只回复：连接正常';
