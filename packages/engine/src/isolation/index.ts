// The boot self-test of the walls and the predicate later steps read (design 9.3). See self-test.ts.
export {
  ISOLATION_CHECK_IDS,
  REFUSED_PORT_CANDIDATES,
  allowedBy,
  allowedPorts,
  createIsolationSelfTest,
  isolationProven,
} from "./self-test.js";
export type {
  AllowedPorts,
  IsolationCheckId,
  IsolationLine,
  IsolationReport,
  IsolationSelfTest,
  IsolationSelfTestOptions,
  IsolationStatus,
} from "./self-test.js";
export {
  canonicalAddress,
  defaultIsolationProbes,
  parseConnectLine,
  parseDefaultGateway,
  parseProcNetListeners,
  parseResolvConf,
  parseStatus,
  procNetAddress,
} from "./probes.js";
export type {
  ConnectOutcome,
  IsolationProbes,
  ProbeListener,
  ProbeOptions,
  UserNamespaceOutcome,
} from "./probes.js";
