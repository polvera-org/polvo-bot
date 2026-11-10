// @polvo/web-tools: `search_web` (Tavily) and `ask_web` (Perplexity Sonar Pro through OpenRouter),
// host tools every agent is granted. Also the small fetch helpers the research plugin shares.
export * from "./http.js";
export * from "./tools.js";
export { firstWebKeys, staticWebKeys, webToolsHost } from "./host.js";
