import { transientRetryAfterSeconds } from '../d1-errors';
import { limitPeriodSeconds } from '../rate-limit';
import { preferredFormat, representation } from './http';
import { type Locale, localPath, type Page } from './model';
import { type ErrorContext, type ErrorStatus, errorPage } from './pages/error';
import { renderPage } from './render/page';
import { canonicalPageUrl, markdownPath } from './routes';

export type Format = 'html' | 'markdown';

/** The page a request names: its language, its path without the language prefix, and the format it asks for. */
export function requestView(url: URL, accept: string | null) {
  const en = url.pathname === '/en' || url.pathname.startsWith('/en/');
  const lang: Locale = en ? 'en' : 'ja';
  const localizedPath = (en ? url.pathname.slice(3) : url.pathname) || '/';
  const explicitMd = localizedPath.endsWith('.md');
  const path = explicitMd ? localizedPath.slice(0, -3) || '/' : localizedPath;
  const format: Format | null = explicitMd ? 'markdown' : preferredFormat(accept);
  return { lang, path, explicitMd, format };
}

interface PageRequest {
  path: string;
  url: URL;
  lang: Locale;
  format: Format;
  request: Request;
  status?: number;
  /** Seconds the client should wait before it sends the request again. */
  retryAfterSeconds?: number;
}

/** A page as HTML or Markdown, with the headers that every representation of a page carries. */
export function pageResponse(
  page: Page,
  { path, url, lang, format, request, status = 200, retryAfterSeconds }: PageRequest,
) {
  const headers = new Headers({
    'Content-Type': (format === 'markdown' ? 'text/markdown' : 'text/html') + '; charset=utf-8',
    'Content-Language': lang,
    'X-Content-Type-Options': 'nosniff',
    // No site frames these pages, so no other site can overlay them to trick a click.
    'Content-Security-Policy': "frame-ancestors 'none'",
    Vary: 'Accept',
    'Cache-Control':
      status !== 200 ? 'no-store' : page.dataset ? 'public, no-cache, must-revalidate' : 'public, max-age=300',
    // Agents that strip <head> still learn the other representation of this view from the response.
    Link:
      '<' +
      canonicalPageUrl(path, url, lang) +
      '>; rel="canonical", <' +
      url.origin +
      (format === 'markdown' ? localPath(path, lang) : markdownPath(path, lang)) +
      url.search +
      '>; rel="alternate"; type="' +
      (format === 'markdown' ? 'text/html' : 'text/markdown') +
      '"',
  });
  if (url.search || status !== 200 || format === 'markdown') headers.set('X-Robots-Tag', 'noindex, follow');
  if (retryAfterSeconds !== undefined) headers.set('Retry-After', String(retryAfterSeconds));
  const body = renderPage(page, path, url, lang, format === 'markdown');
  return representation(body, headers, request, status);
}

/**
 * The error page for a request, in the format it asks for. A client that accepts neither HTML nor
 * Markdown gets Markdown, which any text client can read. The page reads no data.
 */
export function errorResponse(request: Request, status: ErrorStatus, extra: Pick<ErrorContext, 'detail'> = {}) {
  const url = new URL(request.url);
  const { lang, path, format } = requestView(url, request.headers.get('Accept'));
  const retryAfterSeconds =
    status === 429 ? limitPeriodSeconds : status === 503 ? transientRetryAfterSeconds : undefined;
  const page = errorPage({ status, path, url, lang, retryAfterSeconds, ...extra });
  return pageResponse(page, { path, url, lang, format: format ?? 'markdown', request, status, retryAfterSeconds });
}
