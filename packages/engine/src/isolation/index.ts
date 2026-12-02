// The boot self-test of the walls and the capabilities it proves for the gates (design 9.3). See
// self-test.ts.
export {
  API_PORTS,
  COMPUTER_CHECK_IDS,
  DATA_DIR_NAMES,
  ISOLATION_CHECK_IDS,
  ISOLATION_NONE_REASON,
  NOT_IN_CONTAINER_REASON,
  REFUSED_PORT_CANDIDATES,
  SELF_TEST_NOT_PASSED_REASON,
  allowedBy,
  allowedPorts,
  createIsolationSelfTest,
  isolationProof,
  publicReadable,
} from "./self-test.js";
export type {
  AllowedPorts,
  ComputerCheckId,
  ComputerSelfTestOptions,
  IsolationCheckId,
  IsolationLine,
  IsolationReport,
  IsolationSelfTest,
  IsolationSelfTestOptions,
  IsolationStatus,
} from "./self-test.js";
export {
  READABLE_LIMIT,
  canonicalAddress,
  databaseEndpoint,
  defaultIsolationProbes,
  parseConnectLine,
  parseReadLine,
  parseReadableFiles,
  parseDefaultGateway,
  parseProcNetListeners,
  parseResolvConf,
  parseSandboxNetwork,
  parseStatus,
  procNetAddress,
} from "./probes.js";
export type {
  ConnectOutcome,
  IsolationProbes,
  ProbeListener,
  ProbeOptions,
  ReadOutcome,
  ReadableFile,
  ReadableFiles,
  SandboxNetworkOutcome,
  UserNamespaceOutcome,
} from "./probes.js";
