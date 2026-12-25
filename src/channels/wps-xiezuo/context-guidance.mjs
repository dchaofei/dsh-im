/** Default prompt guidance for a newly connected WPS bot. Users can edit it
 * later from the bot's context-enhancement settings. */
export const WPS_DEFAULT_CONTEXT_GUIDANCE =
  'WPS 不支持 Markdown 图片或本地文件链接；发图只用 dsh_im_return_file，不要写 ![](...) 或 [文件](本地路径)。';

export function defaultWpsContextEnhancement() {
  const scope = () => ({ enabled: true, fields: [], guidance: WPS_DEFAULT_CONTEXT_GUIDANCE });
  return { group: scope(), direct: scope() };
}
