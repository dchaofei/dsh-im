import { buildWpsKso1Headers, normalizeWpsBaseUrl } from './auth.mjs';

const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_UPLOAD_TIMEOUT_MS = 120_000;
const TOKEN_PATHS = Object.freeze(['/oauth2/token', '/openapi/oauth2/token']);

export class WpsXiezuoApiError extends Error {
  constructor(message, { code = 'wps-xiezuo-request-failed', status, apiCode, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'WpsXiezuoApiError';
    this.code = code;
    this.status = status;
    this.apiCode = apiCode;
  }
}

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function requestSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function queryString(query) {
  if (!query) return '';
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.append(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : '';
}

function encodePathPart(value, label) {
  const raw = cleanString(value);
  if (!raw) throw new TypeError(`WPS ${label} is required`);
  return encodeURIComponent(raw);
}

/**
 * WPS Open Platform REST client. App credentials stay inside this instance;
 * the access token is cached here and only ever sent in the Authorization
 * header. Callers can inject fetch/now for tests.
 */
export class WpsXiezuoApi {
  #appId;
  #appSecret;
  #baseUrl;
  #fetchImpl;
  #now;
  #timeoutMs;
  #uploadTimeoutMs;
  #token = null;
  #tokenExpiresAt = 0;
  #tokenPromise = null;

  constructor({
    appId,
    appSecret,
    baseUrl,
    fetchImpl = globalThis.fetch,
    now = Date.now,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    uploadTimeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
  } = {}) {
    if (!cleanString(appId)) throw new TypeError('WPS appId is required');
    if (!cleanString(appSecret)) throw new TypeError('WPS appSecret is required');
    if (typeof fetchImpl !== 'function') throw new TypeError('WPS API requires fetch');
    this.#appId = appId;
    this.#appSecret = appSecret;
    this.#baseUrl = normalizeWpsBaseUrl(baseUrl);
    this.#fetchImpl = fetchImpl;
    this.#now = now;
    this.#timeoutMs = timeoutMs;
    this.#uploadTimeoutMs = uploadTimeoutMs;
  }

  get baseUrl() {
    return this.#baseUrl;
  }

  invalidateToken() {
    this.#token = null;
    this.#tokenExpiresAt = 0;
  }

  async getAccessToken({ signal } = {}) {
    if (this.#token && this.#tokenExpiresAt - 60_000 > this.#now()) return this.#token;
    if (this.#tokenPromise) return this.#tokenPromise;
    this.#tokenPromise = this.#fetchAccessToken(signal).finally(() => {
      this.#tokenPromise = null;
    });
    return this.#tokenPromise;
  }

  async #fetchAccessToken(signal) {
    const form = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: this.#appId,
      client_secret: this.#appSecret,
    }).toString();
    let lastError;
    for (const path of TOKEN_PATHS) {
      try {
        const response = await this.#fetchImpl(`${this.#baseUrl}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: form,
          signal: requestSignal(signal, this.#timeoutMs),
        });
        const text = await response.text();
        let payload = null;
        try {
          payload = text ? JSON.parse(text) : null;
        } catch {
          payload = null;
        }
        if (!response.ok) {
          lastError = new WpsXiezuoApiError(
            `WPS token request failed (HTTP ${response.status})`,
            { code: 'wps-token-failed', status: response.status },
          );
          continue;
        }
        if (!payload?.access_token) {
          lastError = new WpsXiezuoApiError('WPS token response did not include an access token', {
            code: 'wps-token-invalid',
            status: response.status,
          });
          continue;
        }
        const expiresIn = Number(payload.expires_in);
        this.#token = payload.access_token;
        this.#tokenExpiresAt = this.#now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 7200) * 1000;
        return this.#token;
      } catch (error) {
        if (signal?.aborted) throw error;
        lastError = error instanceof WpsXiezuoApiError ? error : new WpsXiezuoApiError(
          'WPS token request failed',
          { code: 'wps-token-failed', cause: error },
        );
      }
    }
    throw lastError ?? new WpsXiezuoApiError('WPS token request failed', { code: 'wps-token-failed' });
  }

  /**
   * Send a signed REST request. Returns the `data` member of a WPS envelope.
   * A 401 invalidates the cached token and retries exactly once.
   */
  async request({
    method = 'GET',
    path,
    query,
    body,
    signal,
    timeoutMs = this.#timeoutMs,
    retryAuth = true,
  }) {
    if (typeof path !== 'string' || !path.startsWith('/')) {
      throw new TypeError('WPS request path must start with /');
    }
    const requestUri = `${path}${queryString(query)}`;
    const hasBody = body !== undefined;
    const contentType = hasBody ? 'application/json' : '';
    const bodyText = hasBody ? JSON.stringify(body) : '';
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const token = await this.getAccessToken({ signal });
      const headers = {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
        ...buildWpsKso1Headers({
          method,
          requestUri,
          contentType,
          body: bodyText,
          appId: this.#appId,
          appSecret: this.#appSecret,
          now: this.#now(),
        }),
      };
      if (hasBody) headers['Content-Type'] = contentType;
      let response;
      try {
        response = await this.#fetchImpl(`${this.#baseUrl}${requestUri}`, {
          method,
          headers,
          ...(hasBody ? { body: bodyText } : {}),
          signal: requestSignal(signal, timeoutMs),
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new WpsXiezuoApiError('WPS API request failed', {
          code: 'wps-transport-failed',
          cause: error,
        });
      }
      if (response.status === 401 && attempt === 0 && retryAuth) {
        this.invalidateToken();
        continue;
      }
      const text = await response.text();
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          if (response.ok) {
            throw new WpsXiezuoApiError('WPS API returned invalid JSON', {
              code: 'wps-response-invalid',
              status: response.status,
            });
          }
        }
      }
      if (!response.ok) {
        throw new WpsXiezuoApiError(`WPS API request failed (HTTP ${response.status})`, {
          code: 'wps-http-failed',
          status: response.status,
          apiCode: payload?.code,
        });
      }
      if (payload && payload.code !== undefined && Number(payload.code) !== 0) {
        throw new WpsXiezuoApiError(`WPS API error ${payload.code}: ${payload.msg ?? 'unknown'}`, {
          code: 'wps-api-failed',
          status: response.status,
          apiCode: payload.code,
        });
      }
      return payload?.data ?? payload ?? {};
    }
    throw new WpsXiezuoApiError('WPS API request failed after refreshing the access token', {
      code: 'wps-auth-retry-failed',
    });
  }

  async createMessage(message, { signal } = {}) {
    return this.request({ method: 'POST', path: '/v7/messages/create', body: message, signal });
  }

  async replyMessage(chatId, messageId, message, { signal } = {}) {
    const chat = encodePathPart(chatId, 'chatId');
    const messagePart = encodePathPart(messageId, 'messageId');
    return this.request({
      method: 'POST',
      path: `/v7/chats/${chat}/messages/${messagePart}/reply`,
      body: message,
      signal,
    });
  }

  async updateMessage(messageId, message, { signal } = {}) {
    const messagePart = encodePathPart(messageId, 'messageId');
    return this.request({
      method: 'POST',
      path: `/v7/messages/${messagePart}/update`,
      body: message,
      signal,
    });
  }

  async getMessage(chatId, messageId, { signal } = {}) {
    const chat = encodePathPart(chatId, 'chatId');
    const messagePart = encodePathPart(messageId, 'messageId');
    return this.request({ method: 'GET', path: `/v7/chats/${chat}/messages/${messagePart}`, signal });
  }

  async listMessages(chatId, {
    startTime, endTime, pageSize, pageToken, order, signal,
  } = {}) {
    const chat = encodePathPart(chatId, 'chatId');
    return this.request({
      method: 'GET',
      path: `/v7/chats/${chat}/messages`,
      query: {
        start_time: startTime,
        end_time: endTime,
        page_size: pageSize,
        page_token: pageToken,
        order,
      },
      signal,
    });
  }

  async recallMessage(messageId, { signal } = {}) {
    const messagePart = encodePathPart(messageId, 'messageId');
    return this.request({ method: 'POST', path: `/v7/messages/${messagePart}/recall`, signal });
  }

  async addReaction(chatId, messageId, reactionType = 'emoji_busy', { signal } = {}) {
    const chat = encodePathPart(chatId, 'chatId');
    const messagePart = encodePathPart(messageId, 'messageId');
    return this.request({
      method: 'POST',
      path: `/v7/chats/${chat}/messages/${messagePart}/reactions/create`,
      body: { reaction_type: reactionType },
      signal,
    });
  }

  async removeReaction(chatId, messageId, reactionType = 'emoji_busy', { signal } = {}) {
    const chat = encodePathPart(chatId, 'chatId');
    const messagePart = encodePathPart(messageId, 'messageId');
    return this.request({
      method: 'POST',
      path: `/v7/chats/${chat}/messages/${messagePart}/reactions/delete`,
      body: { reaction_type: reactionType },
      signal,
    });
  }

  async getResourceDownloadUrl(chatId, messageId, storageKey, { signal } = {}) {
    const chat = encodePathPart(chatId, 'chatId');
    const messagePart = encodePathPart(messageId, 'messageId');
    const resource = encodePathPart(storageKey, 'storageKey');
    const data = await this.request({
      method: 'GET',
      path: `/v7/chats/${chat}/messages/${messagePart}/resources/${resource}/download`,
      signal,
    });
    const url = typeof data === 'string' ? data : data?.url;
    if (typeof url !== 'string' || !url) {
      throw new WpsXiezuoApiError('WPS resource download URL is missing', {
        code: 'wps-download-url-missing',
      });
    }
    return url;
  }

  /**
   * Upload bytes to WPS chat resources: request a storage key + upload entry,
   * then PUT (or multipart POST) the file to the pre-signed entry.
   */
  async uploadResource({
    fileName, fileSize, checksum, content, signal,
  } = {}) {
    if (typeof fileName !== 'string' || !fileName.trim()) throw new TypeError('WPS upload fileName is required');
    if (!Buffer.isBuffer(content) && !(content instanceof Uint8Array)) {
      throw new TypeError('WPS upload content must be bytes');
    }
    const bytes = Buffer.from(content);
    const data = await this.request({
      method: 'POST',
      path: '/v7/chats/resources/upload',
      body: {
        file_name: fileName,
        file_size: Number.isFinite(fileSize) ? fileSize : bytes.byteLength,
        checksum,
      },
      signal,
    });
    const storageKey = data?.storage_key;
    const entry = data?.upload_entry;
    if (typeof storageKey !== 'string' || !storageKey) {
      throw new WpsXiezuoApiError('WPS upload response did not include a storage_key', {
        code: 'wps-upload-invalid',
      });
    }
    if (!entry || typeof entry.url !== 'string' || !entry.url) {
      throw new WpsXiezuoApiError('WPS upload response did not include an upload entry', {
        code: 'wps-upload-invalid',
      });
    }
    let uploadUrl;
    try {
      uploadUrl = new URL(entry.url);
    } catch {
      throw new WpsXiezuoApiError('WPS upload entry URL is invalid', { code: 'wps-upload-invalid' });
    }
    if (uploadUrl.protocol !== 'https:' && uploadUrl.protocol !== 'http:') {
      throw new WpsXiezuoApiError('WPS upload entry URL must use http or https', { code: 'wps-upload-invalid' });
    }
    const method = String(entry.method || 'PUT').toUpperCase();
    if (method !== 'PUT' && method !== 'POST') {
      throw new WpsXiezuoApiError('WPS upload entry method is not supported', { code: 'wps-upload-invalid' });
    }
    const entryHeaders = {};
    if (entry.headers && typeof entry.headers === 'object') {
      for (const [key, value] of Object.entries(entry.headers)) {
        entryHeaders[key] = Array.isArray(value) ? value.map(String) : String(value);
      }
    }
    let body = bytes;
    if (method === 'POST') {
      const form = new FormData();
      if (entry.params && typeof entry.params === 'object') {
        for (const [key, value] of Object.entries(entry.params)) {
          if (Array.isArray(value)) for (const item of value) form.append(key, String(item));
          else form.append(key, String(value));
        }
      }
      form.append('file', new Blob([bytes]), fileName);
      body = form;
      for (const key of Object.keys(entryHeaders)) {
        if (key.toLowerCase() === 'content-type') delete entryHeaders[key];
      }
    }
    let response;
    try {
      response = await this.#fetchImpl(uploadUrl.href, {
        method,
        headers: entryHeaders,
        body,
        signal: requestSignal(signal, this.#uploadTimeoutMs),
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new WpsXiezuoApiError('WPS resource upload failed', {
        code: 'wps-upload-failed',
        cause: error,
      });
    }
    if (!response.ok) {
      throw new WpsXiezuoApiError(`WPS resource upload failed (HTTP ${response.status})`, {
        code: 'wps-upload-failed',
        status: response.status,
      });
    }
    return { storageKey };
  }
}
