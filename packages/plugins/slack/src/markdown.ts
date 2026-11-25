// Markdown as agents write it -> Slack mrkdwn, and splitting long text into postable pieces.
// Ported from `cib:apps/agentd/src/render.ts` (`escapeSlack`, `mdToMrkdwn`) and
// `cib:apps/agentd/src/slack.ts` (`chunkText`), with numbered lists, images and code-fence-aware
// splitting added.
import { SlackError } from "./api.js";

/** Under Slack's 4,000-character guidance for one message's text. */
export const SLACK_CHUNK = 3_900;

/**
 * Escapes Slack's control characters, so agent text cannot write `<!channel>` or a fake link.
 * Code is escaped too: Slack shows `&lt;` in code as `<`.
 */
export const escapeSlack = (s: string): string =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * Converts markdown to mrkdwn. Escapes first, then: `**bold**` and `__bold__` -> `*bold*`,
 * `*italic*` -> `_italic_`, headings -> a bold line, `~~x~~` -> `~x~`, `[text](url)` and
 * `![alt](url)` -> `<url|text>`, `-`/`*`/`+` bullets -> `•`. Code spans and fenced blocks are
 * kept as they are (fence language tags dropped, which Slack would show as text).
 */
export function toMrkdwn(markdown: string): string {
  const code: string[] = [];
  const B = "\uE001"; // bold marker, so the italic pass cannot touch it
  const hold = (m: string) => `\uE000${code.push(m) - 1}\uE000`;
  let t = escapeSlack(markdown.replace(/\r\n/g, "\n"));
  t = t
    .replace(/```[^\n`]*\n([\s\S]*?)```/g, (_m, body: string) => hold("```\n" + body + "```"))
    .replace(/```[\s\S]*?```/g, hold)
    .replace(/`[^`\n]+`/g, hold);
  t = t
    .replace(/!\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/g, (_m, alt: string, url: string) =>
      hold(`<${url}|${alt || url}>`),
    )
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_m, text: string, url: string) =>
      hold(`<${url}|${text.replaceAll("|", "¦")}>`),
    )
    .replace(/\*\*(?=\S)([^\n]+?)\*\*/g, `${B}$1${B}`)
    .replace(/(^|\W)__(?=\S)([^\n]+?)__(?=\W|$)/g, `$1${B}$2${B}`)
    .replace(/^(\s*)#{1,6}\s+(.+?)\s*#*\s*$/gm, `$1${B}$2${B}`)
    .replace(/^(\s*)[-*+]\s+/gm, "$1• ")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]+?)\*(?![\w*])/g, "$1_$2_")
    .replace(/~~(?=\S)([^~\n]+?)~~/g, "~$1~")
    .replace(/^(\s*)([-*_])\2{2,}\s*$/gm, "$1――――――")
    .replaceAll(B, "*");
  // Code may hold another held piece's marker only if it was held first; restore until stable.
  for (let i = 0; i < 3 && t.includes("\uE000"); i++)
    t = t.replace(/\uE000(\d+)\uE000/g, (_m, n: string) => code[Number(n)]!);
  return t;
}

/**
 * Splits text into pieces of at most `max` characters: at a paragraph break if there is one in
 * the second half of the window, else a line break, else a space, else hard. A fenced code block
 * cut in two is closed at the end of one piece and reopened at the start of the next.
 */
export function splitText(text: string, max = SLACK_CHUNK): string[] {
  if (max < 20) throw new SlackError("invalid_input", "max is too small");
  const out: string[] = [];
  let rest = text;
  let reopen = false;
  while (rest.length > 0) {
    const room = max - (reopen ? 4 : 0) - 4; // room for "```\n" before and "\n```" after
    if (rest.length <= max - (reopen ? 4 : 0)) {
      out.push((reopen ? "```\n" : "") + rest);
      break;
    }
    const window = rest.slice(0, room);
    let cut = window.lastIndexOf("\n\n");
    if (cut < room / 2) cut = window.lastIndexOf("\n");
    if (cut < room / 2) cut = window.lastIndexOf(" ");
    if (cut < room / 2) cut = room;
    let piece = rest.slice(0, cut);
    rest = rest.slice(cut).replace(/^\n+/, "").replace(/^ /, "");
    const prefix: string = reopen ? "```\n" : "";
    const fences: number = ((prefix + piece).match(/```/g) ?? []).length;
    const open: boolean = fences % 2 === 1;
    if (open) piece = `${piece}\n\`\`\``;
    out.push(prefix + piece);
    reopen = open;
  }
  return out.filter((p) => p.trim().length > 0);
}
