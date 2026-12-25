import assert from 'node:assert/strict';
import test from 'node:test';

import {
  WPSXIEZUO_CARD_TEXT_MAX_BYTES,
  buildWpsCardContent,
  buildWpsCardMessage,
  buildWpsCardUpdate,
  cardTextBytes,
  fitWpsCardText,
  wpsCardContentBytes,
} from '../../../src/channels/wps-xiezuo/card.mjs';

test('card content follows the WPS config, i18n_items and text-component shape', () => {
  const content = buildWpsCardContent('你好，WPS');
  assert.deepEqual(content.card.config, { shared_card: true, width_mode: 'fill' });
  assert.equal(content.card.i18n_items.length, 1);
  const item = content.card.i18n_items[0];
  assert.equal(item.key, 'zh-CN');
  assert.equal(item.value.header.title.tag, 'text');
  assert.equal(item.value.header.title.text.type, 'plain');
  assert.equal(item.value.header.title.text.content, 'WPS 协作');
  assert.equal(item.value.elements.length, 1);
  const component = item.value.elements[0].text;
  assert.equal(component.tag, 'text');
  assert.equal(component.text.type, 'markdown');
  assert.equal(component.text.content, '你好，WPS');
  assert.ok(wpsCardContentBytes(content) < 5_000);
});

test('card text is truncated on code-point boundaries to fit the byte budget', () => {
  const long = '中文😀'.repeat(300);
  const fitted = fitWpsCardText(long, { maxBytes: 200 });
  assert.equal(fitted.fits, false);
  assert.ok(cardTextBytes(fitted.text) <= 200);
  assert.ok(fitted.text.endsWith('…'));
  assert.equal(/[\uD800-\uDFFF]/u.test(fitted.text.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/gu, '')), false, 'no lone surrogate');
  const short = fitWpsCardText('hello', { maxBytes: 200 });
  assert.deepEqual(short, { fits: true, text: 'hello' });
  assert.ok(cardTextBytes(fitWpsCardText(long, { maxBytes: WPSXIEZUO_CARD_TEXT_MAX_BYTES }).text) <= WPSXIEZUO_CARD_TEXT_MAX_BYTES);
});

test('card status uses an optional header subtitle and the native processing_state flag', () => {
  const update = buildWpsCardUpdate({
    text: 'hello', status: '⏳ 正在生成…', processingState: 'processing',
  });
  const value = update.content.card.i18n_items[0].value;
  assert.equal(update.content.card.config.processing_state, 'processing');
  assert.equal(value.header.title.text.content, 'WPS 协作');
  assert.equal(value.header.subtitle.tag, 'text');
  assert.equal(value.header.subtitle.text.type, 'plain');
  assert.equal(value.header.subtitle.text.content, '⏳ 正在生成…');
  assert.equal(value.elements[0].text.text.content, 'hello');
});

test('card message and update builders share the same content envelope', () => {
  const message = buildWpsCardMessage({ chatId: 'chat-1', text: 'hello' });
  assert.equal(message.type, 'card');
  assert.deepEqual(message.receiver, { type: 'chat', receiver_id: 'chat-1' });
  const update = buildWpsCardUpdate({ text: 'hello' });
  assert.equal(update.type, 'card');
  assert.deepEqual(update.content, message.content);
  assert.throws(() => buildWpsCardMessage({ text: 'hello' }), /chatId/u);
});
