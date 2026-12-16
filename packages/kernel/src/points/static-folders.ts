// The static folders point (#621): a plugin names a folder of static files, and the host serves it
// at `/api/static/<id>/…`. Core owns the serving (GET and HEAD only, nothing outside the folder,
// symlinks included, no scripts on the app's origin); the plugin only says where the folder is.
// A publishing service plugs in by providing one in `load`:
//
//   host.services.provide(staticFolderKey("site"), { root: "/abs/path/to/build" });
//
// Absent, the address answers 404. Disposing the handle takes the folder down at once.
import { KernelError } from "../errors.js";
import { serviceKey, type ServiceKey } from "../kernel.js";

export interface StaticFolder {
  /** Absolute path of the folder. Read on each request, so the plugin may rebuild it in place. */
  readonly root: string;
}

/** A folder's id: one lower-case URL segment, as `site` or `my-site`. */
export const STATIC_FOLDER_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** The service key of the folder served at `/api/static/<id>/`. Throws on an id that is not a slug. */
export function staticFolderKey(id: string): ServiceKey<StaticFolder> {
  if (!STATIC_FOLDER_ID_RE.test(id))
    throw new KernelError(
      "invalid_registration",
      `"${id}" is not a static folder id (a-z, 0-9 and -).`,
    );
  return serviceKey<StaticFolder>(`static-folder:${id}`);
}
