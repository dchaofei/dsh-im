import test from 'node:test';
import assert from 'node:assert/strict';

import {
  createWpsAttachmentSources,
  downloadWpsAttachment,
  sniffWpsImageMediaType,
  uploadWpsArtifact,
  validateWpsResourceUrl,
} from '../../../src/channels/wps-xiezuo/media.mjs';

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

test('resource URLs reject non-http schemas, credentials and private hosts by default', () => {
  assert.equal(validateWpsResourceUrl('https://cdn.example.com/a.png').hostname, 'cdn.example.com');
  assert.throws(() => validateWpsResourceUrl('file:///etc/passwd'), /http or https/u);
  assert.throws(() => validateWpsResourceUrl('https://user:pass@cdn.example.com/a.png'), /credentials/u);
  assert.throws(() => validateWpsResourceUrl('http://127.0.0.1/a.png'), (error) => error.code === 'wps-resource-url-blocked');
  assert.throws(() => validateWpsResourceUrl('http://10.0.0.5/a.png'), (error) => error.code === 'wps-resource-url-blocked');
  assert.equal(
    validateWpsResourceUrl('http://127.0.0.1/a.png', { allowPrivateNetwork: true }).hostname,
    '127.0.0.1',
  );
});

test('downloadWpsAttachment resolves the pre-signed URL and downloads bounded bytes', async () => {
  const calls = [];
  const api = {
    async getResourceDownloadUrl(chatId, messageId, storageKey) {
      calls.push(['url', chatId, messageId, storageKey]);
      return 'https://cdn.example.com/file?sign=1';
    },
  };
  const fetchImpl = async (url) => {
    calls.push(['fetch', String(url)]);
    return new Response(PNG, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(PNG.length) } });
  };
  const result = await downloadWpsAttachment({
    api, chatId: 'c1', messageId: 'm1', storageKey: 'sk', fileName: 'a.png', fetchImpl,
  });
  assert.equal(result.name, 'a.png');
  assert.equal(result.mediaType, 'image/png');
  assert.deepEqual(result.data, PNG);
  assert.deepEqual(calls, [['url', 'c1', 'm1', 'sk'], ['fetch', 'https://cdn.example.com/file?sign=1']]);
  assert.equal(sniffWpsImageMediaType(PNG), 'image/png');
});

test('downloadWpsAttachment enforces declared and actual byte limits', async () => {
  const api = { async getResourceDownloadUrl() { return 'https://cdn.example.com/file'; } };
  const fetchImpl = async () => new Response(PNG, { status: 200, headers: { 'content-length': '100' } });
  await assert.rejects(
    downloadWpsAttachment({ api, chatId: 'c1', messageId: 'm1', storageKey: 'sk', maxBytes: 50, fetchImpl }),
    (error) => error.code === 'wps-attachment-too-large',
  );
});

test('attachment sources are lazy, keep images/files apart and skip cloud documents', async () => {
  let fetches = 0;
  const api = { async getResourceDownloadUrl(chatId, messageId, storageKey) { return `https://cdn.example.com/${storageKey}`; } };
  const fetchImpl = async (url) => {
    fetches += 1;
    return new Response(String(url).endsWith('img-1') ? PNG : Buffer.from('pdf'), { status: 200 });
  };
  const { images, files } = createWpsAttachmentSources([
    { kind: 'image', storageKey: 'img-1', name: 'a.png', size: 12 },
    { kind: 'file', storageKey: 'file-1', name: 'a.pdf', size: 3 },
    { kind: 'file', cloudType: true, name: 'doc', linkUrl: 'https://kdocs.cn/l/x' },
  ], { api, chatId: 'c1', messageId: 'm1', fetchImpl });
  assert.equal(images.length, 1);
  assert.equal(files.length, 1);
  assert.equal(fetches, 0, 'no eager download at construction');
  const loaded = await images[0].load({ signal: undefined, maxBytes: 1_000 });
  assert.deepEqual(loaded.data, PNG);
  assert.equal(loaded.mediaType, 'image/png');
  assert.equal(fetches, 1);
});

test('uploadWpsArtifact reads the artifact and returns the storage key', async () => {
  const calls = [];
  const api = {
    async uploadResource(input) {
      calls.push(input);
      return { storageKey: 'storage-9' };
    },
  };
  const bytes = Buffer.from('artifact-bytes');
  const result = await uploadWpsArtifact({
    api,
    file: {
      fileName: 'out.txt', size: bytes.length, digest: 'c'.repeat(64), storagePath: '/tmp/out.txt',
    },
    readFileImpl: async () => bytes,
  });
  assert.deepEqual(result, { storageKey: 'storage-9', size: bytes.length });
  assert.equal(calls[0].fileName, 'out.txt');
  assert.equal(calls[0].checksum, 'c'.repeat(64));
  assert.deepEqual(calls[0].content, bytes);
  await assert.rejects(
    uploadWpsArtifact({ api, file: { fileName: 'big', size: 100, storagePath: '/tmp/big' }, readFileImpl: async () => bytes, maxBytes: 10 }),
    (error) => error.code === 'wps-attachment-too-large',
  );
});
