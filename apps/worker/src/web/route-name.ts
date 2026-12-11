import { apiCatalogPath, ardPaths, isSitemap, serverCardPaths } from './discovery';
import { guidePaths } from './pages/guide';
import { dataRouteName } from './routes';

// Paths that the Worker answers by name. Workers Static Assets serves its files before the Worker.
const namedPaths = new Set([
  ...guidePaths,
  '/llms.txt',
  '/robots.txt',
  apiCatalogPath,
  ...ardPaths,
  ...serverCardPaths,
  '/mcp',
  '/.well-known/openai-apps-challenge',
  '/.well-known/powdercrawl-release',
]);

/**
 * A bounded name for what a URL path serves, for logs and traces: a data page's path template or a
 * fixed path. The language prefix and the Markdown extension are dropped, and every other path is `other`.
 */
export function routeName(pathname: string) {
  const local = pathname === '/en' ? '/' : pathname.startsWith('/en/') ? pathname.slice(3) : pathname;
  const path = local.endsWith('.md') ? local.slice(0, -3) || '/' : local;
  return dataRouteName(path) ?? (namedPaths.has(path) || isSitemap(path) ? path : 'other');
}
