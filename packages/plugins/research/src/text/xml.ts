// A small, bounded reader for RSS 2.0, RSS 1.0 (RDF) and Atom documents. It replaces cib's
// `fast-xml-parser` dependency: feeds are read element by element with regular expressions,
// only the five XML entities and numeric references are decoded (no DTD, no entity expansion),
// and the caller caps the document size before it gets here.
import { ResearchError } from "../errors.js";
import { decodeEntities } from "./html.js";

export interface FeedEntry {
  title: string;
  /** The alternate link, or the first link, or an http(s) guid. Not resolved against the feed URL. */
  link: string;
  guid: string;
  /** content:encoded, content, description or summary: raw (may hold HTML). */
  body: string;
  date: string;
  author: string;
  /** Google News: the publisher's name and site. */
  source: { name: string; url: string } | null;
}

const MAX_ENTRIES = 500;

/** The inner text of an element, CDATA unwrapped, entities decoded. */
function inner(raw: string): string {
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(raw);
  if (cdata) return cdata[1]!.trim();
  return decodeEntities(raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
}

const escapeName = (name: string) => name.replace(/[.:]/g, (c) => `\\${c}`);

/** All occurrences of `<name ...>...</name>` or `<name .../>` directly in `xml`: attributes and inner text. */
function elements(xml: string, name: string): { attrs: string; text: string }[] {
  const n = escapeName(name);
  const re = new RegExp(`<${n}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</${n}\\s*>)`, "gi");
  const out: { attrs: string; text: string }[] = [];
  for (const m of xml.matchAll(re)) out.push({ attrs: m[1] ?? "", text: m[2] ?? "" });
  return out;
}

function attr(attrs: string, name: string): string {
  const m = new RegExp(`\\b${escapeName(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return m ? decodeEntities(m[1] ?? m[2] ?? "") : "";
}

const first = (xml: string, ...names: string[]): string => {
  for (const name of names) {
    const [el] = elements(xml, name);
    if (el && inner(el.text)) return inner(el.text);
  }
  return "";
};

function linkOf(entry: string, guid: string): string {
  const links = elements(entry, "link").map((l) => ({
    href: attr(l.attrs, "href") || inner(l.text),
    rel: attr(l.attrs, "rel") || "alternate",
  }));
  const chosen = links.find((l) => l.href && l.rel === "alternate") ?? links.find((l) => l.href);
  if (chosen) return chosen.href;
  return /^https?:\/\//i.test(guid) ? guid : "";
}

function authorOf(entry: string): string {
  const [author] = elements(entry, "author");
  if (author) {
    const name = first(author.text, "name");
    return name || inner(author.text);
  }
  return first(entry, "dc:creator");
}

/** The kind of document, or null when it is not a feed. */
export function feedKind(xml: string): "rss" | "rdf" | "atom" | null {
  if (/<rss[\s>]/i.test(xml)) return "rss";
  if (/<rdf:RDF[\s>]/i.test(xml)) return "rdf";
  if (/<feed[\s>]/i.test(xml)) return "atom";
  return null;
}

/** Entries of a feed document. Throws when it is not RSS, RDF or Atom; an empty feed gives []. */
export function parseFeedXml(xml: string): FeedEntry[] {
  const kind = feedKind(xml);
  if (!kind) throw new ResearchError("unsupported", "not an RSS or Atom document");
  const body = xml.replace(/<!--[\s\S]*?-->/g, "");
  const blocks = elements(body, kind === "atom" ? "entry" : "item").slice(0, MAX_ENTRIES);
  return blocks.map(({ text: entry }) => {
    const guid = first(entry, "guid", "id");
    const [source] = elements(entry, "source");
    return {
      title: first(entry, "title"),
      link: linkOf(entry, guid),
      guid,
      body: first(entry, "content:encoded", "content", "description", "summary"),
      date: first(entry, "pubDate", "published", "dc:date", "updated"),
      author: authorOf(entry),
      source: source ? { name: inner(source.text), url: attr(source.attrs, "url") } : null,
    };
  });
}
