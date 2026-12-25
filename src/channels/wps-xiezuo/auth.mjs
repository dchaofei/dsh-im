import { createDecipheriv, createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const WPSXIEZUO_DEFAULT_BASE_URL = 'https://openapi.wps.cn';
export const WPSXIEZUO_EVENT_PATH = '/v7/event/ws';
export const WPSXIEZUO_DEFAULT_WS_ENDPOINT = `wss://openapi.wps.cn${WPSXIEZUO_EVENT_PATH}`;

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Normalize the configured OpenAPI base; a trailing slash never changes identity. */
export function normalizeWpsBaseUrl(value, fallback = WPSXIEZUO_DEFAULT_BASE_URL) {
  const raw = cleanString(value) ?? fallback;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new TypeError('WPS base URL must be an absolute http(s) URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new TypeError('WPS base URL must use http or https');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/u, '')}`;
}

/**
 * Resolve the event WebSocket endpoint. Public cloud uses the well-known path;
 * a private gateway mirrors the reference implementation's `/openapi` →
 * `/openws` convention.
 */
export function resolveWpsEventEndpoint(baseUrl, explicitEndpoint) {
  const explicit = cleanString(explicitEndpoint);
  if (explicit) {
    const normalized = explicit.replace(/\/+$/u, '');
    return normalized.endsWith(WPSXIEZUO_EVENT_PATH)
      ? normalized
      : `${normalized}${WPSXIEZUO_EVENT_PATH}`;
  }
  const base = normalizeWpsBaseUrl(baseUrl);
  const url = new URL(base);
  const scheme = url.protocol === 'https:' ? 'wss:' : 'ws:';
  if (url.hostname.toLowerCase() === 'openapi.wps.cn') {
    return `${scheme}//${url.host}${WPSXIEZUO_EVENT_PATH}`;
  }
  let pathname = url.pathname.replace(/\/+$/u, '');
  if (pathname.endsWith('/openapi')) {
    pathname = `${pathname.slice(0, -'/openapi'.length)}/openws`;
  } else if (pathname.includes('/openapi/')) {
    pathname = pathname.replace(/\/openapi(\/|$)/u, '/openws$1');
  } else if (!pathname.endsWith('/openws')) {
    pathname = `${pathname}/openws`;
  }
  return `${scheme}//${url.host}${pathname}${WPSXIEZUO_EVENT_PATH}`;
}

/** RFC 1123 date in GMT, the format the KSO-1 header expects. */
export function wpsRequestDate(now = Date.now()) {
  return new Date(now).toUTCString();
}

/**
 * KSO-1 request signing.
 *
 * The signed string is `KSO-1` + method + request URI + content type + date +
 * sha256(body), HMAC-SHA256'd with the app secret. `requestUri` must include
 * the query string when the request has one.
 */
export function buildWpsKso1Headers({
  method,
  requestUri,
  contentType = '',
  body = '',
  appId,
  appSecret,
  now = Date.now(),
}) {
  if (typeof appId !== 'string' || !appId) throw new TypeError('WPS appId is required');
  if (typeof appSecret !== 'string' || !appSecret) throw new TypeError('WPS appSecret is required');
  if (typeof requestUri !== 'string' || !requestUri.startsWith('/')) {
    throw new TypeError('WPS requestUri must start with /');
  }
  const bytes = Buffer.isBuffer(body) || body instanceof Uint8Array
    ? Buffer.from(body)
    : Buffer.from(typeof body === 'string' ? body : '', 'utf8');
  const bodyHash = bytes.length > 0
    ? createHash('sha256').update(bytes).digest('hex')
    : '';
  const date = wpsRequestDate(now);
  const stringToSign = `KSO-1${String(method).toUpperCase()}${requestUri}${contentType}${date}${bodyHash}`;
  const signature = createHmac('sha256', appSecret).update(stringToSign).digest('hex');
  return {
    'X-Kso-Date': date,
    'X-Kso-Authorization': `KSO-1 ${appId}:${signature}`,
  };
}

/** Signature value of an encrypted event frame. */
export function wpsEventSignature({ appId, appSecret, topic, nonce, time, encryptedData }) {
  const content = `${appId}:${topic}:${nonce}:${time}:${encryptedData}`;
  return createHmac('sha256', appSecret).update(content).digest('base64url').replace(/=+$/u, '');
}

export function verifyWpsEventSignature({
  appId, appSecret, topic, nonce, time, encryptedData, signature,
}) {
  if (typeof signature !== 'string' || !signature) return false;
  const expected = wpsEventSignature({ appId, appSecret, topic, nonce, time, encryptedData });
  const actual = Buffer.from(signature);
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}

/**
 * AES-256-CBC event decryption. The key is the ASCII hex digest of
 * md5(appSecret); the IV is the first 16 bytes of the nonce.
 */
export function decryptWpsEventData({ encryptedData, nonce, appSecret }) {
  if (typeof encryptedData !== 'string' || !encryptedData) {
    throw new TypeError('WPS encryptedData is required');
  }
  if (typeof nonce !== 'string' || !nonce) {
    throw new TypeError('WPS event nonce is required');
  }
  const key = Buffer.from(createHash('md5').update(appSecret).digest('hex'), 'utf8');
  const rawIv = Buffer.from(nonce, 'utf8').subarray(0, 16);
  const iv = rawIv.length === 16 ? rawIv : Buffer.concat([rawIv, Buffer.alloc(16 - rawIv.length)]);
  const ciphertext = Buffer.from(encryptedData, 'base64');
  const decipher = createDecipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}
