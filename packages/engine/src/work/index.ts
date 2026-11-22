// The work watcher (agent's computer design 8.4): `session_work` as GitHub has it, and the
// 30-day sweep of `run_egress`.
export {
  createWorkWatcher,
  EGRESS_KEEP_DAYS,
  EGRESS_SWEEP_MS,
  isPolvoBranch,
  WORK_BATCH,
  WORK_INTERVAL_MS,
  WorkWatcherService,
} from "./watcher.js";
export type { WorkGithub, WorkPull, WorkReport, WorkWatcher, WorkWatcherDeps } from "./watcher.js";
