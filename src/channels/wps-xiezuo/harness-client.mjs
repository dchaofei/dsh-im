import { HarnessClient } from '../shared/harness-client.mjs';

export class WpsXiezuoHarnessClient extends HarnessClient {
  constructor(options) {
    super({ ...options, rpcIdPrefix: 'wps-xiezuo', logPrefix: 'dsh-wps-xiezuo' });
  }
}
