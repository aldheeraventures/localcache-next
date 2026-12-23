/**
 * Only messages from a LocalCache-owned page may invoke extension UI commands.
 *
 * Do not reject sender.tab: an extension page opened as a normal browser tab
 * (for example, dashboard.html via options_ui or tabs.create) legitimately has
 * sender.tab. The origin must be the exact extension base URL and the sender
 * ID must match this extension. Content scripts have a website sender.url and
 * are rejected even though sender.id is the extension ID.
 */
export function isExtensionUiSender(sender, runtime) {
  const extensionBaseUrl = runtime?.getURL?.('');
  if (typeof extensionBaseUrl !== 'string' || !extensionBaseUrl) return false;
  return sender?.id === runtime.id
    && typeof sender?.url === 'string'
    && sender.url.startsWith(extensionBaseUrl);
}
