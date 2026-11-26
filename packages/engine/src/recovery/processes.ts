// Stopping a harness process that outlived a crash of the host, after checking it is that
// process, is the local launcher's `reap` (@polvo/kernel/harness, local/reap.ts). Re-exported for
// recovery/index.ts until it calls `Launcher.reap`.
export {
  inspectProcess,
  parseElapsed,
  stopOrphanProcess,
  type OrphanProcessResult,
  type ProcessInfo,
} from "@polvo/kernel/harness";
