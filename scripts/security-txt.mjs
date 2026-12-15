import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export const securityTxtPath = '/.well-known/security.txt';
const origin = 'https://powdercrawl.com';
// RFC 9116 recommends an expiry under a year. Each build renews it, so a year without a deploy lets it lapse.
const lifetimeDays = 364;

/** The RFC 9116 security.txt for a build made at `now`. */
export function securityTxt(now) {
  const expires = new Date(now.getTime() + lifetimeDays * 24 * 60 * 60 * 1000);
  expires.setUTCHours(0, 0, 0, 0);
  return [
    // The privacy policy and terms name the same address for reports.
    'Contact: mailto:contact@powdercrawl.com',
    'Contact: https://github.com/codemountains/powdercrawl/security/advisories/new',
    'Expires: ' + expires.toISOString().replace('.000Z', 'Z'),
    'Preferred-Languages: ja, en',
    'Canonical: ' + origin + securityTxtPath,
    'Policy: ' + origin + '/terms#access',
    '',
  ].join('\n');
}

export async function writeSecurityTxt(publicDir, now = new Date()) {
  const file = join(publicDir, securityTxtPath);
  await mkdir(join(file, '..'), { recursive: true });
  await writeFile(file, securityTxt(now), 'utf8');
}
