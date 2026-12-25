import { Client as OpenEventClient, Dispatcher as OpenEventDispatcher } from 'open-event-sdk';

import { resolveWpsEventEndpoint } from './auth.mjs';

export const WPSXIEZUO_MESSAGE_EVENT = 'kso.app_chat.message.create';
export const WPSXIEZUO_RECALL_TOPIC = 'kso.app_chat.message.recall';

function parseEventData(event) {
  if (event?.parsedData && typeof event.parsedData === 'object') return event.parsedData;
  if (typeof event?.data === 'string' && event.data.trim()) {
    try {
      const parsed = JSON.parse(event.data);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return event?.data && typeof event.data === 'object' ? event.data : null;
}

function delay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Thin lifecycle wrapper around the official `open-event-sdk`. The SDK owns
 * KSO-1 signing, event signature verification, AES decryption, ACK frames and
 * automatic reconnect; this class only maps topic handlers and start/stop.
 */
export class WpsXiezuoEventSource {
  #appId;
  #appSecret;
  #baseUrl;
  #endpoint;
  #onMessage;
  #onRecall;
  #logger;
  #connectTimeoutMs;
  #pollIntervalMs;
  #sdkOptions;
  #createClient;
  #createDispatcher;
  #client = null;
  #stopped = false;
  #runPromise = null;

  constructor({
    appId,
    appSecret,
    baseUrl,
    endpoint,
    onMessage,
    onRecall,
    logger = console,
    connectTimeoutMs = 20_000,
    pollIntervalMs = 100,
    sdkOptions = {},
    createClient = (options) => new OpenEventClient(options),
    createDispatcher = () => new OpenEventDispatcher(),
  } = {}) {
    if (!appId || !appSecret) throw new TypeError('WPS event source requires appId and appSecret');
    this.#appId = appId;
    this.#appSecret = appSecret;
    this.#baseUrl = baseUrl;
    this.#endpoint = endpoint;
    this.#onMessage = onMessage;
    this.#onRecall = onRecall;
    this.#logger = logger;
    this.#connectTimeoutMs = connectTimeoutMs;
    this.#pollIntervalMs = pollIntervalMs;
    this.#sdkOptions = sdkOptions;
    this.#createClient = createClient;
    this.#createDispatcher = createDispatcher;
  }

  get endpoint() {
    return resolveWpsEventEndpoint(this.#baseUrl, this.#endpoint);
  }

  isConnected() {
    try {
      return this.#client?.isConnected?.() === true;
    } catch {
      return false;
    }
  }

  async start() {
    if (this.#client) return;
    this.#stopped = false;
    const dispatcher = this.#createDispatcher();
    dispatcher.registerFunc(WPSXIEZUO_MESSAGE_EVENT, async (event) => {
      const data = parseEventData(event);
      if (data) await this.#onMessage?.(data);
    });
    dispatcher.registerFallbackFunc(async (event) => {
      if (event?.topic === WPSXIEZUO_RECALL_TOPIC) {
        const data = parseEventData(event);
        if (data) await this.#onRecall?.(data);
        return;
      }
      this.#logger.debug?.(`[dsh-im:wps-xiezuo] ignored event ${String(event?.topic ?? 'unknown')}`);
    });
    const client = this.#createClient({
      appId: this.#appId,
      appSecret: this.#appSecret,
      endpoint: this.endpoint,
      dispatcher,
      logLevel: 3,
      autoReconnect: true,
      ...this.#sdkOptions,
    });
    this.#client = client;
    let startError = null;
    this.#runPromise = Promise.resolve()
      .then(() => client.start())
      .catch((error) => {
        startError = error;
        if (!this.#stopped) {
          this.#logger.warn?.(
            `[dsh-im:wps-xiezuo] event connection ended: ${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`,
          );
        }
      });
    const deadline = Date.now() + this.#connectTimeoutMs;
    while (Date.now() < deadline) {
      if (client.isConnected?.() === true) return;
      if (startError || this.#stopped) break;
      await delay(this.#pollIntervalMs);
    }
    const timedOut = !startError && !this.#stopped;
    const error = new Error(startError
      ? 'WPS event WebSocket connection failed'
      : timedOut ? 'WPS event WebSocket connection timed out' : 'WPS event WebSocket connection stopped');
    error.code = startError
      ? 'wps-event-connect-failed'
      : timedOut ? 'wps-event-connect-timeout' : 'wps-event-stopped';
    if (startError) error.cause = startError;
    this.stop();
    throw error;
  }

  stop() {
    this.#stopped = true;
    const client = this.#client;
    this.#client = null;
    try {
      client?.stop?.();
    } catch {
      // A transport that is already closed rejects stop; the runtime is stopping anyway.
    }
  }
}
