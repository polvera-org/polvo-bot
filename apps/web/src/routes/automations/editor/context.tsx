import type {
  AutomationNode,
  AutomationRunDto,
  EditorCatalog,
  GraphIssue,
  NodeRunDto,
} from "@polvo/shared";
import { createContext, useContext } from "react";

import type { Agent, Workspace } from "../../../api";
import type { RefNames } from "./fields";
import type { Graph, Slot } from "./model/graph";
import type { AgentName, RefOption } from "./model/words";

/** Everything a step card, a connection or a settings form needs from the editor. */
export interface EditorApi {
  catalog: EditorCatalog;
  agents: Agent[];
  agentNames: AgentName[];
  workspaces: Workspace[];
  graph: Graph;
  /** Problems as of the last check, by step and by connection. */
  issues: GraphIssue[];
  issuesOf: (nodeId: string) => GraphIssue[];
  edgeIssues: (edgeId: string) => GraphIssue[];
  /** Plain, unique names for references, both ways. */
  names: RefNames;
  /** What a step may insert: results of the steps that lead into it. */
  refOptions: (stepId: string) => { main: RefOption[]; more: RefOption[] };
  /** One line under a step's title. */
  summaryOf: (node: AutomationNode) => string;
  selected: string | null;
  select: (id: string | null) => void;
  /** Opens "Add a step" for a slot. */
  openAdd: (slot: Slot) => void;
  /** Changes a step; changes under the same `key` in a row undo together. */
  change: (id: string, patch: Partial<AutomationNode>, key?: string) => void;
  remove: (id: string) => void;
  move: (id: string, dir: "up" | "down") => void;
  moveTo: (id: string, slot: Slot) => void;
  connect: (source: string, port: string, target: string) => void;
  /** Puts "Wait for my OK" right before a step. */
  okBefore: (id: string) => void;
  /** The run on screen, if any: each step's state lights up its card. */
  run: AutomationRunDto | null;
  stepRun: (nodeId: string) => NodeRunDto | undefined;
  decide: (nodeId: string, decision: "approve" | "deny") => void;
  /** Adding more would pass the catalog's limit. */
  full: boolean;
}

export const EditorContext = createContext<EditorApi | null>(null);

export function useEditor(): EditorApi {
  const api = useContext(EditorContext);
  if (!api) throw new Error("useEditor outside the automation editor");
  return api;
}
