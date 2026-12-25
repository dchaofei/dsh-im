import { ConnectionError } from '../../connection-error.js';
import * as React from 'react';
import { WpsXiezuoLogoGlyph } from '../../channel-logos.js';
import { createTokenChannelSettings } from '../shared/token-channel.js';
import { WPS_XIEZUO_ENDPOINTS, wpsXiezuoClientApi } from './api.js';
import { installWpsXiezuoStyles } from './styles.js';
import { h } from '../../i18n.js';

function Field({
  label, value, onChange, placeholder, busy, type = 'text', required = false,
}) {
  return h('label', { className: 'dim-credentialField' },
    h('span', null, label),
    h('input', {
      value,
      onChange: (event) => onChange(event.target.value),
      placeholder,
      type,
      autoCapitalize: 'none',
      autoCorrect: 'off',
      spellCheck: false,
      autoComplete: 'off',
      disabled: busy,
      required,
    }));
}

function CredentialPanel({ busy, error, onSubmit, onCancel }) {
  const [appId, setAppId] = React.useState('');
  const [appSecret, setAppSecret] = React.useState('');
  const [baseUrl, setBaseUrl] = React.useState('');
  const [name, setName] = React.useState('');
  const trimmedBaseUrl = baseUrl.trim();
  const trimmedName = name.trim();
  return h('section', { className: 'ddt-card dim-surfaceCard dim-wpsCredentialPanel' },
    h('h3', null, '接入 WPS 协作机器人'),
    h('p', null, '在 WPS 开放平台创建企业自建应用并开启协作机器人能力，订阅消息事件后，填写 App ID 和 App Secret。'),
    h('p', null, '需要为应用开通协作消息收发权限，并启用事件长连接（kso.app_chat.message）。'),
    h('div', { className: 'dim-credentialGrid' },
      h(Field, {
        label: 'App ID', value: appId, onChange: setAppId, placeholder: 'AK…', busy, required: true,
      }),
      h(Field, {
        label: 'App Secret', value: appSecret, onChange: setAppSecret, placeholder: 'App Secret', type: 'password', busy, required: true,
      })),
    h('details', { className: 'dim-credentialAdvanced' },
      h('summary', null, '高级设置（可选）'),
      h('div', { className: 'dim-credentialGrid' },
        h(Field, {
          label: '机器人名称', value: name, onChange: setName, placeholder: 'WPS 协作', busy,
        }),
        h(Field, {
          label: 'API 地址', value: baseUrl, onChange: setBaseUrl, placeholder: 'https://openapi.wps.cn', busy,
        }))),
    error ? h(ConnectionError, { error }) : null,
    h('div', { className: 'ddt-actions dim-viewActions' },
      h('button', { type: 'button', className: 'ddt-button', onClick: onCancel, disabled: busy }, '取消'),
      h('button', {
        type: 'button',
        className: 'ddt-button',
        'data-kind': 'primary',
        disabled: busy || !appId.trim() || !appSecret.trim(),
        onClick: () => onSubmit({
          appId: appId.trim(),
          appSecret: appSecret.trim(),
          ...(trimmedBaseUrl ? { baseUrl: trimmedBaseUrl } : {}),
          ...(trimmedName ? { name: trimmedName } : {}),
        }),
      }, busy ? '正在校验…' : '验证并接入')));
}

const channel = createTokenChannelSettings({
  channel: 'WPS 协作',
  settingsChannel: 'wpsXiezuo',
  endpoints: WPS_XIEZUO_ENDPOINTS,
  api: wpsXiezuoClientApi,
  LogoGlyph: WpsXiezuoLogoGlyph,
  installStyles: installWpsXiezuoStyles,
  pageClass: 'dim-pageWpsXiezuo',
  avatarClass: 'dim-avatarWpsXiezuo',
  connectionLabel: ' WPS 开放平台长连接',
  tokenPlaceholder: '',
  emptyTitle: '接入 WPS 协作',
  emptyDescription: '使用 WPS 开放平台企业自建应用的 App ID 和 App Secret，把 WPS 协作的私聊和群聊接入 DSH。',
  platformLabel: 'WPS 开放平台',
  credentialPayload: (values) => values,
  CredentialPanel,
  credentialAriaLabel: '使用 App ID 和 App Secret 接入 WPS 协作机器人',
  credentialOpenLabel: '填写应用凭据',
  credentialNoun: 'App ID 和 App Secret',
  emptyActionLabel: '填写应用凭据',
});

export const WpsXiezuoSettingsTab = channel.SettingsTab;
export const WpsXiezuoAccountCard = channel.AccountCard;
export { WPS_XIEZUO_ENDPOINTS, WPS_XIEZUO_RPC_CHANNEL } from './api.js';
