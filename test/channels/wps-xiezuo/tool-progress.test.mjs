import assert from 'node:assert/strict';
import test from 'node:test';

import { formatWpsToolProgress } from '../../../src/channels/wps-xiezuo/tool-progress.mjs';

test('a shell tool uses its description as the DSH-style status', () => {
  const message = formatWpsToolProgress('Bash', JSON.stringify({
    command: 'srecli ...', description: '按小时对比错误日志量判断是否异常升高',
  }));
  assert.equal(message, '运行命令 · 按小时对比错误日志量判断是否异常升高');
});

test('a non-shell tool keeps its name alongside its description', () => {
  assert.equal(
    formatWpsToolProgress('Read', JSON.stringify({ file_path: '/tmp/a.md', description: '查看报告' })),
    '正在使用Read · 查看报告',
  );
});

test('a tool without a description keeps the old status', () => {
  assert.equal(formatWpsToolProgress('Bash', JSON.stringify({ command: 'ls' })), '正在使用Bash…');
});
