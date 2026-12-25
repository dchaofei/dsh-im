import { createWpsCardStream } from './card-stream.mjs';
import { formatWpsToolProgress } from './tool-progress.mjs';
import { sanitizeWpsOutboundMarkdown } from './text.mjs';

/** Wait this long for a quick reply before opening a progress card. */
export const WPSXIEZUO_CARD_DELAY_MS = 10_000;

/**
 * Delays creating the WPS progress card until the turn has actually been
 * running for `delayMs`. A quick answer therefore produces no card at all;
 * only the final text message is sent. Updates received before the timer fires
 * are remembered and used as the card's initial content.
 */
export function createLazyWpsCardStream({
  api,
  chatId,
  target,
  sendText,
  logger = console,
  signal,
  delayMs = WPSXIEZUO_CARD_DELAY_MS,
  intervalMs,
  maxCardTextBytes,
} = {}) {
  if (typeof chatId !== 'string' || !chatId.trim()) {
    throw new TypeError('WPS lazy card stream requires a chatId');
  }
  const waitMs = Number.isFinite(delayMs) && delayMs >= 0 ? delayMs : WPSXIEZUO_CARD_DELAY_MS;
  const startedAt = Date.now();

  let card = null;
  let timer = null;
  let startPromise = null;
  let closed = false;
  let latestProgress = null;

  const createCard = (initialText) => createWpsCardStream({
    api,
    chatId,
    logger,
    signal,
    ...(Number.isFinite(intervalMs) ? { intervalMs } : {}),
    ...(Number.isFinite(maxCardTextBytes) ? { maxCardTextBytes } : {}),
    ...(initialText ? { initialText } : {}),
  });

  const openCard = () => {
    if (closed || card) return;
    const initialProgress = latestProgress;
    const stream = createCard(initialProgress);
    const task = (async () => {
      try {
        await stream.start();
      } catch (error) {
        logger.warn?.(
          `[dsh-im:wps-xiezuo] unable to create the delayed progress card: ${error?.code ?? error?.name ?? 'unknown'}`,
        );
        return;
      }
      if (closed) {
        stream.cancel?.();
        return;
      }
      card = stream;
      if (latestProgress && latestProgress !== initialProgress) {
        // Updates arriving while the card request was in flight are newer
        // than the initialText snapshot used for the card's first frame.
        stream.update(latestProgress);
      }
    })();
    startPromise = task;
    void task.finally(() => {
      if (startPromise === task) startPromise = null;
    });
  };

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  timer = setTimeout(() => {
    timer = null;
    openCard();
  }, waitMs);
  timer.unref?.();

  return {
    get messageId() { return card?.messageId ?? null; },
    get providerMessageIds() { return card?.providerMessageIds ?? []; },
    get presentation() { return card?.presentation ?? 'wps-xiezuo-text'; },
    toolProgress: formatWpsToolProgress,
    update(text) {
      if (closed || typeof text !== 'string' || !text.trim()) return;
      latestProgress = text;
      if (card) card.update(text);
    },
    async finish(text) {
      if (closed) throw new Error('WPS card stream is already closed');
      closed = true;
      clearTimer();
      if (startPromise) await startPromise.catch(() => undefined);
      const finalText = sanitizeWpsOutboundMarkdown(text);
      if (card) return card.finish(finalText, { elapsedMs: Date.now() - startedAt });
      const result = await sendText(target, finalText);
      return {
        presentation: 'wps-xiezuo-text',
        providerMessageIds: [...(result?.providerMessageIds ?? [])],
      };
    },
    async fail(text) {
      if (closed) return { presentation: 'wps-xiezuo-text', providerMessageIds: [], deliveryOutcome: 'failed' };
      closed = true;
      clearTimer();
      if (startPromise) await startPromise.catch(() => undefined);
      if (card) return card.fail(text);
      try {
        const result = await sendText(target, text);
        return {
          presentation: 'wps-xiezuo-text',
          providerMessageIds: [...(result?.providerMessageIds ?? [])],
        };
      } catch {
        return { presentation: 'wps-xiezuo-text', providerMessageIds: [], deliveryOutcome: 'failed' };
      }
    },
    async beforeInteraction() {
      if (startPromise) await startPromise.catch(() => undefined);
      if (card) return card.beforeInteraction();
      // The interaction itself is a new prompt message; do not create a
      // progress card for a turn that has already paused for the user.
      clearTimer();
    },
    cancel() {
      closed = true;
      clearTimer();
      card?.cancel?.();
    },
  };
}
