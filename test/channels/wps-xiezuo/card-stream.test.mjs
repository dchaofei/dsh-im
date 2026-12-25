import assert from 'node:assert/strict';
import test from 'node:test';

import { createWpsCardStream } from '../../../src/channels/wps-xiezuo/card-stream.mjs';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function fakeApi({ create, update } = {}) {
  const calls = [];
  let cardSequence = 0;
  let textSequence = 0;
  return {
    calls,
    async createMessage(body, options) {
      calls.push({ kind: 'create', body, options });
      if (create) return create(body, calls);
      if (body?.type === 'card') {
        cardSequence += 1;
        return { message_id: `card-${cardSequence}` };
      }
      textSequence += 1;
      return { message_id: `text-${textSequence}` };
    },
    async updateMessage(messageId, body, options) {
      calls.push({ kind: 'update', messageId, body, options });
      if (update) return update(messageId, body, calls);
      return {};
    },
  };
}

const quietLogger = { warn() {} };

test('streaming updates the progress card and finishes with the answer as a fresh text message', async () => {
  const api = fakeApi();
  const stream = createWpsCardStream({
    api, chatId: 'chat-1', intervalMs: 10, logger: quietLogger,
  });
  await stream.start();
  assert.equal(stream.messageId, 'card-1');
  const initial = api.calls[0];
  assert.equal(initial.kind, 'create');
  assert.equal(initial.body.type, 'card');
  assert.deepEqual(initial.body.receiver, { type: 'chat', receiver_id: 'chat-1' });
  const initialValue = initial.body.content.card.i18n_items[0].value;
  const initialText = initialValue.elements[0].text.text.content;
  assert.match(initialText, /^正在处理…/u);
  assert.match(initialText, /更新于 \d{2}:\d{2}:\d{2}$/u);
  assert.equal(initialValue.header.subtitle, undefined);
  assert.equal(initial.body.content.card.config.processing_state, 'processing');

  stream.update('正在使用工具…');
  stream.update('第一版回答');
  await sleep(40);
  assert.deepEqual(api.calls.map((call) => call.kind), ['create', 'update']);
  const firstUpdate = api.calls[1];
  assert.equal(firstUpdate.messageId, 'card-1');
  assert.equal(firstUpdate.body.type, 'card');
  assert.match(firstUpdate.body.content.card.i18n_items[0].value.elements[0].text.text.content, /^第一版回答/u);

  const result = await stream.finish('最终答案');
  assert.equal(result.presentation, 'wps-xiezuo-card');
  const creates = api.calls.filter((call) => call.kind === 'create');
  assert.equal(creates.length, 2, 'the card plus one fresh answer message');
  const answerMessage = creates.at(-1);
  assert.equal(answerMessage.body.type, 'text');
  assert.equal(answerMessage.body.content.text.content, '最终答案');
  assert.deepEqual(result.providerMessageIds, ['card-1', 'text-1']);
  assert.deepEqual(stream.providerMessageIds, ['card-1', 'text-1']);
  const lastCall = api.calls.at(-1);
  assert.equal(lastCall.kind, 'update');
  assert.equal(lastCall.messageId, 'card-1');
  const lastValue = lastCall.body.content.card.i18n_items[0].value;
  assert.match(lastValue.elements[0].text.text.content, /^⤵️ 最终结果见下方/u);
  assert.equal(lastValue.header.subtitle, undefined);
  assert.equal(lastCall.body.content.card.config.processing_state, 'processed');
});

test('elapsed time is written on the final card, never into the answer text', async () => {
  const api = fakeApi();
  const stream = createWpsCardStream({
    api, chatId: 'chat-1', intervalMs: 10, logger: quietLogger,
  });
  await stream.start();
  const result = await stream.finish('最终答案', { elapsedMs: 332_000 });
  const answerMessage = api.calls.find((call) => call.kind === 'create' && call.body.type === 'text');
  assert.equal(answerMessage.body.content.text.content, '最终答案');
  const finalUpdate = api.calls.filter((call) => call.kind === 'update').at(-1);
  const body = finalUpdate.body.content.card.i18n_items[0].value.elements[0].text.text.content;
  assert.match(body, /^⤵️ 最终结果见下方/u);
  assert.match(body, /⏱ 用时 5 分 32 秒/u);
  assert.match(body, /更新于 \d{2}:\d{2}:\d{2}$/u);
  assert.equal(result.providerMessageIds.some((id) => id.startsWith('text-')), true);
});


test('a long answer marks the card and sends the answer as chunked text messages', async () => {
  const api = fakeApi();
  const answer = '长回答'.repeat(80);
  const stream = createWpsCardStream({
    api, chatId: 'chat-1', intervalMs: 10, maxCardTextBytes: 120, logger: quietLogger,
  });
  await stream.start();
  const result = await stream.finish(answer);
  const creates = api.calls.filter((call) => call.kind === 'create');
  assert.ok(creates.length >= 2);
  assert.equal(creates[0].body.type, 'card');
  assert.equal(creates.slice(1).every((call) => call.body.type === 'text'), true);
  const text = creates.slice(1).map((call) => call.body.content.text.content).join('');
  assert.equal(text, answer);
  assert.equal(result.providerMessageIds[0], 'card-1');
  assert.equal(result.providerMessageIds.length, creates.length);
  const updates = api.calls.filter((call) => call.kind === 'update');
  assert.equal(updates.length, 2);
  const marker = updates[0].body.content.card.i18n_items[0].value.elements[0].text.text.content;
  assert.match(marker, /^⏳ 正在输出最终结果…/u);
  assert.match(marker, /更新于 \d{2}:\d{2}:\d{2}$/u);
  assert.equal(updates[0].body.content.card.i18n_items[0].value.header.subtitle, undefined);
  assert.equal(updates[0].body.content.card.config.processing_state, 'processing');
  const lastUpdate = updates.at(-1);
  assert.equal(lastUpdate.body.content.card.i18n_items[0].value.header.subtitle, undefined);
  assert.equal(lastUpdate.body.content.card.config.processing_state, 'processed');
  const firstUpdateIndex = api.calls.indexOf(updates[0]);
  const lastUpdateIndex = api.calls.indexOf(lastUpdate);
  const textIndexes = api.calls
    .map((call, index) => (call.kind === 'create' && call.body.type === 'text' ? index : -1))
    .filter((index) => index >= 0);
  assert.ok(textIndexes.length >= 1);
  assert.ok(textIndexes.every((index) => index > firstUpdateIndex && index < lastUpdateIndex),
    'the card stays in its generating state until every text chunk is sent');
});

test('a failed turn marks the card with an error state', async () => {
  const api = fakeApi();
  const stream = createWpsCardStream({
    api, chatId: 'chat-1', intervalMs: 10, logger: quietLogger,
  });
  await stream.start();
  const result = await stream.fail('处理失败，参考编号 MF-12345678');
  assert.equal(result.presentation, 'wps-xiezuo-card');
  const last = api.calls.at(-1);
  assert.equal(last.kind, 'update');
  assert.equal(last.messageId, 'card-1');
  const value = last.body.content.card.i18n_items[0].value;
  assert.equal(value.header.subtitle, undefined);
  assert.equal(last.body.content.card.config.processing_state, 'processed');
  assert.match(value.elements[0].text.text.content, /^❌ 出错/u);
  assert.match(value.elements[0].text.text.content, /MF-12345678/u);
});

test('failed progress-card updates do not lose the final answer text', async () => {
  let failUpdates = false;
  const api = fakeApi({
    update() {
      if (failUpdates) throw Object.assign(new Error('update rejected'), { code: 'wps-api-failed' });
      return {};
    },
  });
  const warnings = [];
  const stream = createWpsCardStream({
    api, chatId: 'chat-1', intervalMs: 10, logger: { warn: (...args) => warnings.push(args) },
  });
  await stream.start();
  failUpdates = true;
  stream.update('中间进度');
  await sleep(40);
  assert.equal(warnings.length, 1);
  const result = await stream.finish('最终答案');
  assert.ok(warnings.length >= 2);
  const message = api.calls.find((call) => call.kind === 'create' && call.body.type === 'text');
  assert.equal(message.body.content.text.content, '最终答案');
  assert.match(JSON.stringify(result.providerMessageIds), /text-1/u);
});

test('beforeInteraction retires the old card and the next frames use a fresh card', async () => {
  const api = fakeApi();
  const stream = createWpsCardStream({
    api, chatId: 'chat-1', intervalMs: 10, logger: quietLogger,
  });
  await stream.start();
  stream.update('处理中');
  await sleep(30);
  await stream.beforeInteraction();
  const marker = api.calls.at(-1);
  assert.equal(marker.kind, 'update');
  assert.equal(marker.messageId, 'card-1');
  assert.match(JSON.stringify(marker.body), /等待你的回复/u);
  assert.equal(stream.messageId, null);

  stream.update('新的回答');
  await sleep(30);
  const newCard = api.calls.filter((call) => call.kind === 'create').at(-1);
  assert.equal(newCard.body.type, 'card');
  assert.match(JSON.stringify(newCard.body), /新的回答/u);
  const result = await stream.finish('最终回答');
  assert.equal(result.providerMessageIds[0], 'card-1');
  assert.ok(result.providerMessageIds.includes('card-2'));
  assert.ok(result.providerMessageIds.length >= 3, 'the fresh text answer has its own message id');
  assert.equal(api.calls.some((call) => call.kind === 'create' && call.body.type === 'text'
    && call.body.content.text.content === '最终回答'), true);
});

test('a failed initial card creation rejects so the bridge can fall back to text', async () => {
  const api = fakeApi({
    create() {
      throw Object.assign(new Error('card message rejected'), { code: 'wps-api-failed' });
    },
  });
  const stream = createWpsCardStream({ api, chatId: 'chat-1', logger: quietLogger });
  await assert.rejects(stream.start(), /card message rejected/u);
});
