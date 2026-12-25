import assert from 'node:assert/strict';
import test from 'node:test';

import { WpsXiezuoRuntime } from '../../../src/channels/wps-xiezuo/runtime.mjs';

function wpsEvent(overrides = {}) {
  return {
    topic: 'kso.app_chat.message',
    event_id: 'evt-1',
    company_id: 'company-1',
    chat: { id: 'chat-1', type: 'p2p' },
    message: {
      id: 'msg-1',
      type: 'text',
      content: { text: { content: 'hello', type: 'markdown' } },
      sender: { id: 'user-1', type: 'user' },
      mentions: [{ id: '0', type: 'user', identity: { app_id: 'AKdemo', name: 'Bot' } }],
    },
    sender: { id: 'user-1', type: 'user', extended_attribute: { name: 'Alice' } },
    send_time: 1767236645,
    ...overrides,
  };
}

async function eventually(predicate, message = 'condition not met') {
  const deadline = Date.now() + 1_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(message);
}

function fixture({ eventStart } = {}) {
  const accepted = [];
  const events = [];
  const calls = [];
  let eventOptions;
  let bridgeOptions;
  let runtime;
  const api = {
    async getAccessToken() { calls.push('getAccessToken'); return 'tok'; },
    async getMessage(chatId, messageId) {
      calls.push(['getMessage', chatId, messageId]);
      return {
        id: messageId,
        type: 'text',
        content: { text: { content: '被引用的原文' } },
        sender: { id: 'user-2', type: 'user' },
        ctime: 1767230000,
      };
    },
  };
  const runtimeFactoryOptions = () => ({
    config: { botId: 'wpsxiezuo_test', platformId: 'AKdemo', name: 'WPS 协作' },
    token: 'secret',
    harness: { ensureRunning: async () => { calls.push('ensureRunning'); return true; } },
    state: { snapshot: () => ({ authors: {} }) },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    createApi: (options) => { calls.push(['createApi', options]); return api; },
    createBot: () => ({ kind: 'bot' }),
    createEvents: (options) => {
      eventOptions = options;
      return {
        async start() {
          events.push('start');
          if (eventStart) await eventStart();
        },
        stop() { events.push('stop'); },
        isConnected: () => true,
      };
    },
    createBridge: (options) => {
      bridgeOptions = options;
      return {
        async accept(message) { accepted.push(message); },
        async sendProactiveText(target, text, options) {
          calls.push(['proactive', target, text, options]);
          return { providerMessageIds: ['out-1'] };
        },
        async sendConnectionTest(text) { calls.push(['test', text]); return { sent: true }; },
        async presentSessionSyncApproval() { return true; },
        async presentSessionSyncQuestion() { return true; },
      };
    },
  });
  return {
    accepted, events, calls,
    get eventOptions() { return eventOptions; },
    get bridgeOptions() { return bridgeOptions; },
    create: () => {
      runtime = new WpsXiezuoRuntime(runtimeFactoryOptions());
      return runtime;
    },
  };
}

test('runtime starts the API, event source and bridge, then admits normalized messages', async () => {
  const f = fixture();
  const runtime = f.create();
  const status = await runtime.start();
  assert.equal(status.ready, true);
  assert.equal(status.connectionState, 'connected');
  assert.equal(status.harnessReachable, true);
  assert.deepEqual(f.events, ['start']);
  assert.equal(f.calls.some((call) => call[0] === 'createApi' && call[1].appId === 'AKdemo'
    && call[1].appSecret === 'secret'), true);
  assert.equal(f.bridgeOptions.bot.kind, 'bot');
  f.eventOptions.onMessage(wpsEvent());
  await eventually(() => f.accepted.length === 1);
  const message = f.accepted[0];
  assert.equal(message.conversationId, 'p2p:chat-1');
  assert.equal(message.kind, 'direct');
  assert.equal(message.content, 'hello');
  assert.equal(message.senderName, 'Alice');
  assert.equal(message.addressed, true);
  assert.equal(message.text === undefined, true, 'raw WPS PII does not leak into the semantic message');
  assert.deepEqual(message.replyTarget, { chatId: 'chat-1', messageId: 'msg-1', senderId: 'user-1' });
  assert.deepEqual(message.reactionTarget, { chatId: 'chat-1', messageId: 'msg-1' });

  // The bot's own message is ignored.
  f.eventOptions.onMessage(wpsEvent({
    message: {
      id: 'msg-2', type: 'text', content: { text: { content: 'echo' } }, sender: { id: 'AKdemo', type: 'sp' },
    },
    sender: { id: 'AKdemo', type: 'sp' },
  }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(f.accepted.length, 1);

  const proactive = await runtime.sendProactiveText({ kind: 'user', route: { chatId: 'chat-9' } }, 'later');
  assert.deepEqual(proactive, { sent: true, providerMessageIds: ['out-1'] });
  assert.deepEqual(f.calls.find((call) => call[0] === 'proactive').slice(1, 3), [{ chatId: 'chat-9' }, 'later']);
  assert.deepEqual(await runtime.sendConnectionTest('ping'), { sent: true });
  await assert.rejects(runtime.sendProactiveText({ route: {} }, 'x'), (error) => error.code === 'invalid-target');

  await runtime.stop();
  assert.deepEqual(f.events, ['start', 'stop']);
  assert.equal(runtime.status.ready, false);
});

test('runtime resolves quoted messages lazily and keeps cloud documents as text links', async () => {
  const f = fixture();
  const runtime = f.create();
  await runtime.start();
  f.eventOptions.onMessage(wpsEvent({
    message: {
      id: 'msg-3',
      type: 'text',
      content: { text: { content: '继续' } },
      sender: { id: 'user-1', type: 'user' },
      reply_to: { sender_id: 'user-2', sender: { id: 'user-2' } },
    },
    quote_msg_id: 'quote-1',
  }));
  await eventually(() => f.accepted.length === 1);
  const message = f.accepted[0];
  assert.equal(message.quoteMessageId, undefined);
  assert.equal(typeof message.replyTo.load, 'function');
  const loaded = await message.replyTo.load({});
  assert.equal(loaded.content, '被引用的原文');
  assert.equal(loaded.messageId, 'quote-1');
  assert.ok(f.calls.some((call) => Array.isArray(call) && call[0] === 'getMessage' && call[2] === 'quote-1'));
  await runtime.stop();
});

test('a failed event connection marks the runtime failed and tears down', async () => {
  const f = fixture({ eventStart: async () => { throw new Error('connect failed'); } });
  const runtime = f.create();
  await assert.rejects(runtime.start(), /connect failed/u);
  assert.equal(runtime.status.ready, false);
  assert.equal(runtime.status.connectionState, 'failed');
  assert.ok(runtime.status.error);
  assert.deepEqual(f.events, ['start', 'stop']);
});
