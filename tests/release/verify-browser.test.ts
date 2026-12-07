import assert from 'node:assert/strict';
import test from 'node:test';
import { blockedRequestDetails, isCloudflareBeacon } from '../../scripts/release/verify-browser.mjs';

const origin = 'https://powdercrawl-staging.test-account.workers.dev';
const page = origin + '/en/stations/48141/daily?private=page#fragment';

test('only the versioned HTTPS Cloudflare beacon script GET is an expected block', () => {
  const beacon = 'https://static.cloudflareinsights.com/beacon.min.js/vce701823e78c4301a35b7e07294d87301792088814092';
  assert.equal(isCloudflareBeacon(new URL(beacon), 'GET', 'script'), true);
  for (const [href, method, type] of [
    [beacon, 'POST', 'script'],
    [beacon, 'GET', 'fetch'],
    [beacon.replace('https:', 'http:'), 'GET', 'script'],
    [beacon.replace('.com/', '.com.example/'), 'GET', 'script'],
    [beacon.replace('.com/', '.com:8443/'), 'GET', 'script'],
    [beacon.replace('beacon.min.js', 'other.js'), 'GET', 'script'],
    [beacon + '/extra', 'GET', 'script'],
    [beacon + '?key=private', 'GET', 'script'],
  ])
    assert.equal(isCloudflareBeacon(new URL(href), method, type), false);
});

test('external script evidence identifies the page and asset without URL credentials or query data', () => {
  const url = new URL('https://user:secret@cdn.example:8443/assets/beacon.js?key=private#fragment');
  assert.deepEqual(blockedRequestDetails(origin, page, url, 'GET', 'script'), {
    pagePath: '/en/stations/48141/daily',
    method: 'GET',
    resourceType: 'script',
    sameOrigin: false,
    protocol: 'https:',
    host: 'cdn.example:8443',
    path: '/assets/beacon.js',
  });
});

test('a same-origin POST is distinguishable from an external GET and the staging host stays private', () => {
  const url = new URL('/collect?key=private', origin);
  assert.equal(blockedRequestDetails(origin, page, url, 'GET', 'script'), null);
  assert.deepEqual(blockedRequestDetails(origin, page, url, 'POST', 'fetch'), {
    pagePath: '/en/stations/48141/daily',
    method: 'POST',
    resourceType: 'fetch',
    sameOrigin: true,
    protocol: 'https:',
    host: '<staging-host>',
    path: '/collect',
  });
});

test('opaque URLs do not expose their payloads', () => {
  const details = blockedRequestDetails(origin, 'about:blank', new URL('data:text/plain,private'), 'GET', 'script');
  assert.equal(details.pagePath, null);
  assert.equal(details.path, null);
  assert.equal(details.host, null);
  assert.equal(details.protocol, 'data:');
});
