// The notifier's store over `@polvo/db`'s push repositories (landlord).
import {
  getPushPrefs,
  listPushSubscriptions,
  markPushSent,
  removeGonePushSubscriptions,
} from "@polvo/db";

import type { PushStore } from "./notifier.js";

export const dbPushStore: PushStore = {
  async devices(userId) {
    const rows = await listPushSubscriptions(userId);
    return rows.map((r) => ({ id: r.id, endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }));
  },
  prefs: (userId) => getPushPrefs(userId),
  sent: (ids) => markPushSent(ids),
  async gone(ids) {
    await removeGonePushSubscriptions(ids);
  },
};
