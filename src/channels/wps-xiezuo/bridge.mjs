import { TextHarnessBridge, createTextBridgeStatus } from '../shared/text-harness-bridge.mjs';

export const WPS_XIEZUO_DESCRIPTOR = Object.freeze({
  key: 'wps-xiezuo',
  label: 'WPS 协作',
  connectionLabel: ' WPS 开放平台长连接',
  // WPS has a single "busy" reaction type. It marks the inbound message while
  // the turn is in flight and is removed when the turn settles.
  reactions: Object.freeze({ processing: 'emoji_busy', success: null, error: null }),
  emptyDirectAllowlistReply(senderId) {
    return `👋 机器人已连接，私聊白名单为空。\n\n你的 WPS 用户 ID\n${senderId}\n\n请复制上面的 ID，打开 DSH 设置 → IM机器人 → WPS 协作 → 更多设置 → 访问设置 → 私聊，点击「+」添加到白名单后保存。`;
  },
});

export class WpsXiezuoHarnessBridge extends TextHarnessBridge {
  constructor(options) {
    super({ ...options, descriptor: WPS_XIEZUO_DESCRIPTOR });
  }
}

export { createTextBridgeStatus as createWpsXiezuoBridgeStatus };
