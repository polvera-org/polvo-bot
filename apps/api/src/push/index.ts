// Web Push: the sender (RFC 8291/8292 on node:crypto), what events say, and the notifier that
// listens to the kernel's events. `compose` builds one notifier; `/api/push` routes use it.
import type { EventBus, Logger } from "@polvo/kernel";
import type { Engine } from "@polvo/engine";

import { createNoticeSource } from "./notices.js";
import { createPushNotifier } from "./notifier.js";
import type { PushNotifier, Timers } from "./notifier.js";
import { dbPushStore } from "./store.js";
import { createWebPushSender } from "./webpush.js";
import type { PushSender, VapidKeys } from "./webpush.js";

export type { PushNotifier, PushStore, PushDevice } from "./notifier.js";
export type { PushSender, VapidKeys, SendResult } from "./webpush.js";
export { createPushNotifier } from "./notifier.js";
export { endpointFingerprint, generateVapidKeys, isPushServiceUrl } from "./webpush.js";

/** The production notifier. `sender` replaces the real one (tests: a fake that records). */
export function createHostNotifier(o: {
  vapid: VapidKeys | null;
  events: EventBus;
  engine: Pick<Engine, "approvals">;
  log: Logger;
  sender?: PushSender | undefined;
  timers?: Timers;
}): PushNotifier {
  const sender = o.vapid ? (o.sender ?? createWebPushSender({ vapid: o.vapid })) : null;
  if (!sender) o.log.info("web push is off: no POLVO_VAPID_* keys");
  return createPushNotifier({
    events: o.events,
    sender,
    store: dbPushStore,
    source: createNoticeSource({ engine: o.engine }),
    log: o.log,
    ...(o.timers ? { timers: o.timers } : {}),
  });
}
