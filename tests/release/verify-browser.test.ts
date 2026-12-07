import assert from 'node:assert/strict';
import test from 'node:test';
import { blockedRequestDetails } from '../../scripts/release/verify-browser.mjs';

const origin = 'https://fixture.powdercrawl.com';
const page = origin + '/en/stations/48141/daily?private=page#fragment';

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
