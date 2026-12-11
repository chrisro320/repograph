import { RequestError, UserFacingError } from './client';
import { t } from '../i18n';

const networkFailure = /^(?:failed to fetch|fetch failed|load failed|networkerror when attempting to fetch resource\.?|network request failed)$/i;

const timeoutMessage = t.errors.timeout;
const unknownMessage = t.errors.unknown;

export function errorMessage(error: unknown) {
  const knownError = error instanceof Error || error instanceof DOMException;
  const message = (knownError ? error.message : typeof error === 'string' ? error : '').trim();
  if (error instanceof RequestError && error.code === 'sandbox_unavailable') return t.errors.sandboxUnavailable;
  if (error instanceof UserFacingError || (error instanceof Error && error.cause instanceof UserFacingError) ||
    (error instanceof RequestError && error.serverMessage)) return message;
  const localized = /^\p{Script=Han}/u.test(message.replace(/^(?:[「『][^」』]*[」』]\s*)+/u, ''));
  if (localized && !/[\t\r\n\u2028\u2029]|(?:\{|\[)\s*"/u.test(message)) return message;
  if (error instanceof RequestError) {
    switch (error.code) {
      case 'read_only': return t.errors.readOnly;
      case 'scanning': return t.errors.scanning;
      case 'git_unavailable': return t.errors.gitUnavailable;
      case 'bad_path': return t.errors.badPath;
    }
    switch (error.status) {
      case 403: return t.errors.forbidden;
      case 404: return /^[^\s「」]{1,160}$/u.test(message) && !/^\d{3}$/.test(message)
        ? t.errors.notFoundNamed(message) : t.errors.notFound;
      case 408:
      case 504: return timeoutMessage;
      case 409: return t.errors.conflict;
      case 415: return t.errors.unsupported;
      case 400:
      case 422: return t.errors.invalid;
    }
    if (error.status >= 500 && error.status < 600) return t.errors.server;
  }
  if (knownError) {
    if (error.name === 'TimeoutError') return timeoutMessage;
    if (error.name === 'AbortError') return t.errors.aborted;
    if (error.name === 'SyntaxError') return t.errors.syntax;
    if (error.name === 'NetworkError' || (error instanceof TypeError && networkFailure.test(message))) {
      return t.errors.network;
    }
  }
  return unknownMessage;
}

export function errorDetails(error: unknown) {
  if (error instanceof RequestError) return `HTTP ${error.status} · ${error.code}\n${error.message}`;
  if (error instanceof Error || error instanceof DOMException) return error.message ? `${error.name}: ${error.message}` : error.name;
  return typeof error === 'string' ? error : '';
}
