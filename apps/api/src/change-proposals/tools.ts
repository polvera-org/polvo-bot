import type { EngineExtension, HostTool } from "@polvo/engine";
import { z } from "zod";
import type { proposalDecisions } from "./service.js";

export function proposalTools(
  service: ReturnType<typeof proposalDecisions>,
  handlers: HostTool[],
): EngineExtension {
  const id = z.object({ id: z.uuid() });
  const tools: HostTool[] = [
    {
      name: "list_change_proposals",
      description: "List change proposals in this space.",
      input: z.object({}),
      async call(_, { scope }) {
        return { ok: true, output: await service.list(scope.space) };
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
