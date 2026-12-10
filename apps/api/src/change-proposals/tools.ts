import type { EngineExtension, HostTool } from "@polvo/engine";
import {
  CHANGE_PROPOSAL_LIST_LIMIT,
  CHANGE_PROPOSAL_LIST_MAX,
  CHANGE_PROPOSAL_STATES,
} from "@polvo/shared";
import { z } from "zod";
import type { proposalDecisions } from "./service.js";

export function proposalTools(
  service: ReturnType<typeof proposalDecisions>,
  handlers: HostTool[],
): EngineExtension {
  const id = z.object({ id: z.uuid() });
  // The output goes into the model's context: open work by default, and never the whole history.
  const list = z.object({
    states: z.array(z.enum(CHANGE_PROPOSAL_STATES)).min(1).default(["open", "changes_requested"]),
    limit: z.number().int().min(1).max(CHANGE_PROPOSAL_LIST_MAX).default(CHANGE_PROPOSAL_LIST_LIMIT),
  });
  const tools: HostTool[] = [
    {
      name: "list_change_proposals",
      description: `List change proposals in this space, newest first. By default the open ones and those with changes requested, at most ${CHANGE_PROPOSAL_LIST_LIMIT}.`,
      input: list,
      async call(input, { scope }) {
        return { ok: true, output: await service.list(scope.space, list.parse(input ?? {})) };
      },
    },
    {
      name: "withdraw_change_proposal",
      description: "Withdraw your change proposal.",
      input: id,
      async call(input, { scope }) {
        return {
          ok: true,
          output: await service.withdraw(scope.space, id.parse(input).id, scope.agentId),
        };
      },
    },
    ...handlers,
  ];
  return {
    name: "change-proposals",
    guide: (scope) =>
      scope.untrusted
        ? null
        : "List change proposals or withdraw your own. The space owner decides proposals.",
    hostTools: tools.map((tool) => ({
      ...tool,
      available: (scope) => !scope.untrusted && (tool.available?.(scope) ?? true),
      async call(input, ctx) {
        if (ctx.scope.untrusted)
          return {
            ok: false,
            status: "refused",
            message: "Change proposals are unavailable in untrusted runs.",
          };
        return tool.call(input, ctx);
      },
    })),
  };
}
