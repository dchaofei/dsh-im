import { uploadWpsArtifact } from './media.mjs';
import { createLazyWpsCardStream, WPSXIEZUO_CARD_DELAY_MS } from './lazy-card-stream.mjs';
import { sanitizeWpsOutboundMarkdown, splitWpsText } from './text.mjs';

function requireChatTarget(target) {
  const chatId = typeof target?.chatId === 'string' ? target.chatId.trim() : '';
  if (!chatId) {
    const error = new TypeError('WPS target requires a chatId');
    error.code = 'invalid-target';
    throw error;
  }
  return chatId;
}

function providerMessageIds(result) {
  return typeof result?.message_id === 'string' && result.message_id ? [result.message_id] : [];
}

function textContent(text) {
  return { text: { content: text, type: 'markdown' } };
}

function fileContent(file, { storageKey, size }) {
  return {
    file: {
      type: 'local',
      local: {
        ...(file.fileName ? { name: file.fileName } : {}),
        ...(Number.isFinite(size) ? { size } : {}),
        storage_key: storageKey,
      },
    },
  };
}

function imageContent(file, { storageKey, size }) {
  return {
    image: {
      ...(file.fileName ? { name: file.fileName } : {}),
      ...(file.mediaType ? { type: file.mediaType } : {}),
      ...(Number.isFinite(size) ? { size } : {}),
      storage_key: storageKey,
    },
  };
}

/**
 * Outbound adapter for the shared bridge. It owns WPS message shapes, chunking
 * and uploads; no conversation state lives here.
 */
export class WpsXiezuoBotClient {
  #api;
  #logger;
  #signal;
  #maxAttachmentBytes;
  #streamIntervalMs;
  #cardTextMaxBytes;
  #cardDelayMs;
  #reactionSignature = null;

  constructor({
    api,
    logger = console,
    signal,
    maxAttachmentBytes,
    streamIntervalMs,
    cardTextMaxBytes,
    cardDelayMs = WPSXIEZUO_CARD_DELAY_MS,
  } = {}) {
    if (!api) throw new TypeError('WPS bot client requires an API instance');
    this.#api = api;
    this.#logger = logger;
    this.#signal = signal;
    this.#maxAttachmentBytes = maxAttachmentBytes;
    this.#streamIntervalMs = streamIntervalMs;
    this.#cardTextMaxBytes = cardTextMaxBytes;
    this.#cardDelayMs = cardDelayMs;
  }

  #signalFor(options) {
    return options?.signal ?? this.#signal;
  }

  /**
   * Send Markdown text, split at the platform's 5000-character ceiling. The
   * first chunk replies to the triggering message when a messageId is present
   * so WPS shows the quote; subsequent chunks are ordinary chat messages.
   */
  async sendText(target, text, options = {}) {
    const chatId = requireChatTarget(target);
    const chunks = splitWpsText(sanitizeWpsOutboundMarkdown(text));
    if (chunks.length === 0) return { providerMessageIds: [] };
    const signal = this.#signalFor(options);
    const ids = [];
    for (let index = 0; index < chunks.length; index += 1) {
      const body = { type: 'text', content: textContent(chunks[index]) };
      const result = index === 0 && target.messageId && options.reply !== false
        ? await this.#api.replyMessage(chatId, target.messageId, body, { signal })
        : await this.#api.createMessage({
          ...body,
          receiver: { type: 'chat', receiver_id: chatId },
        }, { signal });
      ids.push(...providerMessageIds(result));
    }
    return { providerMessageIds: ids };
  }

  /**
   * Start a card-backed streaming reply. WPS cards are the only editable
   * message type, so every intermediate update refreshes the same card; if the
   * card cannot be created the shared bridge falls back to final text.
   */
  async openStream(target) {
    const chatId = requireChatTarget(target);
    return createLazyWpsCardStream({
      api: this.#api,
      chatId,
      target,
      sendText: (replyTarget, text, options) => this.sendText(replyTarget, text, options),
      logger: this.#logger,
      signal: this.#signal,
      delayMs: this.#cardDelayMs,
      ...(Number.isFinite(this.#streamIntervalMs) ? { intervalMs: this.#streamIntervalMs } : {}),
      ...(Number.isFinite(this.#cardTextMaxBytes) ? { maxCardTextBytes: this.#cardTextMaxBytes } : {}),
    });
  }

  async sendFile(target, file, options = {}) {
    const chatId = requireChatTarget(target);
    const signal = this.#signalFor(options);
    const upload = await uploadWpsArtifact({
      api: this.#api,
      file,
      signal,
      ...(Number.isFinite(this.#maxAttachmentBytes) ? { maxBytes: this.#maxAttachmentBytes } : {}),
    });
    const result = await this.#api.createMessage({
      type: 'file',
      receiver: { type: 'chat', receiver_id: chatId },
      content: fileContent(file, upload),
    }, { signal });
    return { providerMessageIds: providerMessageIds(result) };
  }

  async sendImage(target, image, options = {}) {
    const chatId = requireChatTarget(target);
    const signal = this.#signalFor(options);
    const upload = await uploadWpsArtifact({
      api: this.#api,
      file: image,
      signal,
      ...(Number.isFinite(this.#maxAttachmentBytes) ? { maxBytes: this.#maxAttachmentBytes } : {}),
    });
    const result = await this.#api.createMessage({
      type: 'image',
      receiver: { type: 'chat', receiver_id: chatId },
      content: imageContent(image, upload),
    }, { signal });
    return { providerMessageIds: providerMessageIds(result) };
  }

  async addReaction(target, reaction, { signal } = {}) {
    if (!target?.chatId || !target?.messageId || typeof reaction !== 'string' || !reaction) return;
    const key = `${target.chatId}:${target.messageId}`;
    // The shared status-reaction lifecycle removes a reaction only when the
    // adapter returns a non-null handle. Return the reaction type (WPS has no
    // reaction ID) so the busy mark is cleared when the turn settles.
    if (this.#reactionSignature === key && reaction === 'emoji_busy') return reaction;
    try {
      await this.#api.addReaction(target.chatId, target.messageId, reaction, {
        signal: signal ?? this.#signal,
      });
      if (reaction === 'emoji_busy') this.#reactionSignature = key;
      return reaction;
    } catch (error) {
      this.#logger.warn?.(
        `[dsh-im:wps-xiezuo] could not mark the message as processing: ${error?.code ?? error?.message ?? error}`,
      );
    }
  }

  async removeReaction(target, reaction, { signal } = {}) {
    if (!target?.chatId || !target?.messageId || typeof reaction !== 'string' || !reaction) return;
    const key = `${target.chatId}:${target.messageId}`;
    if (reaction === 'emoji_busy' && this.#reactionSignature === key) this.#reactionSignature = null;
    try {
      await this.#api.removeReaction(target.chatId, target.messageId, reaction, {
        signal: signal ?? this.#signal,
      });
    } catch (error) {
      this.#logger.warn?.(
        `[dsh-im:wps-xiezuo] could not clear the processing mark: ${error?.code ?? error?.message ?? error}`,
      );
    }
  }

  async deleteMessage(target, messageId, options = {}) {
    if (!target?.chatId || typeof messageId !== 'string' || !messageId) return;
    await this.#api.recallMessage(messageId, { signal: this.#signalFor(options) });
  }
}
