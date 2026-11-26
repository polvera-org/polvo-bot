// The one seam between a sandbox step and what isolates it. Today: the network namespace launcher
// (netns.ts), started by the caller as the slot through the launcher (`SlotOps.exec`, which adds
// the privilege drop and the limits). Later: Sandcrab (a microVM/container runtime), as another
// `StepRuntime`, with nothing else in sandbox/ changing. The egress proxy and its unix socket
// stay: a runtime only decides how the step reaches that socket.

/** A step's network: nothing at all, or the egress proxy only, through its unix socket. */
export type StepNetwork =
  | { kind: "none" }
  /** `port`: where the step expects the proxy, 127.0.0.1:<port> (the proxy URL it was given). */
  | { kind: "proxy"; socket: string; port: number };

export interface StepRuntime {
  /**
   * The command line that runs `argv` in `workspace` (the slot's copy) with `network` and nothing
   * more. The caller starts it as the slot `uid`, under the slot's limits, and lets it make a user
   * namespace (`SlotExec.userNamespace`); the line itself holds no privilege drop and no limits.
   * Fails closed: when isolation cannot be set up, the command never runs.
   */
  command(o: { argv: string[]; uid: number; workspace: string; network: StepNetwork }): { bin: string; args: string[] };
}
