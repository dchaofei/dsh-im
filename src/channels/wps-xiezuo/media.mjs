import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';

export const WPSXIEZUO_MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;

const PRIVATE_NETWORKS = new BlockList();
PRIVATE_NETWORKS.addSubnet('10.0.0.0', 8, 'ipv4');
PRIVATE_NETWORKS.addSubnet('172.16.0.0', 12, 'ipv4');
PRIVATE_NETWORKS.addSubnet('192.168.0.0', 16, 'ipv4');
PRIVATE_NETWORKS.addSubnet('127.0.0.0', 8, 'ipv4');
PRIVATE_NETWORKS.addSubnet('169.254.0.0', 16, 'ipv4');
PRIVATE_NETWORKS.addSubnet('0.0.0.0', 8, 'ipv4');
PRIVATE_NETWORKS.addSubnet('fc00::', 7, 'ipv6');
PRIVATE_NETWORKS.addSubnet('fe80::', 10, 'ipv6');
PRIVATE_NETWORKS.addAddress('::1', 'ipv6');
PRIVATE_NETWORKS.addAddress('::', 'ipv6');

function safeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function isPrivateOrLocalHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/^\[|\]$/gu, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  const version = isIP(host);
  if (version === 4) return PRIVATE_NETWORKS.check(host, 'ipv4');
  if (version === 6) return PRIVATE_NETWORKS.check(host, 'ipv6');
  return false;
}

/**
 * A pre-signed upload/download URL is still untrusted input. Loopback and
 * private targets require an explicit opt-in for private deployments.
 */
export function validateWpsResourceUrl(rawUrl, { allowPrivateNetwork = false } = {}) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw safeError('wps-resource-url-invalid', 'WPS resource URL is invalid');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw safeError('wps-resource-url-invalid', 'WPS resource URL must use http or https');
  }
  if (url.username || url.password) {
    throw safeError('wps-resource-url-invalid', 'WPS resource URL must not carry credentials');
  }
  if (!allowPrivateNetwork && isPrivateOrLocalHost(url.hostname)) {
    throw safeError('wps-resource-url-blocked', 'WPS resource URL points at a private network address');
  }
  return url;
}

export function sniffWpsImageMediaType(data) {
  if (!data || data.length < 4) return undefined;
  if (data.length >= 8
    && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47
    && data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a) return 'image/png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 6).toString('ascii').match(/^GIF8[79]a$/u)) return 'image/gif';
  if (data.length >= 12 && data.subarray(0, 4).toString('ascii') === 'RIFF'
    && data.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return undefined;
}

function requestSignal(signal, timeoutMs) {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

/**
 * Resolve the storage key to a pre-signed URL, download it, and return bytes
 * with the best available media type. Only one bounded attachment is in memory.
 */
export async function downloadWpsAttachment({
  api,
  chatId,
  messageId,
  storageKey,
  fileName,
  mediaType,
  maxBytes = WPSXIEZUO_MAX_ATTACHMENT_BYTES,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
  allowPrivateNetwork = false,
  fetchImpl = globalThis.fetch,
  signal,
} = {}) {
  if (!api || typeof api.getResourceDownloadUrl !== 'function') {
    throw new TypeError('WPS attachment download requires the API client');
  }
  if (typeof fetchImpl !== 'function') throw new TypeError('WPS attachment download requires fetch');
  const signedUrl = await api.getResourceDownloadUrl(chatId, messageId, storageKey, { signal });
  const url = validateWpsResourceUrl(signedUrl, { allowPrivateNetwork });
  let response;
  try {
    response = await fetchImpl(url.href, {
      method: 'GET',
      redirect: 'follow',
      signal: requestSignal(signal, timeoutMs),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw safeError('wps-attachment-download-failed', 'WPS attachment download failed');
  }
  if (!response.ok) {
    throw safeError('wps-attachment-download-failed', `WPS attachment download failed (HTTP ${response.status})`);
  }
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw safeError('wps-attachment-too-large', 'WPS attachment exceeds the download limit');
  }
  let buffer;
  try {
    buffer = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    if (signal?.aborted) throw error;
    throw safeError('wps-attachment-download-failed', 'WPS attachment download failed');
  }
  if (buffer.length > maxBytes) {
    throw safeError('wps-attachment-too-large', 'WPS attachment exceeds the download limit');
  }
  const responseType = response.headers?.get?.('content-type')?.split(';')[0]?.trim();
  return {
    data: buffer,
    name: fileName || 'file',
    mediaType: mediaType || responseType || sniffWpsImageMediaType(buffer) || 'application/octet-stream',
  };
}

/**
 * Convert normalized attachment metadata into dsh-im's lazy image/file source
 * contract. Cloud-document attachments have no storage key and stay links in
 * the text content instead of becoming fake downloadable files.
 */
export function createWpsAttachmentSources(attachments, {
  api,
  chatId,
  messageId,
  fetchImpl = globalThis.fetch,
  allowPrivateNetwork = false,
  maxBytes = WPSXIEZUO_MAX_ATTACHMENT_BYTES,
  timeoutMs = DEFAULT_DOWNLOAD_TIMEOUT_MS,
} = {}) {
  const images = [];
  const files = [];
  for (const attachment of Array.isArray(attachments) ? attachments : []) {
    if (!attachment || attachment.cloudType === true || !attachment.storageKey) continue;
    const source = {
      name: attachment.name || (attachment.kind === 'image' ? 'image' : 'file'),
      ...(attachment.mediaType ? { mediaType: attachment.mediaType } : {}),
      ...(Number.isFinite(attachment.size) ? { size: attachment.size } : {}),
      async load({ signal, maxBytes: loadMaxBytes } = {}) {
        const limit = Number.isFinite(loadMaxBytes) ? Math.min(loadMaxBytes, maxBytes) : maxBytes;
        const loaded = await downloadWpsAttachment({
          api,
          chatId,
          messageId,
          storageKey: attachment.storageKey,
          fileName: attachment.name,
          mediaType: attachment.mediaType,
          maxBytes: limit,
          timeoutMs,
          allowPrivateNetwork,
          fetchImpl,
          signal,
        });
        if (attachment.kind === 'image') {
          return { ...loaded, mediaType: sniffWpsImageMediaType(loaded.data) ?? loaded.mediaType };
        }
        return loaded;
      },
    };
    if (attachment.kind === 'image') images.push(source);
    else files.push(source);
  }
  return { images, files };
}

/** Read a materialized dsh-im artifact and upload its bytes to WPS storage. */
export async function uploadWpsArtifact({
  api, file, signal, readFileImpl = readFile, maxBytes = WPSXIEZUO_MAX_ATTACHMENT_BYTES,
} = {}) {
  if (!api || typeof api.uploadResource !== 'function') {
    throw new TypeError('WPS artifact upload requires the API client');
  }
  if (!file || typeof file !== 'object') {
    throw new TypeError('WPS artifact upload requires a file');
  }
  const inline = Buffer.isBuffer(file.bytes) || file.bytes instanceof Uint8Array
    ? Buffer.from(file.bytes)
    : null;
  if (!inline && (typeof file.storagePath !== 'string' || !file.storagePath)) {
    throw new TypeError('WPS artifact upload requires a storagePath or bytes');
  }
  if (Number.isFinite(file.size) && file.size > maxBytes) {
    throw safeError('wps-attachment-too-large', 'Artifact exceeds the WPS upload limit');
  }
  const bytes = inline ?? await readFileImpl(file.storagePath, signal ? { signal } : undefined);
  if (bytes.length > maxBytes) {
    throw safeError('wps-attachment-too-large', 'Artifact exceeds the WPS upload limit');
  }
  const checksum = typeof file.digest === 'string' && /^[a-f0-9]{64}$/u.test(file.digest)
    ? file.digest
    : createHash('sha256').update(bytes).digest('hex');
  const { storageKey } = await api.uploadResource({
    fileName: file.fileName || 'file',
    fileSize: bytes.length,
    checksum,
    content: bytes,
    signal,
  });
  return { storageKey, size: bytes.length };
}
