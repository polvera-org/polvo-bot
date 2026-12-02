/**
 * Markup checks for a deploy (PAGE-2), after ref-a `html-scan.ts` and the static part of
 * `a11y.ts`. ref-a used parse5 and saxes; the dependency rule here allows neither, so this is a
 * small tag scanner of its own. It walks start tags the way the HTML tokenizer does for
 * well-formed input (comments, doctype, raw-text elements such as `script` and `style` are
 * skipped whole; attribute values are entity-decoded, then stripped of whitespace and control
 * characters before URL checks), and reports the first problem per file.
 *
 * It is hygiene, not the security boundary. Malformed markup that a browser repairs differently
 * could slip a construct past it. The boundary is the serving side: every page is served with
 * `Content-Security-Policy: sandbox ...`, so its scripts run in an opaque origin with no access
 * to the app (architecture 13.3).
 */
import type { DeployIssue, DeployIssueReason } from "./errors.js";

export interface Attr {
  name: string;
  value: string;
}

export interface StartTag {
  name: string;
  attrs: Attr[];
  line: number;
}

/** What the static accessibility rules need from one HTML document. */
export interface HtmlFacts {
  isDocument: boolean;
  lang: string | null;
  title: string | null;
  hasViewport: boolean;
  imagesWithoutAlt: number;
  firstImageWithoutAltLine: number | null;
}

/** Elements whose content is raw text: skipped whole, never scanned as tags. */
const RAW_TEXT = new Set(["script", "style", "xmp", "iframe", "noembed", "noframes", "noscript", "textarea", "title", "plaintext"]);

const FRAME_ELEMENTS = new Set(["iframe", "frame", "frameset", "object", "embed", "applet", "portal"]);

const URL_ATTRIBUTES = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "data",
  "poster",
  "background",
  "cite",
  "longdesc",
  "ping",
  "manifest",
  "codebase",
  "lowsrc",
  "dynsrc",
  "icon",
  "profile",
  "usemap",
  "classid",
  "archive",
  "to",
  "from",
  "values",
]);
const SRCSET_ATTRIBUTES = new Set(["srcset", "imagesrcset"]);

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  colon: ":",
  tab: "\t",
  newline: "\n",
  nbsp: " ",
  sol: "/",
  lpar: "(",
  rpar: ")",
};

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);?/gi, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}

/** Strips ASCII whitespace, C0 controls and DEL anywhere, then lowercases. */
function normalize(value: string): string {
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000- \u007f]+/g, "").toLowerCase();
}

const isScriptUrl = (value: string) => {
  const v = normalize(value);
  return v.startsWith("javascript:") || v.startsWith("vbscript:");
};

/** `content` of a meta refresh leaves the site when it names a scheme or is protocol-relative. */
function refreshLeavesSite(content: string): boolean {
  const m = /^\s*[0-9.]*\s*[;,]?\s*(?:url\s*=\s*)?(.*)$/i.exec(content);
  const target = normalize((m?.[1] ?? "").trim().replace(/^['"]|['"]$/g, ""));
  if (target === "") return false;
  return /^[a-z][a-z0-9+.-]*:/.test(target) || /^[\\/]{2}/.test(target);
}

/**
 * Start tags of an HTML document, in order. `onRawText` receives the text of raw-text elements
 * (used for `<title>`).
 */
export function* htmlStartTags(html: string, onRawText?: (tag: string, text: string) => void): Generator<StartTag> {
  const n = html.length;
  let i = 0;
  let line = 1;
  let counted = 0;
  const lineAt = (pos: number) => {
    for (; counted < pos; counted++) if (html.charCodeAt(counted) === 10) line++;
    return line;
  };
  while (i < n) {
    const lt = html.indexOf("<", i);
    if (lt < 0) return;
    i = lt;
    const next = html[i + 1] ?? "";
    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (next === "!" || next === "?" || next === "/") {
      const end = html.indexOf(">", i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    if (!/[A-Za-z]/.test(next)) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < n && !/[\s/>]/.test(html[j]!)) j++;
    const name = html.slice(i + 1, j).toLowerCase();
    const attrs: Attr[] = [];
    while (j < n) {
      while (j < n && /[\s/]/.test(html[j]!)) j++;
      if (j >= n) break;
      if (html[j] === ">") {
        j++;
        break;
      }
      let k = j + 1; // the first character is part of the name even when it is "="
      while (k < n && !/[\s/>=]/.test(html[k]!)) k++;
      const attrName = html.slice(j, k).toLowerCase();
      j = k;
      while (j < n && /\s/.test(html[j]!)) j++;
      let value = "";
      if (html[j] === "=") {
        j++;
        while (j < n && /\s/.test(html[j]!)) j++;
        const q = html[j];
        if (q === '"' || q === "'") {
          const end = html.indexOf(q, j + 1);
          value = html.slice(j + 1, end < 0 ? n : end);
          j = end < 0 ? n : end + 1;
        } else {
          let e = j;
          while (e < n && !/[\s>]/.test(html[e]!)) e++;
          value = html.slice(j, e);
          j = e;
        }
      }
      attrs.push({ name: attrName, value: decodeEntities(value) });
    }
    yield { name, attrs, line: lineAt(i) };
    i = j;
    if (RAW_TEXT.has(name)) {
      if (name === "plaintext") return;
      const close = new RegExp(`</${name}[\\s/>]`, "gi");
      close.lastIndex = i;
      const m = close.exec(html);
      const end = m ? m.index : n;
      onRawText?.(name, html.slice(i, end));
      i = end;
    }
  }
}

export interface MarkupIssue {
  reason: DeployIssueReason;
  detail: string;
  line?: number;
}

function htmlTagIssue(tag: StartTag): MarkupIssue | null {
  const at = (reason: DeployIssueReason, detail: string): MarkupIssue => ({ reason, detail, line: tag.line });
  const value = (n: string) => tag.attrs.find((a) => a.name === n)?.value;
  if (FRAME_ELEMENTS.has(tag.name)) return at("embedded_frame", `<${tag.name}> element`);
  if (tag.name === "base") return at("base_element", "<base> element");
  if (tag.name === "input" && normalize(value("type") ?? "") === "password") {
    return at("password_input", `<input type="password">`);
  }
  if (tag.name === "meta" && normalize(value("http-equiv") ?? "") === "refresh" && refreshLeavesSite(value("content") ?? "")) {
    return at("meta_refresh", `<meta http-equiv="refresh"> to another site`);
  }
  for (const a of tag.attrs) {
    if (a.name.startsWith("on")) return at("event_handler", `"${a.name}" event handler attribute on <${tag.name}>`);
    if (URL_ATTRIBUTES.has(a.name) && isScriptUrl(a.value)) return at("script_url", `script URL in "${a.name}" on <${tag.name}>`);
    if (SRCSET_ATTRIBUTES.has(a.name) && a.value.split(",").some((c) => isScriptUrl(c.trim().split(/\s+/)[0] ?? ""))) {
      return at("script_url", `script URL in "${a.name}" on <${tag.name}>`);
    }
    if (a.name === "autocomplete" && a.value.toLowerCase().split(/\s+/).some((t) => t.startsWith("cc-"))) {
      return at("card_autocomplete", `payment-card autocomplete on <${tag.name}>`);
    }
  }
  return null;
}

/** First disallowed construct in an HTML file, and the facts the accessibility rules read. */
export function scanHtml(html: string): { issue: MarkupIssue | null; facts: HtmlFacts } {
  const facts: HtmlFacts = {
    isDocument: false,
    lang: null,
    title: null,
    hasViewport: false,
    imagesWithoutAlt: 0,
    firstImageWithoutAltLine: null,
  };
  let issue: MarkupIssue | null = null;
  for (const tag of htmlStartTags(html, (name, text) => {
    if (name === "title" && facts.title === null) facts.title = decodeEntities(text).trim();
  })) {
    if (tag.name === "html") {
      facts.isDocument = true;
      facts.lang = tag.attrs.find((a) => a.name === "lang")?.value.trim() || null;
    } else if (tag.name === "body" || tag.name === "head") {
      facts.isDocument = true;
    } else if (tag.name === "meta" && tag.attrs.some((a) => a.name === "name" && a.value.toLowerCase() === "viewport")) {
      facts.hasViewport = true;
    } else if (tag.name === "img" && !tag.attrs.some((a) => a.name === "alt")) {
      facts.imagesWithoutAlt++;
      facts.firstImageWithoutAltLine ??= tag.line;
    }
    issue ??= htmlTagIssue(tag);
  }
  return { issue, facts };
}

/**
 * First disallowed construct in an SVG (`svg: true`) or other XML file. Refused: DOCTYPE (no
 * entities), processing instructions other than the XML declaration, event handlers and script
 * URLs anywhere, and in SVG `<script>`, `<foreignObject>`, links that leave the file and
 * animations of `href`.
 */
export function scanXml(text: string, o: { svg: boolean }): MarkupIssue | null {
  const n = text.length;
  let i = 0;
  let line = 1;
  let counted = 0;
  const lineAt = (pos: number) => {
    for (; counted < pos; counted++) if (text.charCodeAt(counted) === 10) line++;
    return line;
  };
  while (i < n) {
    const lt = text.indexOf("<", i);
    if (lt < 0) return null;
    i = lt;
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (text.startsWith("<![CDATA[", i)) {
      const end = text.indexOf("]]>", i + 9);
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (/^<!doctype/i.test(text.slice(i, i + 9))) {
      return { reason: "markup_doctype", detail: "DOCTYPE declaration (entities are not allowed)", line: lineAt(i) };
    }
    if (text[i + 1] === "?") {
      const end = text.indexOf("?>", i);
      const isDecl = /^<\?xml[\s?]/.test(text.slice(i, i + 6)) && text.slice(0, i).trim() === "";
      if (!isDecl) return { reason: "markup_processing_instruction", detail: "processing instruction", line: lineAt(i) };
      i = end < 0 ? n : end + 2;
      continue;
    }
    if (text[i + 1] === "/" || text[i + 1] === "!") {
      const end = text.indexOf(">", i);
      i = end < 0 ? n : end + 1;
      continue;
    }
    let j = i + 1;
    while (j < n && !/[\s/>]/.test(text[j]!)) j++;
    const qname = text.slice(i + 1, j);
    const local = (qname.includes(":") ? qname.slice(qname.indexOf(":") + 1) : qname).toLowerCase();
    const tagLine = lineAt(i);
    if (o.svg && local === "script") return { reason: "svg_script", detail: "<script> element", line: tagLine };
    if (o.svg && local === "foreignobject") return { reason: "svg_foreign_object", detail: "<foreignObject> element", line: tagLine };
    // attributes: name="value" or name='value'
    const attrRe = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')|>/g;
    attrRe.lastIndex = j;
    for (let m = attrRe.exec(text); m; m = attrRe.exec(text)) {
      if (m[0] === ">") {
        j = m.index + 1;
        break;
      }
      j = attrRe.lastIndex;
      const name = m[1]!;
      const attrLocal = (name.includes(":") ? name.slice(name.indexOf(":") + 1) : name).toLowerCase();
      const value = decodeEntities(m[3] ?? m[4] ?? "");
      if (attrLocal.startsWith("on")) return { reason: "event_handler", detail: `"${name}" event handler attribute on <${qname}>`, line: tagLine };
      if (isScriptUrl(value)) return { reason: "script_url", detail: `script URL in "${name}" on <${qname}>`, line: tagLine };
      if (o.svg && attrLocal === "href" && !value.trim().startsWith("#")) {
        return { reason: "svg_external_href", detail: `"${name}" not pointing inside the file on <${qname}>`, line: tagLine };
      }
      if (o.svg && attrLocal === "attributename" && /^(xlink:)?href$/i.test(value.trim())) {
        return { reason: "svg_external_href", detail: `animation of "href" on <${qname}>`, line: tagLine };
      }
    }
    i = Math.max(j, i + 1);
  }
  return null;
}

const MESSAGES: Partial<Record<DeployIssueReason, string>> = {
  password_input: "Pages can't contain password fields",
  card_autocomplete: "Pages can't ask for payment-card details",
  embedded_frame: "Pages can't embed other pages or plugins",
  event_handler: "Inline event handlers are not allowed",
  script_url: "javascript: links are not allowed",
  meta_refresh: "Automatic redirects to other sites are not allowed",
  base_element: "A <base> element is not allowed",
};

export function markupIssue(file: string, found: MarkupIssue): DeployIssue {
  const lead = MESSAGES[found.reason] ?? "This markup is not allowed";
  const where = found.line === undefined ? "" : ` (line ${found.line})`;
  return {
    reason: found.reason,
    message: `${lead}: ${found.detail} in "${file}"${where}.`,
    file,
    ...(found.line === undefined ? {} : { line: found.line }),
  };
}

// --- static accessibility rules ---------------------------------------------------------------

/** An accessibility finding. Advisory: it is shown on the approval card, it never blocks. */
export interface A11yWarning {
  rule: "html-lang" | "document-title" | "image-alt" | "meta-viewport";
  file: string;
  message: string;
}

/**
 * The static subset of ref-a's axe check (`a11y.ts` runs axe in a browser, which v1 does not
 * have). Not run: colour contrast, ARIA validity, landmarks, focus order, link names, heading
 * order and everything else that needs a rendered page.
 */
export const A11Y_RULES_NOT_RUN = [
  "color-contrast",
  "aria-*",
  "landmarks",
  "link-name",
  "button-name",
  "heading-order",
  "focus-order",
] as const;

export function a11yWarnings(file: string, f: HtmlFacts): A11yWarning[] {
  if (!f.isDocument) return [];
  const out: A11yWarning[] = [];
  if (!f.lang) out.push({ rule: "html-lang", file, message: `${file}: <html> has no lang attribute.` });
  if (!f.title) out.push({ rule: "document-title", file, message: `${file}: the page has no <title>.` });
  if (!f.hasViewport) out.push({ rule: "meta-viewport", file, message: `${file}: no <meta name="viewport">; phones will zoom out.` });
  if (f.imagesWithoutAlt > 0) {
    out.push({
      rule: "image-alt",
      file,
      message: `${file}: ${f.imagesWithoutAlt} image(s) without alt text (first on line ${f.firstImageWithoutAltLine}).`,
    });
  }
  return out;
}
