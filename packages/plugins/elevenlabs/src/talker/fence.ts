// Text a model reads as data, not instructions: the plugin's copy of the engine's `dataBlock`
// (plugins never import the engine). The block's tags carry a fresh nonce, and every tag-like `<x`
// or `</x` inside the text is defused, so the text can neither close the block early, whatever
// nonce it guesses, nor forge a frame around it. Used for a hand-off's brief (written by the voice
// model, possibly from text it just read) and for a hand-off's result in the talker's note.
import { randomBytes } from "node:crypto";

/** `<` that opens or closes a tag, with any spacing: `<a`, `</a`, `< / a`. */
const TAG_LIKE = /<(\s*\/?\s*[A-Za-z])/g;

/** `text` with every tag-like `<` defused, so it can neither close a fence nor forge a frame. */
export const defuseTags = (text: string): string => text.replace(TAG_LIKE, "‹$1");

export function dataFence(p: { tag: string; intro: string; body: string }): string {
  const tag = `${p.tag}-${randomBytes(8).toString("hex")}`;
  const body = defuseTags(p.body);
  return [p.intro, `<${tag}>`, body, `</${tag}>`].join("\n");
}
