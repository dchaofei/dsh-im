import test from 'node:test';
import assert from 'node:assert/strict';

import { WpsXiezuoApi, WpsXiezuoApiError } from '../../../src/channels/wps-xiezuo/api.mjs';

function jsonResponse(status, body) {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createApi(fetchImpl, overrides = {}) {
  return new WpsXiezuoApi({
    appId: 'AKdemo',
    appSecret: 'secret-demo',
    fetchImpl,
    ...overrides,
  });
}

test('access token is cached and signed requests carry bearer and KSO-1 headers', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth2/token')) return jsonResponse(200, { access_token: 'tok-1', expires_in: 7200 });
    if (String(url).endsWith('/v7/messages/create')) {
      return jsonResponse(200, { code: 0, msg: 'success', data: { message_id: 'm1', chat_id: 'c1' } });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const api = createApi(fetchImpl);
  const message = {
    type: 'text',
    receiver: { type: 'chat', receiver_id: 'c1' },
    content: { text: { content: 'hello', type: 'markdown' } },
  };
  const created = await api.createMessage(message);
  assert.deepEqual(created, { message_id: 'm1', chat_id: 'c1' });
  const second = await api.createMessage(message);
  assert.equal(second.message_id, 'm1');
  assert.equal(calls.filter((call) => call.url.endsWith('/oauth2/token')).length, 1, 'token is cached');
  const sent = calls.find((call) => call.url.endsWith('/v7/messages/create'));
  assert.equal(sent.init.method, 'POST');
  assert.equal(sent.init.headers.Authorization, 'Bearer tok-1');
  assert.match(sent.init.headers['X-Kso-Authorization'], /^KSO-1 AKdemo:[a-f0-9]{64}$/u);
  assert.match(sent.init.headers['X-Kso-Date'], /GMT$/u);
  assert.equal(sent.init.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(sent.init.body), message);
});

test('a 401 refreshes the token and retries the API call once', async () => {
  let tokenCalls = 0;
  let apiCalls = 0;
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith('/oauth2/token')) {
      tokenCalls += 1;
      return jsonResponse(200, { access_token: `tok-${tokenCalls}`, expires_in: 7200 });
    }
    if (target.endsWith('/v7/messages/create')) {
      apiCalls += 1;
      if (init.headers.Authorization === 'Bearer tok-1') {
        return jsonResponse(401, { code: 401000001, msg: 'token expired' });
      }
      return jsonResponse(200, { code: 0, msg: 'success', data: { message_id: 'm2' } });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const api = createApi(fetchImpl);
  const result = await api.createMessage({ type: 'text', receiver: { type: 'chat', receiver_id: 'c1' }, content: { text: { content: 'x' } } });
  assert.equal(result.message_id, 'm2');
  assert.equal(tokenCalls, 2);
  assert.equal(apiCalls, 2);
});

test('API error envelopes and malformed responses become typed errors', async () => {
  const fetchImpl = async (url) => {
    if (String(url).endsWith('/oauth2/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 7200 });
    if (String(url).endsWith('/v7/messages/create')) {
      return jsonResponse(200, { code: 400413001, msg: 'chat not found', data: null });
    }
    if (String(url).endsWith('/v7/messages/bad/update')) return new Response('not-json', { status: 200 });
    throw new Error(`unexpected URL ${url}`);
  };
  const api = createApi(fetchImpl);
  await assert.rejects(
    api.createMessage({ type: 'text', receiver: { type: 'chat', receiver_id: 'missing' }, content: {} }),
    (error) => error instanceof WpsXiezuoApiError
      && error.code === 'wps-api-failed'
      && error.apiCode === 400413001,
  );
  await assert.rejects(
    api.updateMessage('bad', { type: 'card', content: {} }),
    (error) => error instanceof WpsXiezuoApiError && error.code === 'wps-response-invalid',
  );
});

test('list and get calls use encoded chat/message ids and signed query strings', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth2/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 7200 });
    if (String(url).includes('/v7/chats/chat%20one/messages/msg%2Fone')) {
      return jsonResponse(200, { code: 0, msg: 'success', data: { id: 'msg/one' } });
    }
    if (String(url).includes('/v7/chats/chat%20one/messages?')) {
      return jsonResponse(200, { code: 0, msg: 'success', data: { items: [], next_page_token: '' } });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const api = createApi(fetchImpl);
  const message = await api.getMessage('chat one', 'msg/one');
  assert.equal(message.id, 'msg/one');
  const history = await api.listMessages('chat one', { pageSize: 20, order: 'asc', startTime: 100 });
  assert.deepEqual(history, { items: [], next_page_token: '' });
  const historyCall = calls.find((call) => call.url.includes('/v7/chats/chat%20one/messages?'));
  assert.match(historyCall.url, /start_time=100/u);
  assert.match(historyCall.url, /page_size=20/u);
  assert.match(historyCall.url, /order=asc/u);
  assert.equal(historyCall.init.method, 'GET');
});

test('reply, update, history, reactions and recall use the documented REST paths', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth2/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 7200 });
    return jsonResponse(200, { code: 0, msg: 'success', data: {} });
  };
  const api = createApi(fetchImpl);
  await api.replyMessage('c1', 'm1', { type: 'text', content: { text: { content: 'r' } } });
  await api.updateMessage('m1', { type: 'card', content: { card: {} } });
  await api.addReaction('c1', 'm1');
  await api.removeReaction('c1', 'm1');
  await api.recallMessage('m1');
  const paths = calls.filter((call) => !call.url.endsWith('/oauth2/token')).map((call) => new URL(call.url).pathname);
  assert.deepEqual(paths, [
    '/v7/chats/c1/messages/m1/reply',
    '/v7/messages/m1/update',
    '/v7/chats/c1/messages/m1/reactions/create',
    '/v7/chats/c1/messages/m1/reactions/delete',
    '/v7/messages/m1/recall',
  ]);
  const reaction = calls.find((call) => call.url.endsWith('/reactions/create'));
  assert.deepEqual(JSON.parse(reaction.init.body), { reaction_type: 'emoji_busy' });
});

test('uploadResource requests a storage key and PUTs bytes to the upload entry', async () => {
  const calls = [];
  const bytes = Buffer.from('hello-wps');
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth2/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 7200 });
    if (String(url).endsWith('/v7/chats/resources/upload')) {
      return jsonResponse(200, {
        code: 0,
        msg: 'success',
        data: {
          storage_key: 'storage-1',
          upload_entry: {
            method: 'PUT',
            url: 'https://upload.example.com/entry?sig=1',
            headers: { 'x-upload-token': 'u1' },
          },
        },
      });
    }
    if (String(url) === 'https://upload.example.com/entry?sig=1') {
      return new Response(null, { status: 200 });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const api = createApi(fetchImpl);
  const result = await api.uploadResource({
    fileName: 'note.txt',
    fileSize: bytes.length,
    checksum: 'a'.repeat(64),
    content: bytes,
  });
  assert.deepEqual(result, { storageKey: 'storage-1' });
  const metadataCall = calls.find((call) => call.url.endsWith('/v7/chats/resources/upload'));
  assert.deepEqual(JSON.parse(metadataCall.init.body), {
    file_name: 'note.txt',
    file_size: bytes.length,
    checksum: 'a'.repeat(64),
  });
  const uploadCall = calls.find((call) => call.url.startsWith('https://upload.example.com/'));
  assert.equal(uploadCall.init.method, 'PUT');
  assert.equal(uploadCall.init.headers['x-upload-token'], 'u1');
  assert.deepEqual(Buffer.from(uploadCall.init.body), bytes);
});

test('uploadResource POST wraps entry params and the file in multipart form data', async () => {
  let uploadInit;
  const fetchImpl = async (url, init = {}) => {
    const target = String(url);
    if (target.endsWith('/oauth2/token')) return jsonResponse(200, { access_token: 'tok', expires_in: 7200 });
    if (target.endsWith('/v7/chats/resources/upload')) {
      return jsonResponse(200, {
        code: 0,
        msg: 'success',
        data: {
          storage_key: 'storage-2',
          upload_entry: {
            method: 'POST',
            url: 'https://upload.example.com/form',
            headers: { 'Content-Type': 'multipart/form-data' },
            params: { policy: 'p1' },
          },
        },
      });
    }
    if (target === 'https://upload.example.com/form') {
      uploadInit = init;
      return new Response(null, { status: 204 });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const api = createApi(fetchImpl);
  const bytes = Buffer.from('abc');
  const result = await api.uploadResource({ fileName: 'a.txt', fileSize: 3, checksum: 'b'.repeat(64), content: bytes });
  assert.deepEqual(result, { storageKey: 'storage-2' });
  assert.ok(uploadInit.body instanceof FormData);
  assert.equal(uploadInit.body.get('policy'), 'p1');
  assert.equal(uploadInit.body.get('file').name, 'a.txt');
  assert.equal(Object.keys(uploadInit.headers).some((key) => key.toLowerCase() === 'content-type'), false);
});
