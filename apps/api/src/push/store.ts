// The notifier's store over `@polvo/db`'s push repositories (landlord).
import {
  getPushPrefs,
  listPushSubscriptions,
  markPushSent,
  removeGonePushSubscriptions,
  withLandlordDb,
} from "@polvo/db";

import type { PushStore } from "./notifier.js";

export const dbPushStore: PushStore = {
  async devices(userId) {
    const rows = await withLandlordDb((db) => listPushSubscriptions(db, userId));
    return rows.map((r) => ({ id: r.id, endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }));
  },
  prefs: (userId) => withLandlordDb((db) => getPushPrefs(db, userId)),
  sent: (ids) => withLandlordDb((db) => markPushSent(db, ids)),
  async gone(ids) {
    await withLandlordDb((db) => removeGonePushSubscriptions(db, ids));
  },
};
