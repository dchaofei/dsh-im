import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { WpsXiezuoConfigStore } from '../../../src/channels/wps-xiezuo/config-store.mjs';
import { WpsXiezuoController } from '../../../src/channels/wps-xiezuo/controller.mjs';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

function memoryCredentials() {
  const values = new Map();
  return {
    values,
    async resolve(ref) { return values.has(ref) ? { value: values.get(ref) } : null; },
    async set(ref, value) { values.set(ref, value); },
    async unset(ref) { values.delete(ref); },
  };
}

async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-wps-controller-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const configStore = await new WpsXiezuoConfigStore(join(root, 'config.json')).load();
  const credentials = memoryCredentials();
  const runtimes = [];
  const inspections = [];
  const controller = new WpsXiezuoController({
    credentials,
    configStore,
    logger,
    inspectCredentials: async (input) => {
      inspections.push(input);
      if (overrides.inspectError) throw overrides.inspectError;
      return { platformId: input.appId };
    },
    createRuntime: async ({ botId, config, token }) => {
      const runtime = {
        botId,
        config,
        token,
        started: 0,
        stopped: 0,
        status: { ready: true, connectionState: 'connected', harnessReachable: true, messagesReceived: 0, messagesReplied: 0 },
        async start() { this.started += 1; },
        async stop() { this.stopped += 1; },
        async sendProactiveText() { return { sent: true }; },
        async sendConnectionTest() { return { sent: true }; },
      };
      runtimes.push(runtime);
      return runtime;
    },
    ...overrides.options,
  });
  await controller.initialize();
  return { controller, configStore, credentials, runtimes, inspections };
}

test('controller binds an App ID and App Secret, persists only the reference and starts the runtime', async (t) => {
  const f = await fixture(t);
  const snapshot = await f.controller.bindCredentials({
    appId: 'AKdemo',
    appSecret: 'secret-value',
    baseUrl: 'https://gateway.example.com/openapi/',
  });
  assert.equal(f.inspections.length, 1);
  assert.deepEqual(f.inspections[0], {
    appId: 'AKdemo', appSecret: 'secret-value', baseUrl: 'https://gateway.example.com/openapi',
  });
  assert.equal(snapshot.bots.length, 1);
  const bot = snapshot.bots[0];
  assert.equal(bot.connected, true);
  assert.equal(bot.state, 'connected');
  assert.equal(bot.bot.name, 'WPS 协作');
  assert.equal(bot.bot.idMasked, 'AKd•••');

  const config = f.configStore.list()[0];
  assert.equal(config.platformId, 'AKdemo');
  assert.equal(config.baseUrl, 'https://gateway.example.com/openapi');
  assert.equal(JSON.stringify(config).includes('secret-value'), false, 'the secret is never written to config');
  assert.match(config.tokenRef, /^DSH_WPS_XIEZUO_SECRET_[A-F0-9]{24}$/u);
  assert.equal(f.credentials.values.get(config.tokenRef), 'secret-value');
  assert.equal(f.runtimes.length, 1);
  assert.equal(f.runtimes[0].started, 1);
  assert.equal(f.runtimes[0].token, 'secret-value');
  assert.equal(f.runtimes[0].config.platformId, 'AKdemo');
});

test('controller rejects incomplete or malformed credentials before touching the runtime', async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.controller.bindCredentials({ appId: 'AKdemo' }), /App Secret/u);
  await assert.rejects(f.controller.bindCredentials({ appSecret: 'secret' }), /App ID/u);
  await assert.rejects(f.controller.bindCredentials({ appId: 'AKdemo', appSecret: 'secret', baseUrl: 'ftp://x' }), /API 地址无效/u);
  assert.equal(f.configStore.list().length, 0);
  assert.equal(f.runtimes.length, 0);
  assert.equal(f.credentials.values.size, 0);
});

test('controller reports an inspection failure without saving the credential', async (t) => {
  const failure = Object.assign(new Error('token rejected'), { code: 'wps-token-failed' });
  const f = await fixture(t, { inspectError: failure });
  await assert.rejects(f.controller.bindCredentials({ appId: 'AKdemo', appSecret: 'wrong' }), (error) => error === failure);
  assert.equal(f.configStore.list().length, 0);
  assert.equal(f.credentials.values.size, 0);
  assert.equal(f.runtimes.length, 0);
});

test('controller reconnect, proactive send and delete follow the shared lifecycle', async (t) => {
  const f = await fixture(t);
  await f.controller.bindCredentials({ appId: 'AKdemo', appSecret: 'secret-value' });
  const botId = f.configStore.list()[0].botId;
  assert.deepEqual(await f.controller.sendProactiveText(botId, { kind: 'user', route: { chatId: 'chat-1' } }, 'hi'), { sent: true });
  await f.controller.reconnectBot(botId);
  assert.equal(f.runtimes.length, 2);
  assert.equal(f.runtimes[0].stopped, 1);
  assert.equal(f.runtimes[1].started, 1);
  const removed = await f.controller.deleteBot(botId);
  assert.equal(removed.bots.length, 0);
  assert.equal(f.configStore.list().length, 0);
  assert.equal(f.credentials.values.size, 0);
  assert.equal(f.runtimes[1].stopped, 1);
  await f.controller.close();
});
