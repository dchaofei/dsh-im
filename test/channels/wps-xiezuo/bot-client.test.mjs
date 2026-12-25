import assert from 'node:assert/strict';
import test from 'node:test';

import { WpsXiezuoBotClient } from '../../../src/channels/wps-xiezuo/bot-client.mjs';

function fakeApi() {
  const calls = [];
  let next = 0;
  const record = (kind, ...args) => {
    calls.push({ kind, args });
    next += 1;
    return { message_id: `m${next}` };
  };
  return {
    calls,
    async replyMessage(chatId, messageId, body, options) {
      return record('reply', chatId, messageId, body, options);
    },
    async createMessage(body, options) {
      return record('create', body, options);
    },
    async updateMessage(messageId, body, options) {
      calls.push({ kind: 'update', messageId, body, options });
      return {};
    },
    async uploadResource(input) {
      calls.push({ kind: 'upload', input });
      return { storageKey: 'storage-1' };
    },
    async addReaction(chatId, messageId, reaction, options) {
      calls.push({ kind: 'addReaction', chatId, messageId, reaction, options });
    },
    async removeReaction(chatId, messageId, reaction, options) {
      calls.push({ kind: 'removeReaction', chatId, messageId, reaction, options });
    },
    async recallMessage(messageId, options) {
      calls.push({ kind: 'recall', messageId, options });
    },
  };
}

test('sendText replies to the source message first and splits long text into chat messages', async () => {
  const api = fakeApi();
  const bot = new WpsXiezuoBotClient({ api, appId: 'AKdemo', logger: { warn() {} } });
  const text = Array.from({ length: 250 }, (_, index) => `第${index}行 ${'内容'.repeat(8)}`).join('\n');
  const result = await bot.sendText({ chatId: 'chat-1', messageId: 'source-1' }, text);
  const sends = api.calls.filter((call) => call.kind === 'reply' || call.kind === 'create');
  assert.ok(sends.length > 1);
  assert.equal(sends[0].kind, 'reply');
  assert.equal(sends[0].args[0], 'chat-1');
  assert.equal(sends[0].args[1], 'source-1');
  assert.equal(sends[0].args[2].type, 'text');
  assert.equal(sends[0].args[2].content.text.type, 'markdown');
  assert.equal(sends.slice(1).every((call) => call.kind === 'create'), true);
  assert.equal(sends.slice(1).every((call) => call.args[0].receiver.type === 'chat'
    && call.args[0].receiver.receiver_id === 'chat-1'), true);
  assert.equal(sends.every((call) => (call.kind === 'reply' ? call.args[2].content.text.content : call.args[0].content.text.content).length <= 5000), true);
  assert.equal(result.providerMessageIds.length, sends.length);
});

test('sendText without a source message creates an ordinary chat message', async () => {
  const api = fakeApi();
  const bot = new WpsXiezuoBotClient({ api, appId: 'AKdemo' });
  const result = await bot.sendText({ chatId: 'chat-1' }, 'hello');
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].kind, 'create');
  assert.deepEqual(api.calls[0].args[0], {
    type: 'text',
    receiver: { type: 'chat', receiver_id: 'chat-1' },
    content: { text: { content: 'hello', type: 'markdown' } },
  });
  assert.deepEqual(result.providerMessageIds, ['m1']);
  await assert.rejects(bot.sendText({}, 'x'), (error) => error.code === 'invalid-target');
});

test('sendFile and sendImage upload bytes and create native messages', async () => {
  const api = fakeApi();
  const bot = new WpsXiezuoBotClient({ api, appId: 'AKdemo' });
  const file = { fileName: 'report.txt', mediaType: 'text/plain', size: 3, bytes: Buffer.from('abc') };
  const sentFile = await bot.sendFile({ chatId: 'chat-1' }, file);
  assert.deepEqual(sentFile.providerMessageIds, ['m1']);
  const fileUpload = api.calls.find((call) => call.kind === 'upload');
  assert.equal(fileUpload.input.fileName, 'report.txt');
  assert.equal(fileUpload.input.checksum.length, 64);
  const fileMessage = api.calls.find((call) => call.kind === 'create').args[0];
  assert.deepEqual(fileMessage, {
    type: 'file',
    receiver: { type: 'chat', receiver_id: 'chat-1' },
    content: { file: { type: 'local', local: { name: 'report.txt', size: 3, storage_key: 'storage-1' } } },
  });

  const sentImage = await bot.sendImage({ chatId: 'chat-1' }, {
    fileName: 'a.png', mediaType: 'image/png', size: 3, bytes: Buffer.from('png'),
  });
  assert.deepEqual(sentImage.providerMessageIds, ['m2']);
  const imageMessage = api.calls.filter((call) => call.kind === 'create').at(-1).args[0];
  assert.equal(imageMessage.type, 'image');
  assert.equal(imageMessage.content.image.storage_key, 'storage-1');
  assert.equal(imageMessage.content.image.type, 'image/png');
});

test('reactions are best-effort and recall uses the WPS message id', async () => {
  const api = fakeApi();
  const bot = new WpsXiezuoBotClient({ api, appId: 'AKdemo' });
  const handle = await bot.addReaction({ chatId: 'chat-1', messageId: 'm1' }, 'emoji_busy');
  assert.equal(handle, 'emoji_busy', 'the adapter returns a handle so the shared lifecycle can clear it');
  await bot.removeReaction({ chatId: 'chat-1', messageId: 'm1' }, handle);
  await bot.deleteMessage({ chatId: 'chat-1' }, 'm1');
  assert.deepEqual(api.calls.map((call) => call.kind), ['addReaction', 'removeReaction', 'recall']);
  await bot.addReaction({ chatId: 'chat-1' }, 'emoji_busy');
  assert.equal(api.calls.length, 3, 'a target without a message id is skipped');
  assert.equal(await bot.addReaction({ chatId: 'chat-1', messageId: 'm1' }, 'emoji_busy'),
    'emoji_busy', 'a duplicate busy mark still returns the handle needed for cleanup');
  await bot.removeReaction({ chatId: 'chat-1', messageId: 'm1' }, 'emoji_busy');
  assert.deepEqual(api.calls.slice(-2).map((call) => call.kind), ['addReaction', 'removeReaction']);
});

test('openStream creates a WPS card and drives it through the returned stream', async () => {
  const api = fakeApi();
  const bot = new WpsXiezuoBotClient({
    api, appId: 'AKdemo', logger: { warn() {} }, streamIntervalMs: 10, cardDelayMs: 5,
  });
  const stream = await bot.openStream({ chatId: 'chat-1', messageId: 'source-1' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const initial = api.calls.find((call) => call.kind === 'create');
  assert.equal(initial.args[0].type, 'card');
  assert.deepEqual(initial.args[0].receiver, { type: 'chat', receiver_id: 'chat-1' });
  assert.equal(stream.messageId, 'm1');
  stream.update('中间进度');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(api.calls.some((call) => call.kind === 'update' && call.messageId === 'm1'), true);
  const result = await stream.finish('最终答案');
  assert.deepEqual(result.providerMessageIds, ['m1', 'm2']);
  const created = api.calls.filter((call) => call.kind === 'create');
  assert.equal(created.length, 2, 'the card plus one fresh final-answer message');
  assert.equal(created[1].args[0].type, 'text');
  assert.equal(created[1].args[0].content.text.content, '最终答案');
  assert.equal(api.calls.filter((call) => call.kind === 'recall').length, 0,
    'the progress card is kept, not recalled');
});
