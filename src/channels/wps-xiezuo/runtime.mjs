import { createConnectionDiagnostics, atConnectionStage } from '../shared/connection-error.mjs';
import { WpsXiezuoApi } from './api.mjs';
import { WpsXiezuoEventSource } from './events.mjs';
import { WpsXiezuoBotClient } from './bot-client.mjs';
import { WpsXiezuoHarnessBridge, createWpsXiezuoBridgeStatus } from './bridge.mjs';
import { createWpsAttachmentSources } from './media.mjs';
import { parseWpsInboundEvent, parseWpsRecallEvent } from './content.mjs';

export function createWpsXiezuoRuntimeStatus() {
  return {
    startedAt: null,
    ready: false,
    connectionState: 'idle',
    harnessReachable: false,
    lastCheckedAt: null,
    lastConnectedAt: null,
    lastError: null,
    error: null,
    ...createWpsXiezuoBridgeStatus(),
  };
}

function routeChatId(target) {
  const value = target?.route?.chatId ?? target?.route?.chat_id ?? target?.chatId;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export class WpsXiezuoRuntime {
  #config;
  #token;
  #harness;
  #state;
  #contextEnhancement;
  #accessPolicy;
  #logger;
  #diagnostics;
  #replyTimeoutMs;
  #connectTimeoutMs;
  #createApi;
  #createBot;
  #createEvents;
  #createBridge;
  #fetchImpl;
  #maxAttachmentBytes;
  #allowPrivateNetwork;
  #cardStreaming;
  #streamIntervalMs;
  #cardTextMaxBytes;
  #cardDelayMs;
  #status = createWpsXiezuoRuntimeStatus();
  #api = null;
  #bot = null;
  #events = null;
  #bridge = null;
  #abortController = null;
  #queue = Promise.resolve();
  #stopped = true;
  #starting = null;

  constructor({
    config,
    token,
    harness,
    state,
    contextEnhancement,
    accessPolicy,
    logger = console,
    replyTimeoutMs = 600_000,
    connectTimeoutMs = 20_000,
    createApi,
    createBot,
    createEvents,
    createBridge,
    fetchImpl,
    maxAttachmentBytes,
    allowPrivateNetwork = false,
    cardStreaming = true,
    streamIntervalMs,
    cardTextMaxBytes,
    cardDelayMs,
  } = {}) {
    if (!config || !token || !harness || !state) {
      throw new TypeError('WpsXiezuoRuntime requires config, token, harness and state');
    }
    this.#config = config;
    this.#token = token;
    this.#harness = harness;
    this.#state = state;
    this.#contextEnhancement = contextEnhancement;
    this.#accessPolicy = accessPolicy;
    this.#logger = logger;
    this.#replyTimeoutMs = replyTimeoutMs;
    this.#connectTimeoutMs = connectTimeoutMs;
    this.#fetchImpl = fetchImpl;
    this.#maxAttachmentBytes = maxAttachmentBytes;
    this.#allowPrivateNetwork = allowPrivateNetwork === true;
    this.#cardStreaming = cardStreaming !== false;
    this.#streamIntervalMs = streamIntervalMs;
    this.#cardTextMaxBytes = cardTextMaxBytes;
    this.#cardDelayMs = cardDelayMs;
    this.#diagnostics = createConnectionDiagnostics({ channel: 'wps-xiezuo', logger });
    this.#createApi = createApi ?? ((options) => new WpsXiezuoApi(options));
    this.#createBot = createBot ?? ((options) => new WpsXiezuoBotClient(options));
    this.#createEvents = createEvents ?? ((options) => new WpsXiezuoEventSource({
      ...options,
      ...(Number.isFinite(connectTimeoutMs) ? { connectTimeoutMs } : {}),
    }));
    this.#createBridge = createBridge ?? ((options) => new WpsXiezuoHarnessBridge(options));
  }

  get status() {
    const snapshot = { ...this.#status };
    if (snapshot.ready && this.#events && typeof this.#events.isConnected === 'function'
      && this.#events.isConnected() === false) {
      snapshot.connectionState = 'connecting';
    }
    return structuredClone(snapshot);
  }

  async start() {
    if (this.#status.ready) return this.status;
    if (this.#starting) return this.#starting;
    this.#starting = this.#start().finally(() => {
      this.#starting = null;
    });
    return this.#starting;
  }

  async #start() {
    await this.#stopInternal();
    this.#stopped = false;
    this.#status = {
      ...createWpsXiezuoRuntimeStatus(),
      startedAt: new Date().toISOString(),
      connectionState: 'connecting',
    };
    this.#abortController = new AbortController();
    const signal = this.#abortController.signal;
    try {
      await atConnectionStage('harness.check', () => this.#harness.ensureRunning());
      this.#status.harnessReachable = true;
      const appId = this.#config.platformId;
      const api = this.#createApi({
        appId,
        appSecret: this.#token,
        baseUrl: this.#config.baseUrl,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
      });
      await atConnectionStage('connection.auth', () => api.getAccessToken({ signal }));
      this.#api = api;
      this.#bot = this.#createBot({
        api,
        appId,
        logger: this.#logger,
        signal,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
        ...(Number.isFinite(this.#maxAttachmentBytes) ? { maxAttachmentBytes: this.#maxAttachmentBytes } : {}),
        allowPrivateNetwork: this.#allowPrivateNetwork,
        cardStreaming: this.#cardStreaming,
        ...(Number.isFinite(this.#streamIntervalMs) ? { streamIntervalMs: this.#streamIntervalMs } : {}),
        ...(Number.isFinite(this.#cardTextMaxBytes) ? { cardTextMaxBytes: this.#cardTextMaxBytes } : {}),
        ...(Number.isFinite(this.#cardDelayMs) ? { cardDelayMs: this.#cardDelayMs } : {}),
      });
      if (!this.#cardStreaming && this.#bot && typeof this.#bot === 'object') {
        try {
          // Removing the method is the bridge's documented switch for plain
          // final delivery; throwing on openStream would log a warning each turn.
          Object.defineProperty(this.#bot, 'openStream', { value: undefined, configurable: true });
        } catch {
          // A frozen test double simply keeps its own openStream.
        }
      }
      // Build the bridge before opening the event stream: WPS may deliver a
      // message immediately after the WebSocket connects, and that message
      // must not be dropped for want of a bridge.
      this.#bridge = this.#createBridge({
        bot: this.#bot,
        harness: this.#harness,
        state: this.#state,
        contextEnhancement: this.#contextEnhancement,
        accessPolicy: this.#accessPolicy,
        status: this.#status,
        logger: this.#logger,
        replyTimeoutMs: this.#replyTimeoutMs,
        signal,
      });
      this.#events = this.#createEvents({
        appId,
        appSecret: this.#token,
        baseUrl: this.#config.baseUrl,
        logger: this.#logger,
        onMessage: (payload) => this.#enqueueInbound(payload),
        onRecall: (payload) => this.#handleRecall(payload),
      });
      await atConnectionStage('connection.events', () => this.#events.start());
      this.#status.ready = true;
      this.#status.connectionState = 'connected';
      this.#status.lastConnectedAt = Date.now();
      this.#status.lastCheckedAt = Date.now();
      return this.status;
    } catch (error) {
      this.#status.ready = false;
      this.#status.connectionState = 'failed';
      const reported = this.#diagnostics.report(error, {
        operation: 'connection.restore',
        reuse: true,
        botId: this.#config?.botId,
        automatic: true,
      });
      this.#status.error = reported.publicError;
      this.#status.lastError = this.#status.error?.message ?? 'WPS 协作连接失败';
      await this.#stopInternal({ preserveStatus: true });
      throw error;
    }
  }

  async #stopInternal({ preserveStatus = false } = {}) {
    this.#stopped = true;
    try {
      this.#abortController?.abort();
    } catch {
      // The controller may already have been aborted during a failed start.
    }
    const events = this.#events;
    this.#events = null;
    try {
      events?.stop?.();
    } catch {
      // Stopping a transport that is already gone must not block shutdown.
    }
    this.#bridge = null;
    this.#bot = null;
    this.#api = null;
    const queue = this.#queue;
    this.#queue = Promise.resolve();
    await queue.catch(() => undefined);
    this.#status.ready = false;
    if (!preserveStatus && this.#status.connectionState === 'connected') {
      this.#status.connectionState = 'offline';
    }
  }

  async stop() {
    await this.#stopInternal();
  }

  #enqueueInbound(payload) {
    const task = this.#queue.then(() => this.#handleInbound(payload));
    this.#queue = task.catch((error) => {
      this.#logger.warn?.(
        `[dsh-im:wps-xiezuo] inbound message failed: ${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`,
      );
    });
  }

  async #handleInbound(payload) {
    if (this.#stopped || !this.#bridge || !this.#api) return;
    const parsed = parseWpsInboundEvent(payload, { appId: this.#config.platformId });
    if (!parsed || parsed.senderIsBot) return;
    if (!parsed.senderId) return;
    const { images, files } = createWpsAttachmentSources(parsed.attachments, {
      api: this.#api,
      chatId: parsed.chatId,
      messageId: parsed.messageId,
      ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
      allowPrivateNetwork: this.#allowPrivateNetwork,
      ...(Number.isFinite(this.#maxAttachmentBytes) ? { maxBytes: this.#maxAttachmentBytes } : {}),
    });
    const replyTo = this.#buildReplyReference(parsed);
    const target = {
      chatId: parsed.chatId,
      messageId: parsed.messageId,
      senderId: parsed.senderId,
    };
    const message = {
      messageId: parsed.messageId,
      providerMessageId: parsed.providerMessageId,
      conversationId: parsed.conversationId,
      kind: parsed.kind,
      senderId: parsed.senderId,
      ...(parsed.senderName ? { senderName: parsed.senderName } : {}),
      senderIsBot: false,
      addressed: parsed.addressed,
      content: parsed.text,
      plainText: parsed.attachments.length === 0 && !replyTo,
      ...(images.length > 0 ? { images } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(parsed.timestamp ? { receivedAt: parsed.timestamp } : {}),
      reactionTarget: { chatId: parsed.chatId, messageId: parsed.messageId },
      replyTarget: target,
      connectionTestTarget: { chatId: parsed.chatId, senderId: parsed.senderId },
      contextSource: () => ({
        chatId: parsed.chatId,
        senderId: parsed.senderId,
        ...(parsed.senderName ? { senderName: parsed.senderName } : {}),
      }),
    };
    // The bridge owns per-conversation queues. Do not await here: one long
    // turn in one chat must not delay admitting events from other chats.
    const accepted = this.#bridge.accept(message);
    if (accepted && typeof accepted.catch === 'function') {
      accepted.catch((error) => {
        this.#logger.warn?.(
          `[dsh-im:wps-xiezuo] message processing failed: ${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`,
        );
      });
    }
  }

  #buildReplyReference(parsed) {
    if (!parsed.quoteMessageId) return null;
    if (!this.#api) return null;
    const reference = {
      messageId: parsed.quoteMessageId,
      ...(parsed.replyToSenderId ? { authorId: parsed.replyToSenderId } : {}),
    };
    reference.load = async ({ signal } = {}) => {
      if (!this.#api) return null;
      const data = await this.#api.getMessage(parsed.chatId, parsed.quoteMessageId, { signal });
      const detail = data?.message ?? data;
      if (!detail || typeof detail !== 'object') return null;
      const quoted = parseWpsInboundEvent({
        chat: { id: parsed.chatId, type: parsed.chatType },
        message: {
          id: detail.id ?? parsed.quoteMessageId,
          type: detail.type,
          content: detail.content,
          sender: detail.sender,
          ...(detail.mentions ? { mentions: detail.mentions } : {}),
        },
        sender: detail.sender,
        send_time: detail.ctime,
      }, { appId: this.#config.platformId });
      if (!quoted) return null;
      const { images, files } = createWpsAttachmentSources(quoted.attachments, {
        api: this.#api,
        chatId: parsed.chatId,
        messageId: quoted.messageId,
        ...(this.#fetchImpl ? { fetchImpl: this.#fetchImpl } : {}),
        allowPrivateNetwork: this.#allowPrivateNetwork,
        ...(Number.isFinite(this.#maxAttachmentBytes) ? { maxBytes: this.#maxAttachmentBytes } : {}),
      });
      return {
        messageId: quoted.messageId,
        ...(quoted.senderId ? { authorId: quoted.senderId } : {}),
        ...(quoted.senderName ? { authorName: quoted.senderName } : {}),
        content: quoted.text,
        ...(images.length > 0 ? { images } : {}),
        ...(files.length > 0 ? { files } : {}),
      };
    };
    return reference;
  }

  #handleRecall(payload) {
    const recalled = parseWpsRecallEvent(payload);
    if (!recalled) return;
    this.#logger.info?.(`[dsh-im:wps-xiezuo] message recalled chat=${recalled.chatId}`);
  }

  async sendConnectionTest(text) {
    if (!this.#status.ready || !this.#bridge) {
      const error = new Error('WPS 协作机器人尚未连接');
      error.code = 'test-target-unavailable';
      throw error;
    }
    return this.#bridge.sendConnectionTest(text);
  }

  async sendProactiveText(target, text, options = {}) {
    if (!this.#status.ready || !this.#bridge) {
      const error = new Error('WPS 协作机器人尚未连接');
      error.code = 'bot-not-connected';
      throw error;
    }
    const chatId = routeChatId(target);
    if (!chatId) {
      const error = new TypeError('Invalid WPS proactive delivery target');
      error.code = 'invalid-target';
      throw error;
    }
    const result = await this.#bridge.sendProactiveText({ chatId }, text, options);
    return { sent: true, ...(result && typeof result === 'object' ? result : {}) };
  }

  #conversationAuthor(conversationKey) {
    try {
      const snapshot = this.#state.snapshot?.();
      const author = snapshot?.authors?.[conversationKey];
      return typeof author?.senderId === 'string' && author.senderId ? author.senderId : null;
    } catch {
      return null;
    }
  }

  async presentSessionSyncApproval(target, interaction, options = {}) {
    if (!this.#status.ready || !this.#bridge) return false;
    const chatId = routeChatId(target);
    if (!chatId) return false;
    const actor = this.#conversationAuthor(`p2p:${chatId}`);
    if (!actor) return false;
    return this.#bridge.presentSessionSyncApproval(interaction, {
      key: options.key,
      actor,
      validate: options.validate,
      send: (text) => this.sendProactiveText(target, text),
    }, options);
  }

  async presentSessionSyncQuestion(target, interaction, options = {}) {
    if (!this.#status.ready || !this.#bridge) return false;
    const chatId = routeChatId(target);
    if (!chatId) return false;
    const actor = this.#conversationAuthor(`p2p:${chatId}`);
    if (!actor) return false;
    return this.#bridge.presentSessionSyncQuestion(interaction, {
      key: options.key,
      actor,
      validate: options.validate,
      send: (text) => this.sendProactiveText(target, text),
    }, options);
  }
}
