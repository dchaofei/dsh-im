import { t } from '../shared/i18n.mjs';
import {
  buildWpsCardMessage,
  buildWpsCardUpdate,
  WPSXIEZUO_CARD_TEXT_MAX_BYTES,
} from './card.mjs';
import { sanitizeWpsOutboundMarkdown, splitWpsText } from './text.mjs';
import { formatWpsToolProgress } from './tool-progress.mjs';

const DEFAULT_INTERVAL_MS = 1_200;

function safeErrorCode(error) {
  return error?.code ?? error?.name ?? 'unknown';
}

function localTime(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatElapsed(ms) {
  const totalSeconds = Math.max(1, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return t('{seconds} 秒', { seconds });
  if (seconds === 0) return t('{minutes} 分钟', { minutes });
  return t('{minutes} 分 {seconds} 秒', { minutes, seconds });
}

function textContent(text) {
  return { text: { content: text, type: 'markdown' } };
}

/**
 * One WPS card that is updated in place while a turn runs. The card is created
 * with `messages/create` and refreshed with `messages/{id}/update`; updates are
 * coalesced and at most one update is in flight. Answers that do not fit the
 * card budget are delivered as ordinary text messages after the card shows the
 * "final result below" marker.
 */
export function createWpsCardStream({
  api,
  chatId,
  logger = console,
  signal,
  intervalMs = DEFAULT_INTERVAL_MS,
  maxCardTextBytes = WPSXIEZUO_CARD_TEXT_MAX_BYTES,
  title = t('WPS 协作'),
  initialText = t('正在处理…'),
  createMessage = (message, options) => api.createMessage(message, options),
  updateMessage = (messageId, message, options) => api.updateMessage(messageId, message, options),
} = {}) {
  if (!api && (!createMessage || !updateMessage)) throw new TypeError('WPS card stream requires the API client');
  if (typeof chatId !== 'string' || !chatId.trim()) throw new TypeError('WPS card stream requires a chatId');
  const waitMs = Number.isFinite(intervalMs) && intervalMs >= 0 ? intervalMs : DEFAULT_INTERVAL_MS;

  const providerMessageIds = [];
  let cardMessageId = null;
  let closed = false;
  let started = false;
  let pendingText = null;
  let timer = null;
  let inFlight = null;
  let lastWrittenText = null;

  const normalize = (value) => (typeof value === 'string' && value.trim() ? value : t('处理完成。'));

  async function writeCard(text, {
    forceChange = false,
    processingState = 'processing',
  } = {}) {
    signal?.throwIfAborted?.();
    let baseText = normalize(text);
    // WPS accepts an identical update as a no-op and does not push it to an
    // open client. A trailing space is invisible in Markdown but makes a
    // final-state change real when the base text did not change.
    if (forceChange && cardMessageId && baseText === lastWrittenText) {
      baseText = `${baseText} `;
    }
    // The card carries only the latest status (no transcript). Stamp the last
    // update below that status; when the status text is unchanged the caller
    // skips this write, so the clock never ticks on its own.
    const displayText = `${baseText}

${t('更新于 {time}', { time: localTime() })}`;
    if (!cardMessageId) {
      const result = await createMessage(buildWpsCardMessage({
        chatId, text: displayText, title, maxBytes: maxCardTextBytes, processingState,
      }), { signal });
      const id = typeof result?.message_id === 'string' && result.message_id ? result.message_id : null;
      if (!id) throw new Error('WPS card creation did not return a message_id');
      cardMessageId = id;
      if (!providerMessageIds.includes(id)) providerMessageIds.push(id);
    } else {
      await updateMessage(cardMessageId, buildWpsCardUpdate({
        text: displayText, title, maxBytes: maxCardTextBytes, processingState,
      }), { signal });
    }
    lastWrittenText = baseText;
  }

  const clearTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    if (closed || timer !== null || inFlight || pendingText === null) return;
    timer = setTimeout(() => {
      timer = null;
      void flushPending();
    }, waitMs);
    timer.unref?.();
  };

  async function flushPending() {
    if (closed || pendingText === null || inFlight) return;
    const text = pendingText;
    pendingText = null;
    if (text === lastWrittenText) return;
    const task = writeCard(text)
      .catch((error) => {
        logger.warn?.(`[dsh-im:wps-xiezuo] card update failed (${safeErrorCode(error)}); will retry on the next frame`);
      })
      .finally(() => {
        inFlight = null;
        if (!closed && pendingText !== null) schedule();
      });
    inFlight = task;
    await task;
  }

  async function start() {
    if (started) return;
    started = true;
    await writeCard(initialText);
  }

  function update(text) {
    if (closed || typeof text !== 'string' || !text.trim()) return;
    pendingText = sanitizeWpsOutboundMarkdown(text);
    schedule();
  }

  async function finish(text, { elapsedMs } = {}) {
    if (closed) throw new Error('WPS card stream is already closed');
    closed = true;
    clearTimer();
    pendingText = null;
    if (inFlight) await inFlight.catch(() => undefined);
    signal?.throwIfAborted?.();
    const finalText = sanitizeWpsOutboundMarkdown(typeof text === 'string' ? text : '');
    if (finalText === t('已停止。')) {
      await writeCard(finalText, { forceChange: true, processingState: 'processed' });
      return { presentation: 'wps-xiezuo-card', providerMessageIds: [...providerMessageIds] };
    }
    // The answer is always a fresh text message below the progress card.
    // WPS clients have been observed to miss the last in-place card update,
    // while a newly created message is reliably delivered.
    const textToSend = finalText.trim() ? finalText : t('处理完成。');
    try {
      await writeCard(t('⏳ 正在输出最终结果…'), { processingState: 'processing' });
    } catch (error) {
      logger.warn?.(`[dsh-im:wps-xiezuo] card final marker failed (${safeErrorCode(error)})`);
    }
    const chunks = splitWpsText(textToSend);
    let sent = 0;
    for (const chunk of chunks) {
      signal?.throwIfAborted?.();
      try {
        const result = await createMessage({
          type: 'text',
          receiver: { type: 'chat', receiver_id: chatId },
          content: textContent(chunk),
        }, { signal });
        if (typeof result?.message_id === 'string' && result.message_id) {
          if (!providerMessageIds.includes(result.message_id)) providerMessageIds.push(result.message_id);
        }
        sent += 1;
      } catch (error) {
        if (sent === 0) {
          try {
            await writeCard(t('❌ 出错'), { processingState: 'processed' });
          } catch {
            // The card also depends on the failing transport; the bridge will
            // still send the plain failure reply below.
          }
          throw error;
        }
        try {
          await writeCard(t('⚠️ 输出可能不完整'), { processingState: 'processed' });
        } catch {
          // Best effort only: the answer prefix was delivered, keep the
          // uncertain-delivery result rather than turning it into a failure.
        }
        return {
          presentation: 'wps-xiezuo-card',
          providerMessageIds: [...providerMessageIds],
          deliveryOutcome: 'unknown',
          reason: 'wps-text-partial',
        };
      }
    }
    const elapsed = Number.isFinite(elapsedMs) && elapsedMs >= 0
      ? `\n\n⏱ ${t('用时 {duration}', { duration: formatElapsed(elapsedMs) })}`
      : '';
    try {
      await writeCard(`${t('⤵️ 最终结果见下方')}${elapsed}`, { processingState: 'processed' });
    } catch (error) {
      logger.warn?.(`[dsh-im:wps-xiezuo] card completion marker failed (${safeErrorCode(error)})`);
    }
    return { presentation: 'wps-xiezuo-card', providerMessageIds: [...providerMessageIds] };
  }

  async function beforeInteraction() {
    if (closed) return;
    clearTimer();
    pendingText = null;
    if (inFlight) await inFlight.catch(() => undefined);
    if (cardMessageId) {
      try {
        await writeCard(t('⏸ 等待你的回复'), { processingState: 'processed' });
      } catch (error) {
        logger.warn?.(`[dsh-im:wps-xiezuo] could not retire the streaming card (${safeErrorCode(error)})`);
      }
      // The next frame creates a fresh card below the interaction message.
      cardMessageId = null;
      lastWrittenText = null;
    }
  }

  async function fail(text) {
    if (closed) {
      return {
        presentation: 'wps-xiezuo-card',
        providerMessageIds: [...providerMessageIds],
        deliveryOutcome: 'failed',
      };
    }
    closed = true;
    clearTimer();
    pendingText = null;
    if (inFlight) await inFlight.catch(() => undefined);
    const failureText = typeof text === 'string' && text.trim() ? text : t('处理失败。');
    try {
      await writeCard(`${t('❌ 出错')}\n\n${failureText}`, { processingState: 'processed' });
      return { presentation: 'wps-xiezuo-card', providerMessageIds: [...providerMessageIds] };
    } catch (error) {
      logger.warn?.(`[dsh-im:wps-xiezuo] card failure update failed (${safeErrorCode(error)})`);
      return {
        presentation: 'wps-xiezuo-card',
        providerMessageIds: [...providerMessageIds],
        deliveryOutcome: 'failed',
      };
    }
  }

  function cancel() {
    closed = true;
    clearTimer();
    pendingText = null;
  }

  return {
    get messageId() { return cardMessageId; },
    get providerMessageIds() { return [...providerMessageIds]; },
    get presentation() { return 'wps-xiezuo-card'; },
    start,
    update,
    toolProgress: formatWpsToolProgress,
    finish,
    fail,
    beforeInteraction,
    cancel,
  };
}
