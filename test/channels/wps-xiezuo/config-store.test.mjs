import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  deriveWpsXiezuoBotIdentity,
  maskWpsXiezuoAppId,
  WpsXiezuoConfigStore,
} from '../../../src/channels/wps-xiezuo/config-store.mjs';

test('WPS identity derivation is stable and hash-shaped', () => {
  const first = deriveWpsXiezuoBotIdentity('AKdemo');
  const second = deriveWpsXiezuoBotIdentity('AKdemo');
  assert.deepEqual(first, second);
  assert.match(first.botId, /^wpsxiezuo_[a-f0-9]{24}$/u);
  assert.match(first.tokenRef, /^DSH_WPS_XIEZUO_SECRET_[A-F0-9]{24}$/u);
  assert.notDeepEqual(first, deriveWpsXiezuoBotIdentity('AKother'));
  assert.equal(maskWpsXiezuoAppId('AK1234567890'), 'AK1234••••7890');
  assert.equal(maskWpsXiezuoAppId(''), 'WPS 协作');
});

test('config store persists the app id and optional base URL without the secret', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-wps-config-'));
  try {
    const path = join(root, 'config.json');
    const identity = deriveWpsXiezuoBotIdentity('AKdemo');
    const store = await new WpsXiezuoConfigStore(path).load();
    const now = new Date().toISOString();
    const saved = await store.save({
      botId: identity.botId,
      platformId: 'AKdemo',
      tokenRef: identity.tokenRef,
      name: 'WPS 协作',
      username: null,
      baseUrl: 'https://gateway.example.com/openapi/',
      createdAt: now,
      connectedAt: now,
    });
    assert.equal(saved.botId, identity.botId);
    assert.equal(saved.platformId, 'AKdemo');
    assert.equal(saved.baseUrl, 'https://gateway.example.com/openapi');
    assert.equal(JSON.stringify(saved).includes('secret'), false, 'config holds only the secret reference');

    const reloaded = await new WpsXiezuoConfigStore(path).load();
    assert.deepEqual(reloaded.get(identity.botId), saved);
    await assert.rejects(store.save({ ...saved, baseUrl: 'ftp://gateway.example.com' }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
