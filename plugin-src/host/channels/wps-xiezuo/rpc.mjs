import { createConnectionDiagnostics, diagnosticRpcResult } from '../../../../src/channels/shared/connection-error.mjs';
import { TOKEN_BOT_ENDPOINTS, createTokenBotRpcHandler } from '../shared/rpc.mjs';
import { registerManagementRpc } from '../../../management-rpc.mjs';
import { resolveRpcAuthority } from '../../rpc-authority.mjs';

export const WPS_XIEZUO_RPC_CHANNEL = '/wps-xiezuo';
export const WPS_XIEZUO_ENDPOINTS = Object.freeze({
  ...TOKEN_BOT_ENDPOINTS,
  bindCredentials: 'bot.bind',
});

const BIND_KEYS = new Set(['appId', 'appSecret', 'baseUrl', 'name']);

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function bindPayloadFailure(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return 'bot.bind requires an object payload.';
  }
  if (Object.keys(payload).some((key) => !BIND_KEYS.has(key))) {
    return 'bot.bind contains an unknown field.';
  }
  const appId = text(payload.appId);
  const appSecret = text(payload.appSecret);
  if (!appId || appId.length > 256) return 'bot.bind requires a valid App ID.';
  if (!appSecret || appSecret.length > 4_096) return 'bot.bind requires a valid App Secret.';
  if (payload.baseUrl !== undefined && payload.baseUrl !== null
    && (typeof payload.baseUrl !== 'string' || payload.baseUrl.length > 2_048)) {
    return 'bot.bind baseUrl must be a string.';
  }
  if (payload.name !== undefined && (typeof payload.name !== 'string' || payload.name.length > 100)) {
    return 'bot.bind name must be at most 100 characters.';
  }
  return null;
}

function bindFailure(error) {
  if (error?.code === 'wps-token-failed' || error?.code === 'wps-token-invalid') {
    return {
      code: error.code,
      message: 'WPS App ID 或 App Secret 校验失败，请检查凭据后重试。',
    };
  }
  if (error?.code === 'wps-transport-failed') {
    return {
      code: error.code,
      message: '无法连接 WPS 开放平台，请检查网络或 API 地址后重试。',
    };
  }
  if (typeof error?.code === 'string' && error.code.startsWith('wps-')) {
    return { code: error.code, message: error.message || 'WPS 接入失败，请稍后重试。' };
  }
  return { code: 'wps-xiezuo-bind-failed', message: 'WPS 接入失败，请检查配置后重试。' };
}

function withRpcDetails(result) {
  if (result?.ok !== false) return result;
  return {
    ...result,
    error: { ...result.error, details: result.error?.details ?? {} },
  };
}

export function createWpsXiezuoRpcHandler(controller) {
  const diagnostics = controller.diagnostics ?? createConnectionDiagnostics({ channel: 'wps-xiezuo' });
  const tokenHandler = createTokenBotRpcHandler(controller, { channel: 'WPS 协作' });
  return async (endpoint, payload, signal) => {
    if (signal?.aborted) {
      return { ok: false, error: { code: 'cancelled', message: 'The request was cancelled.' } };
    }
    if (endpoint === WPS_XIEZUO_ENDPOINTS.bindCredentials) {
      const invalid = bindPayloadFailure(payload);
      if (invalid) return { ok: false, error: { code: 'bad-request', message: invalid } };
      try {
        return withRpcDetails({ ok: true, value: await controller.bindCredentials(payload) });
      } catch (error) {
        return withRpcDetails(diagnosticRpcResult(
          diagnostics,
          error,
          { ok: false, error: bindFailure(error) },
          { operation: endpoint },
        ));
      }
    }
    return withRpcDetails(await tokenHandler(endpoint, payload, signal));
  };
}

export function installWpsXiezuoRpc(ctx, controller, authority) {
  return registerManagementRpc(
    ctx,
    WPS_XIEZUO_RPC_CHANNEL,
    createWpsXiezuoRpcHandler(controller),
    { authority: resolveRpcAuthority(authority) },
  );
}
