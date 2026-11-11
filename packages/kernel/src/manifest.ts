// The manifest contract as a Zod schema (design K1, H-09). `kernel.load` parses every manifest
// through it; the plugin conformance suite does the same.
import { z } from "zod";

import { KernelError } from "./errors.js";
import {
  EXTENSION_POINTS,
  HOST_PLUGIN_ID,
  KERNEL_API_VERSIONS,
  PLUGIN_ID_RE,
  type PluginManifest,
} from "./plugin.js";
import { settingsSchemaSchema } from "./points/ui.js";

/** `MAJOR.MINOR.PATCH`, with an optional pre-release and build part. */
export const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

/** A service key id or an event key: lowercase words joined by `-`, `.` or `_`. */
const KEY_RE = /^[a-z][a-z0-9._-]{0,63}$/;

export const pluginUsesSchema = z.strictObject({
  services: z.array(z.string().regex(KEY_RE)),
  secrets: z.array(z.string().min(1)).optional(),
  hosts: z.array(z.string().min(1)).optional(),
  emits: z.array(z.string().regex(KEY_RE)).optional(),
});

export const manifestSchema = z
  .strictObject({
    id: z
      .string()
      .regex(PLUGIN_ID_RE, "id must match ^[a-z][a-z0-9-]{1,30}$")
      .refine((id) => id !== HOST_PLUGIN_ID, `the id "${HOST_PLUGIN_ID}" is reserved for the host`),
    name: z.string().min(1, "name is required"),
    version: z.string().regex(SEMVER_RE, "version must be semver (MAJOR.MINOR.PATCH)"),
    summary: z.string().min(1, "summary is required"),
    description: z.string().min(1, "description is required"),
    provides: z.array(z.enum(EXTENSION_POINTS)),
    requires: z.array(z.string().regex(PLUGIN_ID_RE, "requires: not a plugin id")).optional(),
    defaultEnabled: z.boolean().optional(),
    settings: settingsSchemaSchema.optional(),
    apiVersion: z
      .number({ error: "apiVersion is required" })
      .int()
      .refine((v) => (KERNEL_API_VERSIONS as readonly number[]).includes(v), {
        message: `apiVersion must be one of ${KERNEL_API_VERSIONS.join(", ")} (this kernel's contract)`,
      }),
    uses: pluginUsesSchema.optional(),
    icon: z
      .string()
      .regex(/^[a-z][a-z0-9-]{0,47}$/, "icon is a Phosphor icon name, e.g. github-logo")
      .optional(),
  })
  .superRefine((m, ctx) => {
    if (m.settings) {
      const keys = m.settings.fields.map((f) => f.key);
      if (new Set(keys).size !== keys.length)
        ctx.addIssue({ code: "custom", path: ["settings"], message: "duplicate field key" });
      const actions = (m.settings.actions ?? []).map((a) => a.id);
      if (new Set(actions).size !== actions.length)
        ctx.addIssue({ code: "custom", path: ["settings"], message: "duplicate action id" });
    }
    if (m.requires?.includes(m.id))
      ctx.addIssue({ code: "custom", path: ["requires"], message: "a plugin cannot require itself" });
    if (m.uses?.secrets) {
      const secretKeys = new Set(
        (m.settings?.fields ?? []).filter((f) => f.kind === "secret").map((f) => f.key),
      );
      for (const s of m.uses.secrets)
        if (!secretKeys.has(s))
          ctx.addIssue({
            code: "custom",
            path: ["uses", "secrets"],
            message: `"${s}" is not a secret field of this plugin's settings`,
          });
    }
  });

/** Throws `KernelError("invalid_manifest")` naming every problem. */
export function validateManifest(manifest: PluginManifest): void {
  const id =
    manifest && typeof manifest === "object" && typeof manifest.id === "string"
      ? manifest.id
      : String((manifest as { id?: unknown } | undefined)?.id);
  const parsed = manifestSchema.safeParse(manifest);
  if (parsed.success) return;
  const why = parsed.error.issues
    .map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message))
    .join("; ");
  throw new KernelError("invalid_manifest", `plugin "${id}": ${why}`);
}
