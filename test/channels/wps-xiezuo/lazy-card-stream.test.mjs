import assert from 'node:assert/strict';
import test from 'node:test';

import { createLazyWpsCardStream } from '../../../src/channels/wps-xiezuo/lazy-card-stream.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeApi({ failCard = false } = {}) {
  const calls = [];
  let cardSequence = 0;
  let textSequence = 0;
  return {
    calls,
    async createMessage(body, options) {
      calls.push({ kind: 'create', body, options });
      if (body?.type === 'card') {
        if (failCard) throw new Error('card create failed');
        cardSequence += 1;
        return { message_id: `card-${cardSequence}` };
      }
      textSequence += 1;
      return { message_id: `text-${textSequence}` };
    },
    async updateMessage(messageId, body, options) {
      calls.push({ kind: 'update', messageId, body, options });
      return {};
    },
  };
}

const quietLogger = { warn() {} };

test('a quick answer finishes before the delay without creating a card', async () => {
  const api = fakeApi();
  const sent = [];
  const stream = createLazyWpsCardStream({
    api, chatId: 'chat-1', target: { chatId: 'chat-1', messageId: 'source-1' },
    logger: quietLogger, delayMs: 50,
    sendText: async (target, text) => { sent.push({ target, text }); return { providerMessageIds: ['text-1'] }; },
  });
  stream.update('中间进度');
  const result = await stream.finish('最终答案');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, '最终答案');
  assert.deepEqual(result.providerMessageIds, ['text-1']);
  assert.equal(api.calls.length, 0, 'no card request was made for a short turn');
  await sleep(80);
  assert.equal(api.calls.length, 0, 'the cancelled timer never opens a card later');
});

test('a quick answer strips inline image markdown before the final text is sent', async () => {
  const api = fakeApi();
  const sent = [];
  const stream = createLazyWpsCardStream({
    api, chatId: 'chat-1', target: { chatId: 'chat-1' },
    logger: quietLogger, delayMs: 50,
    sendText: async (_target, text) => { sent.push(text); return { providerMessageIds: ['text-1'] }; },
  });
  await stream.finish('截图如下：\n\n![页面预览](/tmp/a.png)');
  assert.match(sent[0], /^截图如下：\n\n\[图片：页面预览\]/u);
  assert.equal(sent[0].includes('!['), false);
});


test('after the delay, the latest progress becomes the card and finish still sends text', async () => {
  const api = fakeApi();
  const sent = [];
  const stream = createLazyWpsCardStream({
    api, chatId: 'chat-1', target: { chatId: 'chat-1' },
    logger: quietLogger, delayMs: 10, intervalMs: 5,
    sendText: async (_target, text) => { sent.push(text); return { providerMessageIds: [] }; },
  });
  stream.update('正在使用 bash…');
  await sleep(25);
  const cardCreate = api.calls.find((call) => call.kind === 'create');
  assert.equal(cardCreate.body.type, 'card');
  assert.match(JSON.stringify(cardCreate.body), /正在使用 bash/u);
  stream.update('正在整理结果…');
  await sleep(20);
  const result = await stream.finish('最终答案');
  assert.equal(sent.length, 0, 'the card path delivers the answer as text via its own createMessage');
  const textMessage = api.calls.find((call) => call.kind === 'create' && call.body.type === 'text');
  assert.equal(textMessage.body.content.text.content, '最终答案');
  assert.match(JSON.stringify(result.providerMessageIds), /card-1/u);
});

test('a failed delayed card creation falls back to a text final without throwing', async () => {
  const api = fakeApi({ failCard: true });
  const sent = [];
  const stream = createLazyWpsCardStream({
    api, chatId: 'chat-1', target: { chatId: 'chat-1' },
    logger: quietLogger, delayMs: 5,
    sendText: async (_target, text) => { sent.push(text); return { providerMessageIds: ['text-1'] }; },
  });
  await sleep(20);
  const result = await stream.finish('最终答案');
  assert.equal(sent.length, 1);
  assert.equal(sent[0], '最终答案');
  assert.deepEqual(result.providerMessageIds, ['text-1']);
});

test('beforeInteraction before the delay cancels the pending card', async () => {
  const api = fakeApi();
  const stream = createLazyWpsCardStream({
    api, chatId: 'chat-1', target: { chatId: 'chat-1' },
    logger: quietLogger, delayMs: 20,
    sendText: async () => ({ providerMessageIds: [] }),
  });
  stream.update('进度');
  await stream.beforeInteraction();
  await sleep(40);
  assert.equal(api.calls.length, 0);
});
