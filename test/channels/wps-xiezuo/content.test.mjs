import test from 'node:test';
import assert from 'node:assert/strict';

import { parseWpsInboundEvent, parseWpsRecallEvent } from '../../../src/channels/wps-xiezuo/content.mjs';

function wpsEvent({
  chatType = 'p2p',
  chatId = 'chat-1',
  messageId = 'msg-1',
  type = 'text',
  content,
  mentions,
  replyTo,
  sender = { id: 'user-1', type: 'user', extended_attribute: { name: 'Alice' } },
  sendTime = 1767236645,
} = {}) {
  return {
    topic: 'kso.app_chat.message',
    event_id: 'evt-1',
    company_id: 'company-1',
    chat: { id: chatId, type: chatType },
    message: {
      id: messageId,
      type,
      content,
      sender,
      ...(mentions ? { mentions } : {}),
      ...(replyTo ? { reply_to: replyTo } : {}),
    },
    sender,
    send_time: sendTime,
  };
}

test('direct text messages strip the bot <at> tag and normalize identity fields', () => {
  const parsed = parseWpsInboundEvent(wpsEvent({
    content: { text: { content: '<at id="0">Bot</at> /new', type: 'markdown' } },
    mentions: [{ id: '0', type: 'user', identity: { app_id: 'AKdemo', name: 'Bot' } }],
  }), { appId: 'AKdemo' });
  assert.equal(parsed.kind, 'direct');
  assert.equal(parsed.conversationId, 'p2p:chat-1');
  assert.equal(parsed.text, '/new');
  assert.equal(parsed.addressed, true);
  assert.equal(parsed.senderName, 'Alice');
  assert.equal(parsed.senderIsBot, false);
  assert.equal(parsed.timestamp, 1767236645000);
  assert.equal(parsed.messageType, 'text');
});

test('group mentions only address the bot when the identity matches', () => {
  const other = parseWpsInboundEvent(wpsEvent({
    chatType: 'group',
    content: { text: { content: '<at id="0">Bob</at> hi' } },
    mentions: [{ id: '0', type: 'user', identity: { app_id: 'AKother', id: 'sp-other', name: 'Bob' } }],
  }), { appId: 'AKdemo' });
  assert.equal(other.kind, 'group');
  assert.equal(other.addressed, false);
  assert.equal(other.text, '@Bob hi');

  const bot = parseWpsInboundEvent(wpsEvent({
    chatType: 'group',
    content: { text: { content: '<at id="0">Bot</at> /status' } },
    mentions: [{ id: '0', type: 'user', identity: { app_id: 'AKdemo', id: 'sp-bot', name: 'Bot' } }],
  }), { appId: 'AKdemo' });
  assert.equal(bot.addressed, true);
  assert.equal(bot.text, '/status');
});

test('group replies to the bot address it even without a mention', () => {
  const parsed = parseWpsInboundEvent(wpsEvent({
    chatType: 'group',
    content: { text: { content: '继续' } },
    replyTo: { sender_id: 'AKdemo', sender: { id: 'AKdemo' } },
  }), { appId: 'AKdemo' });
  assert.equal(parsed.addressed, true);
  assert.equal(parsed.replyToSenderId, 'AKdemo');
});

test('rich text becomes plain text, removes bot mentions, and collects images and docs', () => {
  const parsed = parseWpsInboundEvent(wpsEvent({
    chatType: 'group',
    type: 'rich_text',
    content: {
      rich_text: {
        elements: [
          {
            type: 'nl',
            elements: [
              { type: 'text', text_content: { content: 'Hello ' } },
              { type: 'mention', mention_content: { text: 'Bot', identity: { app_id: 'AKdemo', type: 'sp' } } },
              { type: 'text', text_content: { content: 'world' } },
            ],
          },
          { type: 'ul', elements: [{ type: 'text', text_content: { content: 'item' } }] },
          { type: 'text', style_text_content: { text: 'bold text' } },
          { type: 'text', link_content: { text: '官网', url: 'https://example.com/docs' } },
          { type: 'image', image_content: { storage_key: 'img-1', name: 'a.png', width: 10, height: 20, size: 30 } },
          {
            type: 'doc',
            doc_content: {
              text: '设计稿',
              file: { id: 'file-1', link_url: 'https://kdocs.cn/l/xyz', link_id: 'xyz' },
            },
          },
        ],
      },
    },
  }), { appId: 'AKdemo' });
  assert.equal(parsed.addressed, true);
  assert.match(parsed.text, /Hello world/u);
  assert.match(parsed.text, /- item/u);
  assert.match(parsed.text, /bold text/u);
  assert.match(parsed.text, /\[官网\]\(https:\/\/example\.com\/docs\)/u);
  assert.match(parsed.text, /设计稿/u);
  assert.deepEqual(parsed.attachments.map((item) => item.kind), ['image', 'file']);
  assert.equal(parsed.attachments[0].storageKey, 'img-1');
  assert.equal(parsed.attachments[1].cloudType, true);
  assert.equal(parsed.attachments[1].linkId, 'xyz');
});

test('image, local file, cloud file and sticker messages produce attachment metadata', () => {
  const image = parseWpsInboundEvent(wpsEvent({
    type: 'image',
    content: { image: { storage_key: 'img-2', name: 'p.png', size: 123, width: 1, height: 2, type: 'image/png' } },
  }), { appId: 'AKdemo' });
  assert.equal(image.attachments[0].kind, 'image');
  assert.equal(image.attachments[0].name, 'p.png');

  const file = parseWpsInboundEvent(wpsEvent({
    type: 'file',
    content: { file: { type: 'local', local: { storage_key: 'file-2', name: 'report.pdf', size: 456 } } },
  }), { appId: 'AKdemo' });
  assert.equal(file.attachments[0].kind, 'file');
  assert.equal(file.attachments[0].storageKey, 'file-2');
  assert.equal(file.attachments[0].size, 456);

  const cloud = parseWpsInboundEvent(wpsEvent({
    type: 'file',
    content: { file: { type: 'cloud', cloud: { id: 'f3', link_url: 'https://kdocs.cn/l/abc', link_id: 'abc' } } },
  }), { appId: 'AKdemo' });
  assert.equal(cloud.attachments[0].cloudType, true);
  assert.match(cloud.text, /云文档/u);
  assert.match(cloud.text, /https:\/\/kdocs\.cn\/l\/abc/u);

  const sticker = parseWpsInboundEvent(wpsEvent({
    type: 'sticker',
    content: { sticker: { image: { storage_key: 'img-3', name: 's.gif' } } },
  }), { appId: 'AKdemo' });
  assert.equal(sticker.attachments[0].kind, 'image');
  assert.equal(sticker.attachments[0].storageKey, 'img-3');
});

test('the bot own messages and malformed chat types are identifiable', () => {
  const own = parseWpsInboundEvent(wpsEvent({
    content: { text: { content: 'echo' } },
    sender: { id: 'AKdemo', type: 'sp' },
  }), { appId: 'AKdemo' });
  assert.equal(own.senderIsBot, true);

  assert.equal(parseWpsInboundEvent({ chat: { id: 'c1', type: 'weird' }, message: { id: 'm1' } }, { appId: 'AKdemo' }), null);
  assert.equal(parseWpsInboundEvent(null, { appId: 'AKdemo' }), null);
});

test('at-all tags and unknown message types remain readable', () => {
  const all = parseWpsInboundEvent(wpsEvent({
    chatType: 'group',
    content: { text: { content: '<at id="1">所有人</at> 开会' } },
    mentions: [{ id: '1', type: 'all' }],
  }), { appId: 'AKdemo' });
  assert.match(all.text, /@所有人/u);

  const unknown = parseWpsInboundEvent(wpsEvent({
    type: 'merge_forward',
    content: { merge_forward: { title: '聊天记录' } },
  }), { appId: 'AKdemo' });
  assert.match(unknown.text, /merge_forward/u);
});

test('recall events parse the flat payload', () => {
  assert.deepEqual(parseWpsRecallEvent({
    chat_id: 'chat-1', id: 'msg-1', company_id: 'company-1', operator: { id: 'user-1' },
  }), { chatId: 'chat-1', messageId: 'msg-1', companyId: 'company-1', operatorId: 'user-1' });
  assert.equal(parseWpsRecallEvent({}), null);
});
