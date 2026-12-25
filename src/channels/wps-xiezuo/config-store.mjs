import {
  deriveTokenBotIdentity,
  maskPlatformId,
  TokenBotConfigStore,
} from '../shared/token-config-store.mjs';
import { normalizeWpsBaseUrl } from './auth.mjs';

const IDENTITY_OPTIONS = Object.freeze({
  botPrefix: 'wpsxiezuo',
  tokenRefPrefix: 'DSH_WPS_XIEZUO_SECRET',
});

export function deriveWpsXiezuoBotIdentity(appId) {
  return deriveTokenBotIdentity(appId, IDENTITY_OPTIONS);
}

export function maskWpsXiezuoAppId(appId) {
  return maskPlatformId(appId, 'WPS 协作');
}

function normalizeExtension(value) {
  const extension = {};
  if (value.baseUrl !== undefined && value.baseUrl !== null && value.baseUrl !== '') {
    try {
      extension.baseUrl = normalizeWpsBaseUrl(value.baseUrl);
    } catch {
      return null;
    }
  }
  if (value.companyId !== undefined && value.companyId !== null && value.companyId !== '') {
    const companyId = typeof value.companyId === 'string' ? value.companyId.trim() : '';
    if (!/^[A-Za-z0-9._-]{1,128}$/u.test(companyId)) return null;
    extension.companyId = companyId;
  }
  return extension;
}

export class WpsXiezuoConfigStore extends TokenBotConfigStore {
  constructor(path) {
    super(path, {
      channel: 'WPS 协作',
      ...IDENTITY_OPTIONS,
      normalizeBotExtension: normalizeExtension,
    });
  }
}
