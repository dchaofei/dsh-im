import { TOKEN_BOT_ENDPOINTS, createTokenChannelApi } from '../shared/token-api.js';

export const WPS_XIEZUO_RPC_CHANNEL = '/wps-xiezuo';
export const WPS_XIEZUO_ENDPOINTS = Object.freeze({
  ...TOKEN_BOT_ENDPOINTS,
  bindCredentials: 'bot.bind',
});

const api = createTokenChannelApi('WPS 协作', ' WPS 开放平台长连接');
export { api as wpsXiezuoClientApi };
export const unwrapRpcResult = api.unwrapRpcResult;
export const normalizeSnapshot = api.normalizeSnapshot;
export const presentError = api.presentError;
