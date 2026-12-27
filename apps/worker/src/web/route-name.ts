import { avalanchePath } from '../avalanche/service';
import { apiCatalogPath, ardPaths, isSitemap, serverCardPaths } from './discovery';
import { forecastPath, snowCoverApi, snowCoverPath } from './model';
import { guidePaths } from './pages/guide';
import { dataRouteName } from './routes';

const namedPaths = new Set([
  ...guidePaths,
  forecastPath,
  snowCoverApi,
  snowCoverPath,
  avalanchePath,
  '/llms.txt',
  '/robots.txt',
  apiCatalogPath,
  ...ardPaths,
  ...serverCardPaths,
  '/mcp',
  '/.well-known/openai-apps-challenge',
  '/.well-known/powdercrawl-release',
]);

export function routeName(pathname: string) {
  if (pathname.startsWith(snowCoverApi + '/')) return snowCoverApi + '/:date/:z/:x/:y.png';
  const local = pathname === '/en' ? '/' : pathname.startsWith('/en/') ? pathname.slice(3) : pathname;
  const path = local.endsWith('.md') ? local.slice(0, -3) || '/' : local;
  return dataRouteName(path) ?? (namedPaths.has(path) || isSitemap(path) ? path : 'other');
}
