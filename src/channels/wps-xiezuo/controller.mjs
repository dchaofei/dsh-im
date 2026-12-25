import { TokenBotController } from '../shared/token-bot-controller.mjs';
import { WpsXiezuoApi } from './api.mjs';
import { normalizeWpsBaseUrl } from './auth.mjs';
import { WPS_XIEZUO_DESCRIPTOR } from './bridge.mjs';
import { deriveWpsXiezuoBotIdentity, maskWpsXiezuoAppId } from './config-store.mjs';

function cleanString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** Verify the App ID + App Secret pair by obtaining a client-credentials token. */
export async function inspectWpsXiezuoCredentials({ appId, appSecret, baseUrl } = {}) {
  const api = new WpsXiezuoApi({
    appId,
    appSecret,
    ...(baseUrl ? { baseUrl } : {}),
  });
  await api.getAccessToken();
  return { platformId: appId };
}

/**
 * WPS applications authenticate with an App ID + App Secret pair. The token
 * controller's default single-token input does not fit; override only the
 * bind-input resolution and reuse its lifecycle, status and error handling.
 */
export class WpsXiezuoController extends TokenBotController {
  #inspectCredentials;

  constructor(options) {
    super({
      ...options,
      descriptor: WPS_XIEZUO_DESCRIPTOR,
      deriveIdentity: deriveWpsXiezuoBotIdentity,
      maskPlatformId: maskWpsXiezuoAppId,
      // The base class requires an inspector for the single-token flow; WPS
      // always enters through resolveBindInput below instead.
      inspectToken: options.inspectToken ?? (async () => {
        throw Object.assign(new Error('WPS 协作需要使用 App ID 和 App Secret 接入'), {
          code: 'wps-use-app-credentials',
        });
      }),
    });
    this.#inspectCredentials = options.inspectCredentials ?? inspectWpsXiezuoCredentials;
  }

  async resolveBindInput(payload = {}) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new TypeError('WPS 接入参数格式无效');
    }
    const appId = cleanString(payload.appId);
    const appSecret = cleanString(payload.appSecret);
    if (!appId) throw new TypeError('请填写 WPS App ID');
    if (!appSecret) throw new TypeError('请填写 WPS App Secret');
    if (appId.length > 256) throw new TypeError('WPS App ID 过长');
    if (appSecret.length > 4_096) throw new TypeError('WPS App Secret 过长');
    const rawBaseUrl = cleanString(payload.baseUrl);
    let baseUrl;
    if (rawBaseUrl) {
      try {
        baseUrl = normalizeWpsBaseUrl(rawBaseUrl);
      } catch (error) {
        throw new TypeError('WPS API 地址无效', { cause: error });
      }
    }
    const requestedName = cleanString(payload.name);
    const name = requestedName ? requestedName.slice(0, 100) : 'WPS 协作';
    const inspected = await this.#inspectCredentials({ appId, appSecret, ...(baseUrl ? { baseUrl } : {}) });
    if (cleanString(inspected?.platformId) && cleanString(inspected.platformId) !== appId) {
      throw new Error('WPS 凭据校验返回了不一致的应用身份');
    }
    return {
      credential: appSecret,
      platformId: appId,
      name,
      username: null,
      extras: { ...(baseUrl ? { baseUrl } : {}) },
    };
  }
}
