import assert from 'node:assert/strict';
import test from 'node:test';

import { sanitizeWpsOutboundMarkdown } from '../../../src/channels/wps-xiezuo/text.mjs';

test('inline image markdown becomes a plain description for WPS', () => {
  assert.equal(
    sanitizeWpsOutboundMarkdown('截图如下：\n\n![Coding Plan 用量分析](/tmp/a.png)\n\n完'),
    '截图如下：\n\n[图片：Coding Plan 用量分析]\n\n完',
  );
  assert.equal(sanitizeWpsOutboundMarkdown('![](/tmp/a.png)'), '[图片]');
});

test('an HTTP image URL becomes a normal link instead of a broken image', () => {
  assert.equal(
    sanitizeWpsOutboundMarkdown('![预览](https://example.com/a.png)'),
    '[图片：预览](https://example.com/a.png)',
  );
});

test('fenced code and inline code that mention image markdown are untouched', () => {
  const text = [
    '```markdown',
    '![示例](/tmp/example.png)',
    '```',
    '`![行内](/tmp/inline.png)`',
    '![真实](/tmp/real.png)',
  ].join('\n');
  assert.equal(
    sanitizeWpsOutboundMarkdown(text),
    [
      '```markdown',
      '![示例](/tmp/example.png)',
      '```',
      '`![行内](/tmp/inline.png)`',
      '[图片：真实]',
    ].join('\n'),
  );
});

test('links to Host-local files become plain labels instead of clickable paths', () => {
  const text = [
    '已截图：',
    '- [codeplan-overview-1.png](</tmp/codeplan-overview-1.png>)',
    '- [另一张](/tmp/b.png)',
    '- [本机文件](file:///tmp/c.png)',
    '- [Coding Plan](https://example.com/codeplan/overview)',
  ].join('\n');
  assert.equal(
    sanitizeWpsOutboundMarkdown(text),
    [
      '已截图：',
      '- codeplan-overview-1.png',
      '- 另一张',
      '- 本机文件',
      '- [Coding Plan](https://example.com/codeplan/overview)',
    ].join('\n'),
  );
});

test('local file links inside code blocks are untouched', () => {
  const text = '```md\n[文件](</tmp/a.png>)\n```\n[文件](</tmp/a.png>)';
  assert.equal(
    sanitizeWpsOutboundMarkdown(text),
    '```md\n[文件](</tmp/a.png>)\n```\n文件',
  );
});

test('text without image markdown is returned unchanged', () => {
  const text = '普通文本 [链接](https://example.com) 和 `![代码]`';
  assert.equal(sanitizeWpsOutboundMarkdown(text), text);
});
