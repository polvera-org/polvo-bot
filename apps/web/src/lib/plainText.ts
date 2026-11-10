/**
 * Chat text keeps its line breaks: a single newline outside a code fence becomes a hard break,
 * the way the plain-text bubble showed it. Blank lines, lists and tables are unaffected.
 */
export function chatBreaks(md: string): string {
  let fenced = false;
  return md
    .split("\n")
    .map((line, i, all) => {
      if (/^ {0,3}(`{3,}|~{3,})/.test(line)) fenced = !fenced;
      const next = all[i + 1];
      if (fenced || next === undefined || line.trim() === "" || next.trim() === "") return line;
      if (/^ {0,3}(`{3,}|~{3,})/.test(line) || /^ {0,3}(`{3,}|~{3,})/.test(next)) return line;
      return line.endsWith("  ") ? line : `${line}  `;
    })
    .join("\n");
}

/**
 * Markdown to readable plain text, for one-line previews (chat list, run card, sheet subtitle)
 * where `**bold**` and `- ` markers would show as noise. Not a parser: a forgiving cleanup that
 * keeps the words and drops the syntax. Full rendering goes through the kit's `Markdown`.
 */
export function markdownToPlain(md: string): string {
  let t = md.replace(/\r\n?/g, "\n");
  // fenced code: keep the code, drop the fence lines
  t = t.replace(/^ {0,3}(`{3,}|~{3,})[^\n]*$/gm, "");
  // display math delimiters
  t = t.replace(/\$\$([\s\S]*?)\$\$/g, "$1");
  // images and links keep their text
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  t = t.replace(/<(https?:[^>\s]+)>/g, "$1");
  // tables: drop the divider row, join cells
  t = t.replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(\|[ \t]*:?-{2,}:?[ \t]*)*\|?[ \t]*$/gm, "");
  t = t.replace(/^[ \t]*\|(.*)\|[ \t]*$/gm, (_m, row: string) =>
    row
      .split("|")
      .map((c) => c.trim())
      .filter(Boolean)
      .join(" · "),
  );
  // block markers
  t = t.replace(/^ {0,3}#{1,6}\s+/gm, "");
  t = t.replace(/^ {0,3}>\s?/gm, "");
  t = t.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, "");
  t = t.replace(/^ {0,3}([-*_])(\s*\1){2,}\s*$/gm, "");
  // inline: code, emphasis, strike
  t = t.replace(/`+([^`]*)`+/g, "$1");
  t = t.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2");
  t = t.replace(/(?<![\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, "$1");
  t = t.replace(/(?<![\w_])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1");
  t = t.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1");
  // inline math: `$x^2$` keeps x^2 (a price like "$5 and $10" has a space before the closing $)
  t = t.replace(/(?<![\w$])\$(?=[^\s$\d])([^$\n]*?[^\s$])\$(?!\d)/g, "$1");
  // backslash escapes
  t = t.replace(/\\([\\`*_{}[\]()#+\-.!|~$>])/g, "$1");
  return t
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s{2,}/g, " ")
    .trim();
}
