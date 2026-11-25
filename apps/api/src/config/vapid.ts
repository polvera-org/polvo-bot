// Web Push's VAPID keys: all three variables or none.
import { checkVapidKeys } from "../push/webpush.js";
import type { VapidKeys } from "../push/webpush.js";
import { createReader } from "./read.js";
import type { Env, Reader } from "./read.js";

const VAPID_NAMES = ["POLVO_VAPID_PUBLIC_KEY", "POLVO_VAPID_PRIVATE_KEY", "POLVO_VAPID_SUBJECT"] as const;

/** The VAPID keys of an environment, for `polvo push-test`: null and the problems, or the keys. */
export function vapidFromEnv(env: Env): { vapid: VapidKeys | null; problems: string[] } {
  const problems: string[] = [];
  const vapid = vapidFrom(createReader(env, problems, []), problems);
  return { vapid, problems };
}

/** All three VAPID variables, checked as a pair and a contact; none of them: push is off. */
export function vapidFrom(r: Reader, problems: string[]): VapidKeys | null {
  const [publicKey, privateKey, subject] = VAPID_NAMES.map((n) => r.str(n));
  if (!publicKey && !privateKey && !subject) return null;
  const missing = VAPID_NAMES.filter((n) => !r.str(n));
  if (missing.length) {
    problems.push(
      `${missing.join(" and ")} ${missing.length === 1 ? "is" : "are"} missing: Web Push needs all three VAPID variables, or none. \`polvo vapid-keys\` makes a pair.`,
    );
    return null;
  }
  const found = checkVapidKeys(publicKey!, privateKey!);
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject!))
    found.push(`POLVO_VAPID_SUBJECT must be a mailto: address or an https:// URL (got "${subject}").`);
  problems.push(...found);
  return found.length ? null : { publicKey: publicKey!, privateKey: privateKey!, subject: subject! };
}
