import assert from 'node:assert/strict';
import test from 'node:test';

import { normalizeDeliveryTarget, supportsDeliveryChannel } from '../../../plugin-src/host/delivery-adapter.mjs';
import {
  deliverySuggestionFromConversationKey,
  privateDeliverySuggestionFromConversationKey,
} from '../../../plugin-src/host/delivery-suggestions.mjs';

test('WPS delivery targets keep their chat id for direct and group chats', () => {
  assert.equal(supportsDeliveryChannel('wps-xiezuo'), true);
  assert.deepEqual(normalizeDeliveryTarget('wps-xiezuo', {
    targetId: 't1', name: '老板', kind: 'user', route: { chatId: 'chat-1' },
  }), { targetId: 't1', name: '老板', kind: 'user', route: { chatId: 'chat-1' } });
  assert.deepEqual(normalizeDeliveryTarget('wps-xiezuo', {
    targetId: 't2', name: '群', kind: 'group', route: { chatId: 'chat-2' },
  }), { targetId: 't2', name: '群', kind: 'group', route: { chatId: 'chat-2' } });
  assert.throws(() => normalizeDeliveryTarget('wps-xiezuo', {
    targetId: 't3', name: 'x', kind: 'thread', route: { chatId: 'chat-3' },
  }), /not supported/u);
  assert.throws(() => normalizeDeliveryTarget('wps-xiezuo', {
    targetId: 't4', name: 'x', kind: 'user', route: { chatId: ' chat-1 ' },
  }), /route.chatId/u);
});

test('WPS conversation keys suggest stable delivery routes and private sync eligibility', () => {
  assert.deepEqual(deliverySuggestionFromConversationKey('wps-xiezuo', 'p2p:chat-1'), {
    kind: 'user', route: { chatId: 'chat-1' },
  });
  assert.deepEqual(deliverySuggestionFromConversationKey('wps-xiezuo', 'group:chat-2'), {
    kind: 'group', route: { chatId: 'chat-2' },
  });
  assert.deepEqual(privateDeliverySuggestionFromConversationKey('wps-xiezuo', 'p2p:chat-1'), {
    kind: 'user', route: { chatId: 'chat-1' },
  });
  assert.equal(privateDeliverySuggestionFromConversationKey('wps-xiezuo', 'group:chat-2'), null);
  assert.equal(deliverySuggestionFromConversationKey('wps-xiezuo', 'p2p:bad:key'), null);
});
