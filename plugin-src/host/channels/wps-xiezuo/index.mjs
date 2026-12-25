import { createProductionController } from './production.mjs';
import { createWpsXiezuoRpcHandler, installWpsXiezuoRpc, WPS_XIEZUO_RPC_CHANNEL } from './rpc.mjs';
import { installProductionChannel } from '../shared/startup.mjs';

export const name = 'dsh-im-wps-xiezuo-host';
export const inject = ['connection', 'credentials', 'typertGateway'];

export async function apply(ctx, config = {}) {
  if (config?.controller) {
    return installWpsXiezuoRpc(ctx, config.controller, config.rpcAuthority);
  }
  return installProductionChannel(ctx, config, {
    channel: 'wps-xiezuo',
    rpcChannel: WPS_XIEZUO_RPC_CHANNEL,
    createProduction: () => createProductionController(ctx, config, config.internals ?? {}),
    createHandler: (controller) => createWpsXiezuoRpcHandler(controller),
  });
}

export { createProductionController } from './production.mjs';
export {
  WPS_XIEZUO_ENDPOINTS,
  WPS_XIEZUO_RPC_CHANNEL,
  createWpsXiezuoRpcHandler,
  installWpsXiezuoRpc,
} from './rpc.mjs';
export { WpsXiezuoController } from '../../../../src/channels/wps-xiezuo/controller.mjs';
export { WpsXiezuoConfigStore, deriveWpsXiezuoBotIdentity, maskWpsXiezuoAppId } from '../../../../src/channels/wps-xiezuo/config-store.mjs';
