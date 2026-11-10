import type { AutomationRunDto, GraphIssue } from "@polvo/shared";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  ApiError,
  cancelAutomationRun,
  decideAutomationStep,
  getAutomationRun,
  runAutomation,
  validateAutomationGraph,
} from "../../../api";
import type { Graph } from "./model/graph";

/**
 * Checks the graph as the owner edits, a moment after they stop. The answer is the server's
 * (`POST /automations/validate`), so what the screen says is what saving would say.
 */
export function useValidation(graph: Graph, initial: GraphIssue[] | undefined) {
  const [result, setResult] = useState<{
    issues: GraphIssue[];
    for: Graph | null;
    failed: boolean;
  }>({
    issues: initial ?? [],
    for: null,
    failed: false,
  });
  const seq = useRef(0);

  useEffect(() => {
    const mine = ++seq.current;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      validateAutomationGraph({ nodes: graph.nodes, edges: graph.edges }, ctrl.signal)
        .then((found) => {
          if (seq.current === mine) setResult({ issues: found, for: graph, failed: false });
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") return;
          if (seq.current === mine) setResult((r) => ({ ...r, for: graph, failed: true }));
        });
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [graph]);

  return { issues: result.issues, checking: result.for !== graph, failed: result.failed };
}

const POLL_MS = 450;
const live = (r: AutomationRunDto | null) =>
  r !== null && (r.status === "running" || r.status === "queued");

/** "Run it now": starts a run and follows it step by step until it ends. */
export function useRunNow(automationId: string | null) {
  const [run, setRun] = useState<AutomationRunDto | null>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const alive = useRef(true);

  useEffect(
    () => () => {
      alive.current = false;
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const follow = useCallback((runId: string, wait: number) => {
    const tick = (ms: number) => {
      timer.current = setTimeout(() => {
        getAutomationRun(runId)
          .then((r) => {
            if (!alive.current) return;
            setRun(r);
            if (live(r)) tick(POLL_MS);
          })
          .catch(() => {
            if (alive.current) tick(POLL_MS * 2);
          });
      }, ms);
    };
    if (timer.current) clearTimeout(timer.current);
    tick(wait);
  }, []);

  const start = useCallback(
    async (idOverride?: string) => {
      const id = idOverride ?? automationId;
      if (!id) return null;
      setStarting(true);
      setError(null);
      try {
        const r = await runAutomation(id);
        if (!alive.current) return r;
        setRun(r);
        follow(r.id, 60);
        return r;
      } catch (err) {
        if (alive.current)
          setError(
            err instanceof ApiError ? err : new ApiError(0, "unknown", "Couldn't start the run."),
          );
        return null;
      } finally {
        if (alive.current) setStarting(false);
      }
    },
    [automationId, follow],
  );

  const decide = useCallback(
    async (nodeId: string, decision: "approve" | "deny") => {
      if (!run) return;
      try {
        setRun(await decideAutomationStep(run.id, nodeId, decision));
      } catch {
        /* the step moved on meanwhile; the next poll shows where it is */
      }
      follow(run.id, 60);
    },
    [run, follow],
  );

  const stop = useCallback(async () => {
    if (!run) return;
    try {
      setRun(await cancelAutomationRun(run.id));
    } catch {
      /* already over */
    }
  }, [run]);

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setRun(null);
    setError(null);
  }, []);

  return { run, running: live(run), starting, error, start, decide, stop, clear };
}
