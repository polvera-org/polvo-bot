// Vector maths, and the free local embedder used when no embedding service is configured.
import { createHash } from "node:crypto";

/** `rs_embeddings.vec` and `rs_clusters.centroid` are vector(768). */
export const EMBED_DIM = 768;

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    const x = a[i]!;
    const y = b[i]!;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** normalize(c * n + v): the running-mean direction after adding v to a cluster of n items. */
export function runningMean(
  centroid: ArrayLike<number>,
  n: number,
  vec: ArrayLike<number>,
): number[] {
  const out = new Array<number>(vec.length);
  let norm = 0;
  for (let i = 0; i < out.length; i++) {
    out[i] = centroid[i]! * n + vec[i]!;
    norm += out[i]! * out[i]!;
  }
  norm = Math.sqrt(norm) || 1;
  return out.map((v) => v / norm);
}

/** pgvector text form: `[0.1,0.2,...]`. */
export const toPgVector = (vec: ArrayLike<number>): string => `[${Array.from(vec).join(",")}]`;

/** pgvector text form back to numbers. */
export function fromPgVector(text: unknown): number[] {
  if (Array.isArray(text)) return text.map(Number);
  if (typeof text !== "string") return [];
  return text
    .replace(/^\[|\]$/g, "")
    .split(",")
    .filter(Boolean)
    .map(Number);
}

/** Task prefixes the nomic models expect. The local embedder strips them. */
export const PREFIX = Object.freeze({
  document: "search_document: ",
  query: "search_query: ",
  clustering: "clustering: ",
});

const PREFIX_RE = /^(search_document|search_query|clustering): /;

/**
 * A free, offline embedding: hashed bag of words and word pairs, signed, L2-normalised, 768
 * dimensions. Much weaker than a real model: near-identical texts score close to 1, unrelated
 * ones near 0, paraphrases low. It keeps dedup, clustering and stories working (with fewer
 * merges) when no embedding service is set, and makes tests deterministic.
 */
export function localEmbed(text: string): number[] {
  const plain = text.replace(PREFIX_RE, "").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const tokens = plain.match(/[\p{L}\p{N}]{3,}/gu) ?? [];
  const features = [...tokens, ...tokens.slice(1).map((t, i) => `${tokens[i]} ${t}`)];
  const vec = new Array<number>(EMBED_DIM).fill(0);
  for (const f of features) {
    const h = createHash("sha256").update(f).digest();
    const index = h.readUInt32BE(0) % EMBED_DIM;
    vec[index]! += (h[4]! & 1) === 0 ? 1 : -1;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  if (!norm) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((v) => v / norm);
}
