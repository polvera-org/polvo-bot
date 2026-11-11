import { PUSH_FINGERPRINT_LENGTH } from "@polvo/shared";

/**
 * The fingerprint the server shows for a push device (see `PUSH_FINGERPRINT_LENGTH` in
 * `@polvo/shared`): base64url of the endpoint's SHA-256, cut short. Lets this browser find its own
 * row without the server ever sending an endpoint back. The mock uses it too.
 */
export async function fingerprintOf(endpoint: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint)));
  let bin = "";
  for (const b of digest) bin += String.fromCharCode(b);
  return btoa(bin)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
    .slice(0, PUSH_FINGERPRINT_LENGTH);
}
