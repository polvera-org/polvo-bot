// What a duplex harness asks the host when its agent wants to do something the owner may need to
// approve (ACP `session/request_permission`). The adapter answers the agent itself; this service
// is where the owner's answer, or a stored rule, comes from, and where an approval the host gave
// on its own (`Harness.approvals: "auto"`) is recorded on the run.
//
// It lives in `@polvo/kernel/harness`, beside `RunNetwork` and for the same reason: the engine
// provides it without a change to the plugin-facing service list. Plugins read it with
// `services.maybe`; absent, an adapter refuses what it would have asked.
import { serviceKey, type SpaceRef } from "../kernel.js";

export interface RunPermissionRequest {
  toolCallId: string | null;
  /** Stable per agent; what an "always allow" rule is keyed on. */
  toolName: string;
  /** ACP tool kind: read | edit | delete | move | search | execute | fetch | think | other. */
  kind: string;
  title: string;
  /** Canonical keys when known: command, file_path, url, query, description. Else the raw input. */
  input: Record<string, unknown>;
  diff?: { path: string; text: string };
}

export interface RunPermissionsService {
  /** Asks the owner (or a stored rule). Resolves when decided, expired, or the run ends. Never rejects. */
  ask(
    space: SpaceRef,
    runId: string,
    request: RunPermissionRequest,
  ): Promise<{ allow: boolean; message: string }>;
  /** Records on the run that the host allowed this itself (approvals: auto). */
  allowed(space: SpaceRef, runId: string, request: RunPermissionRequest): void;
}

export const RunPermissions = serviceKey<RunPermissionsService>("run-permissions");
