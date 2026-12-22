/**
 * 统一的应用错误类型与错误码。
 * 约定：所有面向用户的错误信息都使用中文、可操作、且绝不包含 API Key。
 */
export const ErrorCodes = Object.freeze({
  CONFIG_MISSING: 'CONFIG_MISSING',
  AUTH: 'AUTH',
  QUOTA: 'QUOTA',
  RATE_LIMIT: 'RATE_LIMIT',
  NETWORK: 'NETWORK',
  TIMEOUT: 'TIMEOUT',
  ABORTED: 'ABORTED',
  EMPTY_TEXT: 'EMPTY_TEXT',
  NO_TEXT: 'NO_TEXT',
  API: 'API',
  SERVER: 'SERVER',
  INVALID_IMAGE: 'INVALID_IMAGE',
  INVALID_CROP: 'INVALID_CROP',
  STORAGE: 'STORAGE',
  STORAGE_FULL: 'STORAGE_FULL',
  UPDATE: 'UPDATE',
  UNKNOWN: 'UNKNOWN'
});

export class AppError extends Error {
  /**
   * @param {string} code 见 ErrorCodes
   * @param {string} message 面向用户的中文提示
   * @param {{cause?: unknown, status?: number, retryable?: boolean, detail?: string}} [options]
   */
  constructor(code, message, options = {}) {
    super(message, options.cause ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.status = options.status;
    this.retryable = Boolean(options.retryable);
    this.detail = options.detail;
  }
}

export function isAppError(error) {
  return error instanceof AppError;
}

/** 把任意异常转换成适合展示给用户的一句话。 */
export function friendlyMessage(error) {
  if (error instanceof AppError) return error.message;
  return '出了点问题，请稍后重试。';
}

export function isAbortError(error) {
  return Boolean(error) && (error.code === ErrorCodes.ABORTED || error.name === 'AbortError');
}

/** 截断服务端返回的细节，避免把长 HTML 或敏感内容带进界面。 */
export function briefDetail(value, maxLength = 160) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > maxLength ? text.slice(0, maxLength - 1) + '…' : text;
}
