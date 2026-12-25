import test from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, createHash, createHmac } from 'node:crypto';

import {
  WPSXIEZUO_DEFAULT_BASE_URL,
  WPSXIEZUO_DEFAULT_WS_ENDPOINT,
  buildWpsKso1Headers,
  decryptWpsEventData,
  normalizeWpsBaseUrl,
  resolveWpsEventEndpoint,
  verifyWpsEventSignature,
  wpsEventSignature,
  wpsRequestDate,
} from '../../../src/channels/wps-xiezuo/auth.mjs';

test('base URL normalization strips trailing slashes and rejects non-http schemes', () => {
  assert.equal(normalizeWpsBaseUrl('https://openapi.wps.cn/'), WPSXIEZUO_DEFAULT_BASE_URL);
  assert.equal(normalizeWpsBaseUrl('https://gw.example.com/openapi/'), 'https://gw.example.com/openapi');
  assert.equal(normalizeWpsBaseUrl(undefined), WPSXIEZUO_DEFAULT_BASE_URL);
  assert.equal(normalizeWpsBaseUrl('', WPSXIEZUO_DEFAULT_BASE_URL), WPSXIEZUO_DEFAULT_BASE_URL);
  assert.throws(() => normalizeWpsBaseUrl('file:///tmp/wps'));
  assert.throws(() => normalizeWpsBaseUrl('not a url'));
});

test('event endpoint resolves the public endpoint and mirrors private gateways', () => {
  assert.equal(resolveWpsEventEndpoint(undefined), WPSXIEZUO_DEFAULT_WS_ENDPOINT);
  assert.equal(resolveWpsEventEndpoint('https://openapi.wps.cn/'), WPSXIEZUO_DEFAULT_WS_ENDPOINT);
  assert.equal(
    resolveWpsEventEndpoint('https://10.0.0.5/path3/path4/openapi'),
    'wss://10.0.0.5/path3/path4/openws/v7/event/ws',
  );
  assert.equal(
    resolveWpsEventEndpoint('http://gateway.example.com/prefix/openapi/'),
    'ws://gateway.example.com/prefix/openws/v7/event/ws',
  );
  assert.equal(
    resolveWpsEventEndpoint('https://gateway.example.com/custom'),
    'wss://gateway.example.com/custom/openws/v7/event/ws',
  );
  assert.equal(
    resolveWpsEventEndpoint(undefined, 'wss://gw.example.com/openws'),
    'wss://gw.example.com/openws/v7/event/ws',
  );
  assert.equal(
    resolveWpsEventEndpoint(undefined, 'wss://gw.example.com/openws/v7/event/ws'),
    'wss://gw.example.com/openws/v7/event/ws',
  );
});

test('KSO-1 headers sign method, URI, content type, date and body digest', () => {
  const now = Date.UTC(2026, 0, 2, 3, 4, 5);
  assert.equal(wpsRequestDate(now), 'Fri, 02 Jan 2026 03:04:05 GMT');
  const headers = buildWpsKso1Headers({
    method: 'post',
    requestUri: '/v7/messages/create',
    contentType: 'application/json',
    body: '{"type":"text"}',
    appId: 'AKdemo',
    appSecret: 'secret-demo',
    now,
  });
  const bodyHash = createHash('sha256').update('{"type":"text"}').digest('hex');
  const expected = createHmac('sha256', 'secret-demo')
    .update(`KSO-1POST/v7/messages/createapplication/jsonFri, 02 Jan 2026 03:04:05 GMT${bodyHash}`)
    .digest('hex');
  assert.deepEqual(headers, {
    'X-Kso-Date': 'Fri, 02 Jan 2026 03:04:05 GMT',
    'X-Kso-Authorization': `KSO-1 AKdemo:${expected}`,
  });

  const get = buildWpsKso1Headers({
    method: 'GET',
    requestUri: '/v7/chats/chat/messages?order=asc&page_size=20',
    appId: 'AKdemo',
    appSecret: 'secret-demo',
    now,
  });
  const expectedGet = createHmac('sha256', 'secret-demo')
    .update('KSO-1GET/v7/chats/chat/messages?order=asc&page_size=20Fri, 02 Jan 2026 03:04:05 GMT')
    .digest('hex');
  assert.equal(get['X-Kso-Authorization'], `KSO-1 AKdemo:${expectedGet}`);
});

test('event signature and AES-256-CBC decryption round-trip', () => {
  const appSecret = 'secret-demo';
  const appId = 'AKdemo';
  const nonce = 'abcdefghijklmnop';
  const plaintext = JSON.stringify({ chat: { id: 'c1', type: 'p2p' }, message: { id: 'm1', type: 'text' } });
  const key = Buffer.from(createHash('md5').update(appSecret).digest('hex'), 'utf8');
  const iv = Buffer.from(nonce, 'utf8').subarray(0, 16);
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const encryptedData = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]).toString('base64');
  const time = 1767236645;
  const topic = 'kso.app_chat.message';
  const signature = wpsEventSignature({ appId, appSecret, topic, nonce, time, encryptedData });
  assert.equal(
    verifyWpsEventSignature({ appId, appSecret, topic, nonce, time, encryptedData, signature }),
    true,
  );
  assert.equal(
    verifyWpsEventSignature({ appId, appSecret, topic, nonce, time, encryptedData, signature: `${signature.slice(0, -1)}A` }),
    false,
  );
  assert.equal(decryptWpsEventData({ encryptedData, nonce, appSecret }), plaintext);
});
