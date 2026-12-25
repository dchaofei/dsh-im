import assert from 'node:assert/strict';
import test from 'node:test';

import { WpsXiezuoEventSource } from '../../../src/channels/wps-xiezuo/events.mjs';

class FakeDispatcher {
  constructor() {
    this.handlers = new Map();
    this.fallback = null;
  }

  registerFunc(code, fn) {
    this.handlers.set(code, fn);
    return this;
  }

  registerFallbackFunc(fn) {
    this.fallback = fn;
    return this;
  }

  async emit(event) {
    const handler = this.handlers.get(event.eventCode);
    if (handler) return handler(event);
    if (this.fallback) return this.fallback(event);
    return undefined;
  }
}

class FakeClient {
  static instances = [];

  constructor(options) {
    this.options = options;
    this.connected = false;
    this.stopped = false;
    FakeClient.instances.push(this);
  }

  async start() {
    this.connected = true;
  }

  isConnected() {
    return this.connected;
  }

  stop() {
    this.stopped = true;
    this.connected = false;
  }
}

test('event source maps message create and recall events through the SDK dispatcher', async () => {
  FakeClient.instances = [];
  const messages = [];
  const recalls = [];
  const source = new WpsXiezuoEventSource({
    appId: 'AKdemo',
    appSecret: 'secret',
    baseUrl: 'https://openapi.wps.cn',
    onMessage: async (payload) => messages.push(payload),
    onRecall: async (payload) => recalls.push(payload),
    createClient: (options) => new FakeClient(options),
    createDispatcher: () => new FakeDispatcher(),
    connectTimeoutMs: 100,
    pollIntervalMs: 5,
  });
  await source.start();
  const client = FakeClient.instances[0];
  assert.equal(client.options.appId, 'AKdemo');
  assert.equal(client.options.endpoint, 'wss://openapi.wps.cn/v7/event/ws');
  assert.equal(client.options.autoReconnect, true);
  assert.equal(source.isConnected(), true);

  const payload = { chat: { id: 'c1', type: 'p2p' }, message: { id: 'm1', type: 'text' } };
  await client.options.dispatcher.emit({
    topic: 'kso.app_chat.message',
    operation: 'create',
    eventCode: 'kso.app_chat.message.create',
    data: JSON.stringify(payload),
  });
  assert.deepEqual(messages, [payload]);
  await client.options.dispatcher.emit({
    topic: 'kso.app_chat.message.recall',
    operation: 'create',
    eventCode: 'kso.app_chat.message.recall.create',
    data: JSON.stringify({ chat_id: 'c1', id: 'm1' }),
  });
  assert.deepEqual(recalls, [{ chat_id: 'c1', id: 'm1' }]);
  await client.options.dispatcher.emit({
    topic: 'kso.other', operation: 'create', eventCode: 'kso.other.create', data: '{}',
  });
  source.stop();
  assert.equal(client.stopped, true);
});

test('event source fails when the client never connects', async () => {
  class NeverClient {
    constructor() {
      this.stopped = false;
    }

    async start() {
      await new Promise(() => {});
    }

    isConnected() {
      return false;
    }

    stop() {
      this.stopped = true;
    }
  }
  let created;
  const source = new WpsXiezuoEventSource({
    appId: 'AKdemo',
    appSecret: 'secret',
    createClient: () => (created = new NeverClient()),
    createDispatcher: () => new FakeDispatcher(),
    connectTimeoutMs: 30,
    pollIntervalMs: 5,
    logger: { warn() {} },
  });
  await assert.rejects(source.start(), (error) => error.code === 'wps-event-connect-timeout');
  assert.equal(created.stopped, true);
});

test('event source surfaces a start failure', async () => {
  class BrokenClient {
    async start() {
      throw Object.assign(new Error('bad credentials'), { code: 'bad-credentials' });
    }

    isConnected() {
      return false;
    }

    stop() {}
  }
  const source = new WpsXiezuoEventSource({
    appId: 'AKdemo',
    appSecret: 'secret',
    createClient: () => new BrokenClient(),
    createDispatcher: () => new FakeDispatcher(),
    connectTimeoutMs: 100,
    pollIntervalMs: 5,
    logger: { warn() {} },
  });
  await assert.rejects(source.start(), (error) => error.code === 'wps-event-connect-failed'
    && error.cause?.code === 'bad-credentials');
});
