/**
 * WPS 协作 message card builders for the streaming reply (P2).
 *
 * Cards are the only WPS message type that can be updated in place. The limits
 * come from the platform documentation: at most 20 components, about 5000 bytes
 * per language and 15000 bytes for the whole card. We keep the card to a
 * header and one text component and cap the text well below that budget.
 */

import { applyWpsLineBreaks } from './text.mjs';

export const WPSXIEZUO_CARD_TEXT_MAX_BYTES = 3_600;
export const WPSXIEZUO_CARD_DEFAULT_TITLE = 'WPS 协作';

const ELLIPSIS = '…';
const ELLIPSIS_BYTES = Buffer.byteLength(ELLIPSIS, 'utf8');

export function cardTextBytes(text) {
  return Buffer.byteLength(typeof text === 'string' ? text : '', 'utf8');
}

/**
 * Fit Markdown text into the card budget. Short text is unchanged; longer text
 * is cut at a code-point boundary (preferring a nearby newline) and ends with
 * an ellipsis. Callers that need the complete answer send the remainder as
 * ordinary text messages.
 */
export function fitWpsCardText(text, { maxBytes = WPSXIEZUO_CARD_TEXT_MAX_BYTES } = {}) {
  const raw = typeof text === 'string' ? text : '';
  if (!raw) return { fits: true, text: '' };
  const value = applyWpsLineBreaks(raw.replace(/\r\n?/gu, '\n'));
  if (cardTextBytes(value) <= maxBytes) return { fits: true, text: value };
  const budget = Math.max(1, maxBytes - ELLIPSIS_BYTES);
  const characters = [...value];
  let used = 0;
  let end = 0;
  let lastNewline = -1;
  for (; end < characters.length; end += 1) {
    const size = cardTextBytes(characters[end]);
    if (used + size > budget) break;
    used += size;
    if (characters[end] === '\n') lastNewline = end;
  }
  if (lastNewline >= Math.max(1, Math.floor(end * 0.5))) end = lastNewline;
  const preview = `${characters.slice(0, end).join('').replace(/[ \t]+$/u, '')}${ELLIPSIS}`;
  return { fits: false, text: preview };
}

/**
 * Build the `content` object for `type=card`. `elements` entries are keyed by
 * component type, as in the WPS text-component JSON (`{ text: {...} }`).
 */
export function buildWpsCardContent(text, {
  title = WPSXIEZUO_CARD_DEFAULT_TITLE,
  maxBytes = WPSXIEZUO_CARD_TEXT_MAX_BYTES,
  status,
  processingState,
} = {}) {
  const fitted = fitWpsCardText(text, { maxBytes });
  const content = fitted.text || ' ';
  const config = {
    shared_card: true,
    width_mode: 'fill',
  };
  // WPS' card-level processing flag (unprocessed | processing | processed).
  // It is optional; only send it when the caller chose a state so the plain
  // card builder keeps its original shape for existing callers.
  if (['unprocessed', 'processing', 'processed'].includes(processingState)) {
    config.processing_state = processingState;
  }
  const header = {
    title: {
      tag: 'text',
      text: { type: 'plain', content: title || WPSXIEZUO_CARD_DEFAULT_TITLE },
    },
  };
  if (typeof status === 'string' && status.trim()) {
    // A subtitle is optional, and unlike the answer body it never gets
    // truncated or counted against the card text budget.
    header.subtitle = {
      tag: 'text',
      text: { type: 'plain', content: status },
    };
  }
  return {
    card: {
      config,
      i18n_items: [
        {
          key: 'zh-CN',
          value: {
            header,
            elements: [
              {
                text: {
                  tag: 'text',
                  text: { type: 'markdown', content },
                },
              },
            ],
          },
        },
      ],
    },
  };
}

export function buildWpsCardMessage({
  chatId, text, title, maxBytes, status, processingState,
} = {}) {
  if (typeof chatId !== 'string' || !chatId.trim()) throw new TypeError('WPS card requires a chatId');
  return {
    type: 'card',
    receiver: { type: 'chat', receiver_id: chatId },
    content: buildWpsCardContent(text, {
      ...(title ? { title } : {}), ...(maxBytes ? { maxBytes } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(processingState !== undefined ? { processingState } : {}),
    }),
  };
}

export function buildWpsCardUpdate({ text, title, maxBytes, status, processingState } = {}) {
  return {
    type: 'card',
    content: buildWpsCardContent(text, {
      ...(title ? { title } : {}), ...(maxBytes ? { maxBytes } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(processingState !== undefined ? { processingState } : {}),
    }),
  };
}

/** UTF-8 size of the localizable card payload, for tests and budget checks. */
export function wpsCardContentBytes(content) {
  if (!content || typeof content !== 'object' || !Array.isArray(content.i18n_items)) return 0;
  return content.i18n_items.reduce(
    (total, item) => total + cardTextBytes(JSON.stringify(item?.value ?? null)),
    0,
  );
}
