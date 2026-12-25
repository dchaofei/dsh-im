import { t } from '../shared/i18n.mjs';

const DESCRIPTION_LIMIT = 200;
const SHELL_TOOL_NAMES = new Set([
  'bash', 'shell', 'sh', 'zsh', 'pwsh', 'powershell', 'exec', 'exec_command', 'run_shell_command',
]);

function clip(value, limit = DESCRIPTION_LIMIT) {
  const characters = [...value];
  return characters.length > limit ? `${characters.slice(0, limit - 1).join('')}…` : value;
}

function toolDescription(argumentsValue) {
  let record = null;
  if (typeof argumentsValue === 'string') {
    const trimmed = argumentsValue.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      record = parsed;
    } catch {
      return null;
    }
  } else if (argumentsValue && typeof argumentsValue === 'object' && !Array.isArray(argumentsValue)) {
    record = argumentsValue;
  }
  if (!record) return null;
  const description = record.description;
  if (typeof description !== 'string') return null;
  const normalized = description.replace(/\s+/gu, ' ').trim();
  return normalized ? clip(normalized) : null;
}

/**
 * WPS status line for a tool call. Like the DSH desktop process list, prefer
 * the tool's own description ("运行命令 · …") over a bare tool name.
 */
export function formatWpsToolProgress(name, argumentsValue) {
  const toolName = typeof name === 'string' && name.trim() ? name.trim() : t('工具');
  const description = toolDescription(argumentsValue);
  if (!description) return t('正在使用{name}…', { name: toolName });
  if (SHELL_TOOL_NAMES.has(toolName.toLowerCase())) {
    return t('运行命令 · {description}', { description });
  }
  return t('正在使用{name} · {description}', { name: toolName, description });
}
