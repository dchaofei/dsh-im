import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WPS_XIEZUO_ENDPOINTS,
  createWpsXiezuoRpcHandler,
  installWpsXiezuoRpc,
} from '../../../plugin-src/host/channels/wps-xiezuo/rpc.mjs';
import { managementFetch } from '../../fixtures/management-rpc.mjs';

function controller(overrides = {}) {
  return {
    status: async () => ({ bots: [] }),
    bindCredentials: async (payload) => ({ bound: payload.appId }),
    reconnectBot: async (botId) => ({ botId }),
    deleteBot: async (botId) => ({ removed: botId }),
    sendConnectionTest: async () => ({ sent: true }),
    ...overrides,
  };
}

test('WPS bind RPC forwards App ID and App Secret and rejects invalid payloads', async () => {
  const seen = [];
  const handle = createWpsXiezuoRpcHandler(controller({
    bindCredentials: async (payload) => { seen.push(payload); return { bots: [] }; },
  }));
  const payload = { appId: 'AKdemo', appSecret: 'secret', baseUrl: 'https://gateway.example.com/openapi' };
  assert.deepEqual(await handle(WPS_XIEZUO_ENDPOINTS.bindCredentials, payload, undefined), {
    ok: true, value: { bots: [] },
  });
  assert.deepEqual(seen, [payload]);
  const missing = await handle(WPS_XIEZUO_ENDPOINTS.bindCredentials, { appId: 'AKdemo' }, undefined);
  assert.equal(missing.ok, false);
  assert.equal(missing.error.code, 'bad-request');
  const extra = await handle(WPS_XIEZUO_ENDPOINTS.bindCredentials, { ...payload, token: 'x' }, undefined);
  assert.equal(extra.ok, false);
  assert.equal(extra.error.code, 'bad-request');
});

test('WPS bind RPC maps credential failures to a friendly public error', async () => {
  const handle = createWpsXiezuoRpcHandler(controller({
    bindCredentials: async () => {
      throw Object.assign(new Error('token rejected'), { code: 'wps-token-failed' });
    },
  }));
  const result = await handle(WPS_XIEZUO_ENDPOINTS.bindCredentials, { appId: 'AKdemo', appSecret: 'bad' }, undefined);
  assert.equal(result.ok, false);
  assert.equal(result.error.code, 'wps-token-failed');
  assert.match(result.error.message, /App ID 或 App Secret 校验失败/u);
  assert.equal(result.error.details.channel, 'wps-xiezuo');
});

test('status delegates to the shared token handler and strips internal identifiers', async () => {
  const handle = createWpsXiezuoRpcHandler(controller({
    status: async () => ({
      bots: [],
      platformId: 'AKdemo',
      tokenRef: 'DSH_WPS_XIEZUO_SECRET_000000000000000000000000',
      schemaVersion: 1,
    }),
  }));
  const result = await handle(WPS_XIEZUO_ENDPOINTS.status, {}, undefined);
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, { bots: [], schemaVersion: 1 });
});

test('WPS RPC registration installs the management route', async () => {
  let registered;
  const dispose = () => {};
  const ctx = {
    connection: {
      fetch: managementFetch((channel, handler, route) => {
        registered = { channel, handler, route };
        return dispose;
      }),
    },
  };
  const handle = installWpsXiezuoRpc(ctx, controller());
  assert.equal(handle, dispose);
  assert.equal(registered.channel, '/wps-xiezuo');
  assert.equal(registered.route.path, '/api/dsh-im/wps-xiezuo');
  assert.deepEqual(await registered.handler(WPS_XIEZUO_ENDPOINTS.status, {}), {
    ok: true, value: { bots: [] },
  });
});
