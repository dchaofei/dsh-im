import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  DEFAULT_CONTEXT_ENHANCEMENT_CONFIG,
  validateContextEnhancementConfig,
} from '../../../src/channels/shared/context-enhancement.mjs';
import { BotWorkspaceStore } from '../../../src/channels/shared/bot-workspace-store.mjs';
import { seedInitialContextEnhancement } from '../../../plugin-src/host/channels/shared/production.mjs';
import {
  WPS_DEFAULT_CONTEXT_GUIDANCE,
  defaultWpsContextEnhancement,
} from '../../../src/channels/wps-xiezuo/context-guidance.mjs';

test('the WPS starter guidance is a valid context-enhancement config', () => {
  const config = defaultWpsContextEnhancement();
  assert.equal(WPS_DEFAULT_CONTEXT_GUIDANCE.includes('dsh_im_return_file'), true);
  assert.equal(WPS_DEFAULT_CONTEXT_GUIDANCE.includes('本地文件链接'), true);
  assert.deepEqual(validateContextEnhancementConfig(config), config);
  assert.deepEqual(config.direct.fields, []);
  assert.equal(config.group.enabled, true);
  assert.equal(config.direct.enabled, true);
});

test('seedInitialContextEnhancement applies once and then respects user edits', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'dsh-wps-guidance-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const workspaces = await new BotWorkspaceStore(join(dataDir, 'workspaces.json'), {
    defaultWorkspace: dataDir,
  }).load();
  const botId = 'wpsxiezuo_test';
  await workspaces.ensure(botId, {});
  assert.equal(workspaces.contextEnhancementFor(botId), DEFAULT_CONTEXT_ENHANCEMENT_CONFIG);

  const seeded = await seedInitialContextEnhancement({
    workspaces,
    botId,
    config: defaultWpsContextEnhancement(),
    logger: { warn() {} },
  });
  assert.equal(seeded, true);
  assert.equal(workspaces.contextEnhancementFor(botId).direct.guidance, WPS_DEFAULT_CONTEXT_GUIDANCE);
  assert.equal(workspaces.contextEnhancementFor(botId).group.guidance, WPS_DEFAULT_CONTEXT_GUIDANCE);

  const custom = {
    direct: { enabled: false, fields: [], guidance: 'user edited guidance' },
    group: { enabled: false, fields: ['senderName'], guidance: '' },
  };
  await workspaces.setContextEnhancement(botId, custom, {
    incarnation: workspaces.incarnationFor(botId),
  });
  const seededAgain = await seedInitialContextEnhancement({
    workspaces,
    botId,
    config: defaultWpsContextEnhancement(),
    logger: { warn() {} },
  });
  assert.equal(seededAgain, false);
  assert.deepEqual(workspaces.contextEnhancementFor(botId), custom);
});
