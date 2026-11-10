/**
 * How pages joins the app: a kernel host contribution (registered under `core` in every space,
 * architecture 3.6) that registers the page tools, plus the owner's publish path.
 *
 * The owner's Publish button goes through the same pipeline as an agent's call (architecture
 * 13.1 step 3): `requestOwnerPublish` invokes `page_publish` through the `Tools` key with an
 * owner origin, which stores the approval with the binding and returns its id. Once the owner
 * approves, the contribution's `approval.resolved` listener invokes the tool again with the
 * approval id, so one tap on the card publishes. It leaves alone an approval a run asked for
 * (an agent's `page_publish`): that run's own call completes it. The route can also finish it explicitly
 * (`completeOwnerPublish`); the approval is consumed once, so the second caller is refused
 * harmlessly. After a restart the listener has missed the event: the route path covers that.
 */
import { Approvals, Tools, type Grants, type HostContribution, type SpaceRef, type ToolOutcome, type ToolInvoker } from "@polvo/kernel";

import { PagesError } from "./errors.js";
import type { PagesService, PublishBinding } from "./service.js";
import { pageTools } from "./tools.js";

export const PAGE_TOOL_NAMES = ["page_deploy", "page_publish", "page_list"] as const;

const OWNER_GRANTS: Grants = { tools: ["page_publish"], credentials: [] };

export function pagesHost(service: PagesService): HostContribution {
  return {
    load(host) {
      service.attachEvents(host.events);
    },
    enable(ctx) {
      for (const tool of pageTools(service)) ctx.register.tool(tool);
      ctx.events.on("approval.resolved", async (e) => {
        if (e.status !== "approved") return;
        const approvals = ctx.services.maybe(Approvals);
        const tools = ctx.services.maybe(Tools);
        if (!approvals || !tools) return;
        const approval = await approvals.get(ctx.space, e.approvalId);
        if (approval.tool !== "page_publish" || approval.origin.kind !== "owner" || approval.consumedAt) return;
        // An agent's own `page_publish` (asked from a run): the run's waiting call finishes it.
        // Finishing it here would race that call for the single-use approval.
        if (approval.runId) return;
        const outcome = await completeOwnerPublish(tools, ctx.space, approval.binding as PublishBinding, approval.origin.userId, approval.id);
        if (outcome.status !== "ok") ctx.log.warn({ approvalId: approval.id, status: outcome.status }, "pages: owner publish not completed");
      });
    },
  };
}

/** The owner asks to publish (or roll back to) a version. Returns `needs_approval` with the id. */
export function requestOwnerPublish(
  tools: ToolInvoker,
  space: SpaceRef,
  input: { name: string; version?: number },
  userId: string,
): Promise<ToolOutcome> {
  return tools.invoke(space, {
    tool: "page_publish",
    input: input.version === undefined ? { name: input.name } : { name: input.name, version: input.version },
    origin: { kind: "owner", userId },
    grants: OWNER_GRANTS,
  });
}

/** Runs an approved owner publish. Refused when the approval is pending, denied or already used. */
export function completeOwnerPublish(
  tools: ToolInvoker,
  space: SpaceRef,
  binding: Pick<PublishBinding, "name" | "version">,
  userId: string,
  approvalId: string,
): Promise<ToolOutcome> {
  if (!binding || typeof binding.name !== "string") return Promise.reject(new PagesError("invalid", "Not a page approval."));
  return tools.invoke(space, {
    tool: "page_publish",
    input: { name: binding.name, version: binding.version },
    origin: { kind: "owner", userId },
    grants: OWNER_GRANTS,
    approvalId,
  });
}
