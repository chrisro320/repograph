import { RequestError } from './client';

const networkFailure = /^(?:failed to fetch|fetch failed|load failed|networkerror when attempting to fetch resource\.?|network request failed)$/i;

const timeoutMessage = '等待回應逾時，請再試一次。';
const unknownMessage = '未能完成操作，請再試一次。';

export function errorMessage(error: unknown) {
  const knownError = error instanceof Error || error instanceof DOMException;
  const message = (knownError ? error.message : typeof error === 'string' ? error : '').trim();
  const localized = /^\p{Script=Han}/u.test(message.replace(/^(?:[「『][^」』]*[」』]\s*)+/u, ''));
  if (localized && !/[\t\r\n\u2028\u2029]|(?:\{|\[)\s*"/u.test(message)) return message;
  if (error instanceof RequestError) {
    switch (error.code) {
      case 'read_only': return '目前是唯讀模式，無法變更資料。';
      case 'scanning': return '正在掃描專案，請稍候再試。';
      case 'git_unavailable': return '這個專案沒有可用的版本紀錄。';
      case 'bad_path': return '這個位置不在專案範圍內，請改選專案裡的檔案。';
    }
    switch (error.status) {
      case 403: return '沒有權限完成這項操作，請確認專案權限。';
      case 404: return /^[^\s「」]{1,160}$/u.test(message) && !/^\d{3}$/.test(message)
        ? `找不到「${message}」，可能已移動或刪除，請確認位置。` : '找不到這個項目，請確認位置是否有變更。';
      case 408:
      case 504: return timeoutMessage;
      case 409: return '資料已在別處變更，請重新讀取後再試。';
      case 415: return '這個檔案無法在這裡預覽，可下載原檔查看。';
      case 400:
      case 422: return '送出的內容不符合要求，請重新整理後再試。';
    }
    if (error.status >= 500 && error.status < 600) return '本機服務暫時無法處理，請稍候再試。';
  }
  if (knownError) {
    if (error.name === 'TimeoutError') return timeoutMessage;
    if (error.name === 'AbortError') return '操作已中斷，請再試一次。';
    if (error.name === 'SyntaxError') return '收到的資料無法讀取，請確認本機服務後再試。';
    if (error.name === 'NetworkError' || (error instanceof TypeError && networkFailure.test(message))) {
      return '無法連線，請確認網路和本機服務後再試。';
    }
  }
  return unknownMessage;
}

export function errorDetails(error: unknown) {
  if (error instanceof RequestError) return `HTTP ${error.status} · ${error.code}\n${error.message}`;
  if (error instanceof Error || error instanceof DOMException) return error.message ? `${error.name}: ${error.message}` : error.name;
  return typeof error === 'string' ? error : '';
}
