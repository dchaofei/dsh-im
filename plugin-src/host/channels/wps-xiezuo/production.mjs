import { WpsXiezuoConfigStore } from '../../../../src/channels/wps-xiezuo/config-store.mjs';
import { WpsXiezuoController } from '../../../../src/channels/wps-xiezuo/controller.mjs';
import { WpsXiezuoHarnessClient } from '../../../../src/channels/wps-xiezuo/harness-client.mjs';
import { WpsXiezuoRuntime } from '../../../../src/channels/wps-xiezuo/runtime.mjs';
import { WpsXiezuoStateStore } from '../../../../src/channels/wps-xiezuo/state-store.mjs';
import { createTokenProductionController } from '../shared/production.mjs';
import { defaultWpsContextEnhancement } from '../../../../src/channels/wps-xiezuo/context-guidance.mjs';

export function createProductionController(ctx, config = {}, internals = {}) {
  return createTokenProductionController(ctx, config, internals, {
    channel: 'wps-xiezuo',
    ConfigStore: WpsXiezuoConfigStore,
    StateStore: WpsXiezuoStateStore,
    HarnessClient: WpsXiezuoHarnessClient,
    Controller: WpsXiezuoController,
    Runtime: WpsXiezuoRuntime,
    initialContextEnhancement: () => defaultWpsContextEnhancement(),
    runtimeOptions: (channelConfig) => ({
      ...(Number.isFinite(channelConfig.maxAttachmentBytes)
        ? { maxAttachmentBytes: channelConfig.maxAttachmentBytes }
        : {}),
      allowPrivateNetwork: channelConfig.allowPrivateNetwork === true,
      cardStreaming: channelConfig.cardStreaming !== false,
      ...(Number.isFinite(channelConfig.streamIntervalMs)
        ? { streamIntervalMs: channelConfig.streamIntervalMs }
        : {}),
      ...(Number.isFinite(channelConfig.cardTextMaxBytes)
        ? { cardTextMaxBytes: channelConfig.cardTextMaxBytes }
        : {}),
      ...(Number.isFinite(channelConfig.cardDelayMs)
        ? { cardDelayMs: channelConfig.cardDelayMs }
        : {}),
    }),
  });
}
