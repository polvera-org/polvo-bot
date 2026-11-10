/** The same allow list the kit's Markdown uses for links an agent or a tool wrote. */
const SAFE_LINK = /^(https?:|mailto:)/i;

/**
 * A link from a card (an agent, a tool or a plugin wrote it) as an `href`: web and mail addresses
 * pass, anything else (`javascript:`, `data:`, a file path) becomes no link at all.
 */
export function safeHref(url: string | null | undefined): string | undefined {
  const trimmed = url?.trim();
  return trimmed && SAFE_LINK.test(trimmed) ? trimmed : undefined;
}
