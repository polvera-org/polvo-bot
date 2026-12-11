import { changeProposalSource } from "./queue.js";
import type { ChangeProposalKind } from "@polvo/db";
import type { ApiDeps } from "../deps.js";
import type { ChangeProposalHandler } from "./types.js";
import { proposalDecisions } from "./service.js";
import { proposalTools } from "./tools.js";

export function createChangeProposals(
  deps: Pick<ApiDeps, "engine" | "kernel" | "log" | "redactor">,
  handlers: ChangeProposalHandler<ChangeProposalKind>[] = [],
) {
  const service = proposalDecisions(deps, handlers);
  return {
    ...service,
    queueSource: changeProposalSource(service, handlers),
    extension: proposalTools(
      service,
      handlers.flatMap((h) => h.tools),
    ),
  };
}
export type ChangeProposalService = ReturnType<typeof createChangeProposals>;
