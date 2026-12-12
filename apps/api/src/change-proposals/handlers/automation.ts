// The `automation` kind of the change-proposal path: an agent proposes a new automation or an
// edit of one, the owner approves it as a diff, and only then is it saved (through the same
// `automations.create` / `update` as the editor, by the approving owner).
import { AutomationError, checkInput, hashProjection, refuseIfOn, refuseUnreadable } from "@polvo/automations";
import type { Automations, AutomationView } from "@polvo/automations";
import { contentHash } from "@polvo/kernel";
import {
  CHANGE_PROPOSAL_REASON_MAX,
  CHANGE_PROPOSAL_TITLE_MAX,
  automationGraphSchema,
  automationNodeInputSchema,
  changeProposalPayloads,
} from "@polvo/shared";
import { REDACTED } from "@polvo/engine";
import type { HostTool } from "@polvo/engine";
import type { SpaceRef } from "@polvo/kernel";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";

import type { ApiDeps } from "../../deps.js";
import { graphFromDto, graphToDto } from "../../dto/automation.js";
import { ApiError, conflict } from "../../http/errors.js";
import type { ChangeProposalService } from "../index.js";
import type { ChangeProposalHandler, Target } from "../types.js";
import { SCHEDULED_AS_OWNER, automationSummary, runsOnSchedule, type AutomationSnapshot } from "./automation-words.js";

export interface AutomationHandlerDeps {
  automations: Automations;
  redactor: ApiDeps["redactor"];
  /** The service's `propose`, read when a tool is called (the service is built from the handlers). */
  propose: ChangeProposalService["propose"];
}

const snapshotSchema = z.object({
  name: z.string(),
  description: z.string(),
  enabled: z.boolean(),
  dailyCapMicrousd: z.number().nullable(),
  graph: automationGraphSchema,
  sourcePlugin: z.string().nullable().optional(),
});

const hashOf = (s: AutomationSnapshot): string =>
  contentHash({
    projection: hashProjection(s),
    enabled: s.enabled,
    dailyCapMicrousd: s.dailyCapMicrousd,
  });

/** A step an agent writes may leave its canvas position out: the editor lays steps out itself. */
const proposedGraph = z.object({
  nodes: z
    .array(
      automationNodeInputSchema.extend({
        position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
      }),
    )
    .max(100),
  edges: automationGraphSchema.shape.edges,
});

const proposeInput = z.object({
  automationId: z.uuid().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  enabled: z.boolean().optional(),
  dailyCapMicrousd: z.number().nullable().optional(),
  graph: proposedGraph.optional(),
  reason: z.string().trim().min(1).max(CHANGE_PROPOSAL_REASON_MAX),
  title: z.string().trim().min(1).max(CHANGE_PROPOSAL_TITLE_MAX).optional(),
  supersedesId: z.uuid().optional(),
});

const readInput = z.object({ id: z.uuid().optional(), includeCatalog: z.boolean().optional() });

/** The whole proposed state: what the agent named, the rest as it is saved now (or the defaults). */
function resolved(i: z.infer<typeof proposeInput>, was: AutomationSnapshot | null, name: string) {
  return {
    action: was ? ("update" as const) : ("create" as const),
    name,
    description: i.description ?? was?.description ?? "",
    enabled: i.enabled ?? was?.enabled ?? false,
    dailyCapMicrousd:
      i.dailyCapMicrousd !== undefined ? i.dailyCapMicrousd : (was?.dailyCapMicrousd ?? null),
    graph: i.graph ?? was?.graph ?? { nodes: [], edges: [] },
  };
}

export function automationHandler(
  deps: AutomationHandlerDeps,
): ChangeProposalHandler<"automation"> {
  const { automations } = deps;

  function snapshotOf(space: SpaceRef, view: AutomationView): AutomationSnapshot {
    const kinds = new Map(automations.catalog(space).nodeTypes.map((t) => [t.type, t.kind]));
    const a = view.automation;
    return {
      name: a.name,
      description: a.description,
      enabled: a.enabled,
      dailyCapMicrousd: a.dailyCapMicrousd,
      graph: graphToDto(a.graph, (type) => kinds.get(type) ?? "action"),
      sourcePlugin: a.sourcePlugin,
    };
  }

  async function readTarget(space: SpaceRef, targetId: string | null): Promise<Target | null> {
    if (targetId === null) return null;
    const view = await automations.get(space, targetId);
    if (!view) return null;
    const snapshot = snapshotOf(space, view);
    return { hash: hashOf(snapshot), snapshot: z.json().parse(snapshot) };
  }

  const handler: ChangeProposalHandler<"automation"> = {
    kind: "automation",
    tools: [],
    async validate(space, targetId, payload) {
      if ((payload.action === "create") !== (targetId === null))
        throw new AutomationError(
          "invalid_input",
          payload.action === "create"
            ? "A new automation has no target."
            : "Changing an automation needs its id.",
        );
      checkInput(payload);
      const looksSecret = (value: unknown) =>
        !isDeepStrictEqual(deps.redactor.redactJson(value), value);
      const leak = (where: string) =>
        new AutomationError(
          "invalid_input",
          `${where} holds what looks like a secret (a key, token or password). Leave it out: the owner adds secrets in Settings, never in a proposal.`,
        );
      if (looksSecret(payload.name)) throw leak("The name");
      if (looksSecret(payload.description)) throw leak("The description");
      // The marker `read_automations` shows in place of a secret: saving it would overwrite the real value.
      const hasMarker = (value: unknown): boolean =>
        typeof value === "string"
          ? value.includes(REDACTED)
          : value !== null && typeof value === "object"
            ? Object.values(value).some(hasMarker)
            : false;
      for (const node of payload.graph.nodes)
        if (hasMarker(node.config) || hasMarker(node.label))
          throw new AutomationError(
            "invalid_input",
            `Step "${node.label || node.id}" holds "${REDACTED}", the mark shown where a secret is hidden. Saving it would replace the real value. Leave that step's settings out of your proposal.`,
          );
      for (const node of payload.graph.nodes) {
        const where = `Step "${node.label || node.id}"`;
        if (looksSecret(node.label)) throw leak(`The name of step "${node.id}"`);
        if (looksSecret(node.config)) throw leak(where);
      }
      const graph = graphFromDto(payload.graph);
      const issues = await automations.validate(space, graph);
      refuseUnreadable(issues);
      if (payload.enabled) refuseIfOn(payload.name.trim(), issues);
      const current = await readTarget(space, targetId);
      if (current && current.hash === hashOf({ ...payload, name: payload.name.trim() }))
        throw conflict("This proposal changes nothing: the automation already matches it.", {
          reason: "no_change",
        });
    },
    readTarget,
    async describe(space, proposal, current) {
      const payload = changeProposalPayloads.automation.parse(proposal.payload);
      // An open proposal reads against what is saved now, which is what approving would replace.
      const was = snapshotSchema.safeParse(
        proposal.state === "open" && current ? current.snapshot : proposal.beforeSnapshot,
      );
      const { lines, diff } = automationSummary(was.success ? was.data : null, payload);
      const result = {
        summaryLines: lines,
        graphDiff: diff,
        issues: await automations.validate(space, graphFromDto(payload.graph)),
      };
      return result;
    },
    async asks(space, { targetId, payload }) {
      const was = targetId ? snapshotSchema.safeParse((await readTarget(space, targetId))?.snapshot) : null;
      const before = was?.success ? was.data : null;
      const stays = before?.enabled === payload.enabled;
      const says = !payload.enabled
        ? before
          ? stays
            ? "Approving saves this change (the automation stays switched off)."
            : "Approving saves this change and switches the automation off."
          : "Approving saves this automation (switched off)."
        : before && stays
          ? "Approving saves this change (the automation stays on)."
          : "Approving saves this automation and switches it on.";
      return runsOnSchedule(payload, before?.sourcePlugin ?? null) ? `${says} ${SCHEDULED_AS_OWNER}.` : says;
    },
    async apply(space, targetId, payload, by) {
      const input = {
        name: payload.name,
        description: payload.description,
        enabled: payload.enabled,
        dailyCapMicrousd: payload.dailyCapMicrousd,
        graph: graphFromDto(payload.graph),
        by,
      };
      const saved =
        targetId === null
          ? await automations.create(space, input)
          : await automations.update(space, targetId, input);
      return {
        targetId: saved.automation.id,
        appliedVersion: String(saved.automation.version),
      };
    },
  };

  const refused = (message: string) => ({ ok: false as const, status: "refused" as const, message });
  const tools: HostTool[] = [
    {
      name: "read_automations",
      description:
        "Read the space's automations. Without an id: the list (id, name, description, on or off, trigger, daily limit, version). With an id: that automation's steps and connections. includeCatalog adds the step types you can use.",
      input: readInput,
      async call(input, { scope }) {
        const { id, includeCatalog } = readInput.parse(input ?? {});
        const out: Record<string, unknown> = {};
        if (id === undefined) {
          out.automations = (await automations.list(scope.space)).map((v) => ({
            id: v.automation.id,
            name: v.automation.name,
            description: v.automation.description,
            enabled: v.automation.enabled,
            triggerSummary: v.triggerSummary,
            dailyCapMicrousd: v.automation.dailyCapMicrousd,
            version: v.automation.version,
          }));
        } else {
          const view = await automations.get(scope.space, id);
          if (!view) return refused("That automation does not exist in this space.");
          const a = view.automation;
          out.automation = {
            id: a.id,
            name: a.name,
            description: a.description,
            enabled: a.enabled,
            dailyCapMicrousd: a.dailyCapMicrousd,
            version: a.version,
            ...(({ graph }) => ({ nodes: graph.nodes, edges: graph.edges }))(
              snapshotOf(scope.space, view),
            ),
          };
        }
        if (includeCatalog) {
          const c = automations.catalog(scope.space);
          out.catalog = { nodeTypes: c.nodeTypes, branchOps: [...c.branchOps], limits: c.limits };
        }
        return { ok: true, output: deps.redactor.redactJson(out) };
      },
    },
    {
      name: "propose_automation_change",
      description:
        "Propose a new automation (no automationId) or a change to one (automationId). Give only what changes; the graph is the whole graph when given. Nothing is saved until the owner approves; a new one is switched off unless you set enabled.",
      input: proposeInput,
      async call(input, { scope }) {
        const i = proposeInput.parse(input);
        try {
          const current = await readTarget(scope.space, i.automationId ?? null);
          const was = current ? snapshotSchema.parse(current.snapshot) : null;
          if (i.automationId && !was) return refused("That automation does not exist in this space.");
          const name = i.name ?? was?.name;
          if (name === undefined) return refused("A new automation needs a name.");
          const payload = resolved(i, was, name);
          const kinds = new Map(automations.catalog(scope.space).nodeTypes.map((t) => [t.type, t.kind]));
          // The editor finds the trigger by kind; an agent's step names only its type.
          payload.graph = {
            ...payload.graph,
            nodes: payload.graph.nodes.map((n) => ({ ...n, kind: n.kind ?? kinds.get(n.type) ?? "action" })),
          };
          const proposal = await deps.propose(
            scope.space,
            {
              kind: "automation",
              targetId: i.automationId ?? null,
              title:
                i.title ??
                `${was ? "Change" : "New automation:"} ${name}`.slice(0, CHANGE_PROPOSAL_TITLE_MAX),
              reason: i.reason,
              payload,
              sourceThreadId: scope.threadId ?? undefined,
              supersedesId: i.supersedesId,
            },
            { proposerAgentId: scope.agentId, proposerRunId: scope.runId },
          );
          return {
            ok: true,
            output: { ...proposal, note: "Nothing changes until the owner approves." },
          };
        } catch (err) {
          if (err instanceof AutomationError || err instanceof ApiError) return refused(err.message);
          throw err;
        }
      },
    },
  ];
  handler.tools = tools;
  return handler;
}
