import test from 'node:test';
import assert from 'node:assert/strict';

import {
  WPSXIEZUO_TEXT_LIMIT,
  applyWpsLineBreaks,
  splitWpsText,
} from '../../../src/channels/wps-xiezuo/text.mjs';

test('single newlines become WPS hard breaks without duplicating existing ones', () => {
  assert.equal(applyWpsLineBreaks('第一行\n第二行'), '第一行  \n第二行');
  assert.equal(applyWpsLineBreaks('第一行  \n第二行'), '第一行  \n第二行');
  assert.equal(applyWpsLineBreaks('a\n\nb'), 'a  \n  \nb');
  assert.equal(applyWpsLineBreaks('没有换行'), '没有换行');
});

test('long replies are split below the WPS character limit', () => {
  const text = Array.from({ length: 400 }, (_, index) => `第${index}行 ${'内容'.repeat(12)}`).join('\n');
  const chunks = splitWpsText(text);
  assert.ok(chunks.length > 1);
  assert.ok(chunks.every((chunk) => chunk.length <= WPSXIEZUO_TEXT_LIMIT));
  assert.ok(chunks.every((chunk) => chunk.trim().length > 0));
  // Every source line is still present somewhere in the outgoing chunks.
  for (const line of text.split('\n')) {
    assert.ok(chunks.some((chunk) => chunk.includes(line)));
  }
});

test('empty and whitespace-only replies produce no messages', () => {
  assert.deepEqual(splitWpsText(''), []);
  assert.deepEqual(splitWpsText('   \n  '), []);
  assert.deepEqual(splitWpsText(null), []);
});

test('code fences stay structurally sound across chunks', () => {
  const code = Array.from({ length: 200 }, (_, index) => `const value${index} = ${index};`).join('\n');
  const text = `说明\n\`\`\`js\n${code}\n\`\`\``;
  const chunks = splitWpsText(text, 600);
  assert.ok(chunks.length > 1);
  for (const chunk of chunks) {
    assert.ok(chunk.length <= 600);
    const fences = chunk.split('\n').filter((line) => /^```/u.test(line)).length;
    // A chunk may start or end with a fence but it must never leave one open.
    if (chunk.includes('```')) assert.equal(fences % 2, 0, `unbalanced fence in:\n${chunk}`);
  }
});
