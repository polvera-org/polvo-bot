// @polvo/api: the HTTP API. `createApp(deps)` builds the app; `src/compose.ts` (step `assemble`)
// builds the deps and `src/main.ts` boots and listens.
export { createApp } from "./app.js";
export type { App, CreateAppOptions, RouteContext, RouteInfo, ZApp } from "./app.js";
export type { ApiDeps, Assist } from "./deps.js";
export { ConfigError, isLoopbackHost, loadConfig } from "./config.js";
export type { ApiConfig, Isolation } from "./config.js";
export { createAuth } from "./auth.js";
export type { Auth } from "./auth.js";
export { createApiLogger, onShutdownSignals } from "./logger.js";
export { createMarket, MARKET_PLUGIN } from "./market/service.js";
export type { Market } from "./market/service.js";
export { API_ROUTER_OPTIONS } from "./http/guard.js";
export { ApiError, errorBody } from "./http/errors.js";
export { SSE_HEARTBEAT_MS } from "./http/sse.js";
export { main as cliMain, resetPassword } from "./ops/cli.js";
