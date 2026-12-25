/**
 * WPS 协作 inbound content normalization.
 *
 * Pure functions only: SDK events are untrusted data, so parsing never makes
 * network calls. Runtime wraps these values into lazy attachment sources.
 */

const MAX_DEPTH = 16;
const BOT_MENTION_PREFIX = /^(?:wps-xiezuo:|wps:|user:)/iu;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cleanString(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function readString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function parseMaybeJson(value) {
  if (isRecord(value)) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return null;
    try {
      const parsed = JSON.parse(trimmed);
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

function normalizeIdentity(value) {
  const raw = cleanString(value);
  return raw ? raw.replace(BOT_MENTION_PREFIX, '') : '';
}

function uniquePush(list, seen, item) {
  const key = JSON.stringify(item);
  if (seen.has(key)) return;
  seen.add(key);
  list.push(item);
}

function collectMentionsFromRichText(content) {
  const out = [];
  const seen = new Set();
  const push = (type, id) => {
    const normalized = normalizeIdentity(id);
    if (!normalized) return;
    uniquePush(out, seen, { type: type || 'mention', id: normalized });
  };
  const visit = (node, depth) => {
    if (depth > MAX_DEPTH || node == null) return;
    if (typeof node === 'string') {
      const parsed = parseMaybeJson(node);
      if (parsed) visit(parsed, depth + 1);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth + 1);
      return;
    }
    if (!isRecord(node)) return;
    const el = node;
    const elType = typeof el.type === 'string' ? el.type.toLowerCase() : '';
    if (isRecord(el.mention_content)) {
      const mention = el.mention_content;
      const identity = isRecord(mention.identity) ? mention.identity : null;
      if (identity) {
        const type = readString(identity.type, mention.type, elType, 'mention').toLowerCase();
        const appId = readString(identity.app_id);
        const id = readString(identity.id);
        for (const candidate of [appId, id]) {
          if (candidate) push(type, candidate);
        }
        if (type === 'sp' && !appId && !id) push('sp', '__sp_empty__');
      }
    } else if (elType === 'mention') {
      for (const candidate of [readString(el.app_id), readString(el.id)]) {
        if (candidate) push('mention', candidate);
      }
    }
    for (const value of Object.values(el)) visit(value, depth + 1);
  };
  visit(content, 0);
  return out;
}

/** Candidate mention identities from the top-level `message.mentions` array. */
function collectTopLevelMentions(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  const seen = new Set();
  for (const item of input) {
    if (!isRecord(item)) continue;
    const type = readString(item.type, item.identity?.type, 'mention').toLowerCase();
    const candidates = [
      readString(item.id),
      readString(item.user_id, item.userId, item.open_id),
      readString(item.identity?.app_id),
      readString(item.identity?.id),
    ];
    for (const candidate of candidates) {
      const normalized = normalizeIdentity(candidate);
      if (normalized) uniquePush(out, seen, { type, id: normalized });
    }
  }
  return out;
}

function mentionsMatchBotId(mentions, appId) {
  const target = normalizeIdentity(appId);
  if (!target) return false;
  return mentions.some((mention) => mention.id !== '__sp_empty__' && normalizeIdentity(mention.id) === target);
}

function isRichTextBotMentionFallback(mentions) {
  const spMentions = mentions.filter((mention) => mention.type === 'sp');
  if (spMentions.length === 1) return true;
  const userMentions = mentions.filter((mention) => mention.type === 'user');
  const mentionTyped = mentions.filter((mention) => mention.type === 'mention' && mention.id !== '__sp_empty__');
  return userMentions.length === 0 && mentionTyped.length === 1;
}

function isDirectChat(chatType) {
  return chatType === 'p2p' || chatType === 'single' || chatType === 'direct';
}

function replySenderId(message) {
  const replyTo = isRecord(message?.reply_to) ? message.reply_to : {};
  if (isRecord(replyTo.sender)) {
    const id = readString(replyTo.sender.id);
    if (id) return id;
  }
  const flat = readString(replyTo.sender_id, replyTo.senderId);
  return flat || undefined;
}

function collectTextFromUnknown(value, out = [], depth = 0) {
  if (depth > MAX_DEPTH || value == null) return out;
  if (typeof value === 'string') {
    if (value.trim()) out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectTextFromUnknown(item, out, depth + 1);
    return out;
  }
  if (!isRecord(value)) return out;
  if (value.type === 'text' && isRecord(value.text) && typeof value.text.content === 'string') {
    out.push(value.text.content);
  }
  if (typeof value.text === 'string') out.push(value.text);
  if (typeof value.content === 'string' && !value.type) out.push(value.content);
  for (const [key, child] of Object.entries(value)) {
    if (key === 'text') continue;
    if (key === 'i18n_items' || key === 'elements' || key === 'header' || key === 'value') {
      collectTextFromUnknown(child, out, depth + 1);
    }
  }
  return out;
}

function readElementText(el) {
  if (!isRecord(el)) return '';
  if (isRecord(el.text_content) && typeof el.text_content.content === 'string') {
    return el.text_content.content;
  }
  const styled = el.style_text_content ?? el.style_content;
  if (isRecord(styled) && typeof styled.text === 'string') return styled.text;
  if (isRecord(el.mention_content) && typeof el.mention_content.text === 'string') return el.mention_content.text;
  if (typeof el.text === 'string') return el.text;
  if (typeof el.content === 'string') return el.content;
  if (isRecord(el.content)) {
    if (typeof el.content.text === 'string') return el.content.text;
    if (typeof el.content.content === 'string') return el.content.content;
  }
  return '';
}

function mentionMatchesBot(el, appId) {
  const mention = el?.mention_content;
  const identity = isRecord(mention) && isRecord(mention.identity) ? mention.identity : null;
  if (!identity) return false;
  const target = normalizeIdentity(appId);
  return [identity.app_id, identity.id]
    .map(normalizeIdentity)
    .some((candidate) => candidate && candidate === target);
}

function createRichTextWalker(appId) {
  const images = [];
  const files = [];
  const seenAttachments = new Set();

  function addAttachment(target, item) {
    uniquePush(target, seenAttachments, item);
  }

  function inlineLeaf(el) {
    if (!isRecord(el)) return '';
    const elType = typeof el.type === 'string' ? el.type.toLowerCase() : '';
    if (isRecord(el.link_content)) {
      const text = readString(el.link_content.text);
      const url = readString(el.link_content.url);
      if (text && url) return `[${text}](${url})`;
      return text || url;
    }
    if (isRecord(el.mention_content)) {
      if (mentionMatchesBot(el, appId)) return '';
      const text = readString(el.mention_content.text, el.mention_content.identity?.name);
      return text ? `@${text.replace(/^@/u, '')}` : '';
    }
    if (isRecord(el.image_content) || elType === 'image' || elType === 'custom_emoji') {
      const image = isRecord(el.image_content) ? el.image_content : el;
      const storageKey = readString(image.storage_key, image.key, image.file_id);
      if (storageKey) {
        addAttachment(images, {
          kind: 'image',
          storageKey,
          name: readString(image.name, el.alt_text) || undefined,
          size: Number.isFinite(image.size) ? image.size : undefined,
          width: Number.isFinite(image.width) ? image.width : undefined,
          height: Number.isFinite(image.height) ? image.height : undefined,
          mediaType: cleanString(image.type) ?? undefined,
        });
      }
      return readString(el.alt_text);
    }
    if (isRecord(el.doc_content) || elType === 'doc') {
      const doc = isRecord(el.doc_content) ? el.doc_content : el;
      const file = isRecord(doc.file) ? doc.file : {};
      const id = readString(file.id, doc.file_id);
      const linkUrl = readString(file.link_url, doc.link_url);
      const linkId = readString(file.link_id, doc.link_id);
      const name = readString(doc.text, el.alt_text) || '文档';
      if (id || linkUrl || linkId) {
        addAttachment(files, {
          kind: 'file',
          cloudType: true,
          name,
          fileId: id || undefined,
          linkUrl: linkUrl || undefined,
          linkId: linkId || undefined,
        });
      }
      return name;
    }
    return readElementText(el);
  }

  function inlineChildren(elements) {
    let text = '';
    for (const el of elements) {
      if (!isRecord(el)) continue;
      const elType = typeof el.type === 'string' ? el.type.toLowerCase() : '';
      if (Array.isArray(el.elements) && el.elements.length > 0 && elType !== 'code_block') {
        text += inlineChildren(el.elements);
      } else {
        text += inlineLeaf(el);
      }
    }
    return text;
  }

  function readCodeBlock(el) {
    if (isRecord(el.code_content)) {
      const code = readString(el.code_content.content, el.code_content.text);
      if (code) return code;
    }
    if (typeof el.code === 'string' && el.code.trim()) return el.code;
    if (Array.isArray(el.elements)) return inlineChildren(el.elements);
    return '';
  }

  function collectElements(elements, depth = 0) {
    const lines = [];
    if (!Array.isArray(elements) || depth > MAX_DEPTH) return lines;
    for (const el of elements) {
      if (!isRecord(el)) continue;
      const elType = typeof el.type === 'string' ? el.type.toLowerCase() : '';
      if (elType === 'ol' || elType === 'ul' || elType === 'nl') {
        const inline = inlineChildren(Array.isArray(el.elements) ? el.elements : []);
        if (inline.trim()) lines.push(elType === 'nl' ? inline : `- ${inline}`);
        continue;
      }
      if (elType === 'code_block' || isRecord(el.code_content)) {
        const code = readCodeBlock(el);
        if (code) lines.push(code);
        continue;
      }
      if (isRecord(el.doc_content) || elType === 'doc') {
        const text = inlineLeaf(el);
        if (text) lines.push(text);
        continue;
      }
      if (isRecord(el.image_content)) {
        const text = inlineLeaf(el);
        if (text) lines.push(text);
        continue;
      }
      if (Array.isArray(el.elements) && el.elements.length > 0) {
        lines.push(...collectElements(el.elements, depth + 1));
        continue;
      }
      const leaf = inlineLeaf(el);
      if (leaf.trim()) lines.push(leaf);
    }
    return lines;
  }

  return {
    walk(content) {
      const roots = richTextRoots(content);
      const lines = collectElements(roots);
      return {
        text: lines.join('\n').trim(),
        images,
        files,
      };
    },
  };
}

function richTextRoots(content) {
  if (!isRecord(content)) return [];
  const records = [content];
  const richRaw = content.rich_text;
  const rich = parseMaybeJson(richRaw) ?? (isRecord(richRaw) ? richRaw : null);
  if (rich) {
    const nested = parseMaybeJson(rich.content);
    if (nested) records.push(nested);
    records.push(rich);
  }
  for (const record of records) {
    if (Array.isArray(record.elements) && record.elements.length > 0) return record.elements;
    if (Array.isArray(record.blocks) && record.blocks.length > 0) return record.blocks;
    if (Array.isArray(record.paragraphs) && record.paragraphs.length > 0) return record.paragraphs;
  }
  return [];
}

function mentionIndexFromTopLevel(mentions) {
  const index = new Map();
  if (!Array.isArray(mentions)) return index;
  for (const item of mentions) {
    if (!isRecord(item)) continue;
    const id = readString(item.id);
    if (!id) continue;
    const identity = isRecord(item.identity) ? item.identity : {};
    index.set(id, {
      name: readString(identity.name, item.name),
      isBot: false,
      candidates: [item.id, item.user_id, item.userId, item.open_id, identity.app_id, identity.id]
        .map(normalizeIdentity)
        .filter(Boolean),
    });
  }
  return index;
}

function cleanAtTags(text, mentions, appId) {
  if (typeof text !== 'string' || !text.includes('<at')) return text;
  const target = normalizeIdentity(appId);
  const index = mentionIndexFromTopLevel(mentions);
  return text.replace(/<at\b([^>]*)>([\s\S]*?)<\/at>/giu, (whole, attributes, inner) => {
    const idMatch = /\bid\s*=\s*["']?([^"'\s>]+)/iu.exec(attributes);
    const id = idMatch?.[1] ?? '';
    const entry = index.get(id);
    const label = (entry?.name || inner || '').trim();
    const bot = entry
      ? entry.candidates.includes(target)
      : false;
    if (bot || id === '1') return id === '1' ? `@${label || '所有人'}` : '';
    return label ? `@${label}` : '';
  });
}

function parseImageAttachment(image) {
  if (!isRecord(image)) return null;
  const storageKey = readString(image.storage_key, image.key, image.file_id);
  if (!storageKey) return null;
  return {
    kind: 'image',
    storageKey,
    name: readString(image.name) || undefined,
    size: Number.isFinite(image.size) ? image.size : undefined,
    width: Number.isFinite(image.width) ? image.width : undefined,
    height: Number.isFinite(image.height) ? image.height : undefined,
    mediaType: cleanString(image.type) ?? undefined,
  };
}

function parseFileAttachment(file) {
  if (!isRecord(file)) return null;
  const local = isRecord(file.local) ? file.local : null;
  const cloud = isRecord(file.cloud) ? file.cloud : null;
  const type = cleanString(file.type)?.toLowerCase();
  if (type === 'cloud' || cloud) {
    if (!cloud) return null;
    const linkUrl = readString(cloud.link_url);
    const linkId = readString(cloud.link_id);
    if (!linkUrl && !linkId) return null;
    return {
      kind: 'file',
      cloudType: true,
      name: readString(file.name, cloud.name) || '云文档',
      fileId: readString(cloud.id) || undefined,
      linkUrl: linkUrl || undefined,
      linkId: linkId || undefined,
    };
  }
  const source = local ?? (file.storage_key ? file : null);
  if (!source) return null;
  const storageKey = readString(source.storage_key, file.storage_key, file.file_id);
  if (!storageKey) return null;
  return {
    kind: 'file',
    storageKey,
    name: readString(source.name, file.name) || 'file',
    size: Number.isFinite(source.size) ? source.size : (Number.isFinite(file.size) ? file.size : undefined),
    mediaType: cleanString(source.type, file.type) ?? undefined,
  };
}

/**
 * Parse one inbound `kso.app_chat.message` data payload.
 * Returns null for malformed or unknown chat types; callers acknowledge the
 * event either way so WPS does not redeliver it forever.
 */
export function parseWpsInboundEvent(event, { appId } = {}) {
  if (!isRecord(event)) return null;
  const chat = isRecord(event.chat) ? event.chat : null;
  const message = isRecord(event.message) ? event.message : null;
  const sender = isRecord(event.sender) ? event.sender : null;
  if (!chat || !message) return null;
  const chatRaw = readString(chat.type).toLowerCase();
  const kind = chatRaw === 'group' ? 'group' : isDirectChat(chatRaw) ? 'direct' : null;
  if (!kind) return null;
  const chatId = readString(chat.id);
  const messageId = readString(message.id, event.event_id);
  if (!chatId || !messageId) return null;
  const messageType = readString(message.type).toLowerCase() || 'unknown';
  const messageSender = isRecord(message.sender) ? message.sender : null;
  const senderId = readString(messageSender?.id, sender?.id, event.sender?.id);
  const senderType = readString(messageSender?.type, sender?.type).toLowerCase();
  const senderName = readString(
    sender?.extended_attribute?.name,
    messageSender?.extended_attribute?.name,
    sender?.name,
    messageSender?.name,
  ) || undefined;
  const content = message.content;

  let text = '';
  const attachments = [];
  const attachmentSeen = new Set();
  const addAttachment = (item) => {
    if (item) uniquePush(attachments, attachmentSeen, item);
  };

  if (messageType === 'text') {
    const direct = isRecord(content) && isRecord(content.text) ? readString(content.text.content) : '';
    const rich = isRecord(content) && isRecord(content.rich_text)
      ? createRichTextWalker(appId).walk(content)
      : null;
    if (direct) text = direct;
    if (rich) {
      if (!text) text = rich.text;
      for (const image of rich.images) addAttachment(image);
      for (const file of rich.files) addAttachment(file);
    }
    if (!text && typeof content === 'string') text = content;
  } else if (messageType === 'rich_text') {
    const rich = createRichTextWalker(appId).walk(content);
    text = rich.text;
    for (const image of rich.images) addAttachment(image);
    for (const file of rich.files) addAttachment(file);
    if (!text && isRecord(content) && typeof content.text === 'string') text = content.text;
  } else if (messageType === 'image') {
    const image = isRecord(content) ? content.image : null;
    addAttachment(parseImageAttachment(image));
  } else if (messageType === 'file') {
    const file = isRecord(content) ? content.file : null;
    addAttachment(parseFileAttachment(file));
  } else if (messageType === 'sticker') {
    const image = isRecord(content) && isRecord(content.sticker) ? content.sticker.image : null;
    addAttachment(parseImageAttachment(image));
  } else if (messageType === 'card') {
    text = collectTextFromUnknown(content).join('\n').trim();
    if (!text) text = '[收到卡片消息]';
  } else {
    text = collectTextFromUnknown(content).join('\n').trim();
    if (!text) text = `[暂不支持的消息类型：${messageType}]`;
  }

  const topMentions = collectTopLevelMentions(message.mentions);
  const richMentions = collectMentionsFromRichText(content);
  const mentions = [...topMentions, ...richMentions];
  const target = normalizeIdentity(appId);
  const isAtBotById = mentionsMatchBotId(mentions, target);
  const isAtBotBySpFallback = kind === 'group' && !isAtBotById && isRichTextBotMentionFallback(richMentions);
  const isSingleUserMentionFallback = kind === 'group'
    && !isAtBotById
    && !isAtBotBySpFallback
    && richMentions.length === 0
    && topMentions.length === 1
    && topMentions[0]?.type !== 'all';
  const replySender = replySenderId(message);
  const isReplyToBot = Boolean(target)
    && Boolean(replySender)
    && normalizeIdentity(replySender) === target;
  const addressed = kind === 'direct' || isAtBotById || isAtBotBySpFallback
    || isSingleUserMentionFallback || isReplyToBot;

  if (text) text = cleanAtTags(text, message.mentions, appId).trim();
  if (!text) {
    const cloudAttachments = attachments.filter((item) => item.cloudType === true);
    if (cloudAttachments.length > 0) {
      text = cloudAttachments
        .map((item) => (item.linkUrl ? `[云文档: ${item.name}](${item.linkUrl})` : `[云文档: ${item.name}]`))
        .join('\n');
    }
  }
  if (!text) text = '';

  const rawTime = Number(event.send_time);
  const timestamp = Number.isFinite(rawTime) && rawTime > 0
    ? (rawTime < 1e12 ? rawTime * 1000 : rawTime)
    : undefined;

  return Object.freeze({
    chatId,
    chatType: chatRaw,
    kind,
    conversationId: kind === 'direct' ? `p2p:${chatId}` : `group:${chatId}`,
    messageId,
    providerMessageId: messageId,
    messageType,
    senderId,
    senderType,
    senderName,
    senderIsBot: senderType === 'sp' || (Boolean(target) && normalizeIdentity(senderId) === target),
    addressed,
    text,
    attachments,
    quoteMessageId: readString(event.quote_msg_id, event.quote_message_id, message.quote_msg_id) || undefined,
    replyToSenderId: replySender,
    companyId: readString(event.company_id) || undefined,
    timestamp,
    mentions,
  });
}

/** Extract the flat recall event body (`{chat_id,id,...}`) defensively. */
export function parseWpsRecallEvent(event) {
  if (!isRecord(event)) return null;
  const chatId = readString(event.chat_id, event.chatId);
  const messageId = readString(event.id, event.message_id, event.messageId);
  if (!chatId || !messageId) return null;
  return {
    chatId,
    messageId,
    companyId: readString(event.company_id) || undefined,
    operatorId: readString(event.operator?.id, event.operator_id) || undefined,
  };
}
