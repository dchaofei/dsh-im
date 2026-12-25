import { chunkMarkdownText } from '../shared/markdown-chunks.mjs';

/** WPS rejects messages longer than 5000 characters. */
export const WPSXIEZUO_TEXT_LIMIT = 5_000;

/**
 * WPS renders Markdown with a CommonMark subset: a single newline between two
 * non-empty lines collapses to a space. Two trailing spaces force a hard break
 * and are visually invisible, including inside fenced code blocks (where the
 * renderer preserves the line verbatim).
 */
export function applyWpsLineBreaks(content) {
  if (typeof content !== 'string' || content === '' || !content.includes('\n')) return content;
  const marker = '\u0000WPS_HARD_BREAK\u0000';
  return content
    .replaceAll('  \n', marker)
    .replaceAll('\n', '  \n')
    .replaceAll(marker, '  \n');
}

/**
 * Split a Markdown reply into WPS-sized messages. Conversion happens before
 * chunking so the 5000-character budget counts the trailing spaces actually
 * sent. The shared chunker keeps code fences and pipe tables structurally
 * sound across chunks.
 */
export function splitWpsText(content, limit = WPSXIEZUO_TEXT_LIMIT) {
  if (typeof content !== 'string' || !content.trim()) return [];
  const normalized = content.replace(/\r\n?/gu, '\n');
  const converted = applyWpsLineBreaks(normalized);
  const bound = Number.isInteger(limit) && limit > 0 ? limit : WPSXIEZUO_TEXT_LIMIT;
  return chunkMarkdownText(converted, bound).filter((chunk) => chunk.trim().length > 0);
}

function mapOutsideInlineCode(line, transform) {
  let result = '';
  let cursor = 0;
  while (cursor < line.length) {
    const tick = line.indexOf('`', cursor);
    if (tick === -1) {
      result += transform(line.slice(cursor));
      break;
    }
    result += transform(line.slice(cursor, tick));
    let count = 1;
    while (line[tick + count] === '`') count += 1;
    const fence = '`'.repeat(count);
    const close = line.indexOf(fence, tick + count);
    if (close === -1) {
      // An unmatched backtick is literal text; transform the remainder.
      result += transform(line.slice(tick));
      break;
    }
    result += line.slice(tick, close + count);
    cursor = close + count;
  }
  return result;
}

function replaceImageMarkdown(segment) {
  return segment.replace(
    /!\[([^\]]*)\]\(\s*(<[^>]*>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/gu,
    (whole, alt, rawTarget) => {
      const target = rawTarget.replace(/^<|>$/gu, '');
      const description = alt.trim();
      const label = description ? `图片：${description}` : '图片';
      // WPS text markdown cannot render images. Keep HTTP(S) targets as a
      // normal link so the reader can still open them; local paths only keep
      // their description (the actual image is delivered as an image message).
      if (/^https?:\/\//iu.test(target)) return `[${label}](${target})`;
      return `[${label}]`;
    },
  );
}

function replaceLocalFileLinks(segment) {
  return segment.replace(
    /(?<!!)\[([^\]]*)\]\(\s*(<[^>]*>|[^\s)]+)(?:\s+["'][^"']*["'])?\s*\)/gu,
    (whole, label, rawTarget) => {
      const target = rawTarget.replace(/^<|>$/gu, '').trim();
      if (/^(?:https?:\/\/|mailto:|tel:|#)/iu.test(target)) return whole;
      if (!/^(?:\/|~\/|\.{1,2}\/|file:\/\/|[A-Za-z]:[\\/])/u.test(target)) return whole;
      // A phone or another WPS client cannot open a path on the Host. Keep
      // the readable label only; the files themselves travel as attachments.
      return label.trim();
    },
  );
}

/**
 * Remove inline image markdown that WPS text messages cannot render, and
 * flatten links to files on the Host (a phone cannot open those paths). Fenced
 * code blocks and inline code spans are left untouched, so examples and code
 * that merely mention `![...](...)` survive verbatim.
 */
export function sanitizeWpsOutboundMarkdown(content) {
  if (typeof content !== 'string' || content === '') return content;
  const lines = content.replace(/\r\n?/gu, '\n').split('\n');
  const output = [];
  let fence = null;
  for (const line of lines) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line);
    if (fence === null && marker) {
      fence = { char: marker[1][0], length: marker[1].length };
      output.push(line);
      continue;
    }
    if (fence !== null) {
      const close = /^\s{0,3}(`{3,}|~{3,})\s*$/u.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
        fence = null;
      }
      output.push(line);
      continue;
    }
    output.push(mapOutsideInlineCode(line, (segment) => replaceLocalFileLinks(replaceImageMarkdown(segment))));
  }
  return output.join('\n');
}
