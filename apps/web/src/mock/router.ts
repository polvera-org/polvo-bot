import type { Method, MockRoute } from "./http";

export interface CompiledRoute {
  route: MockRoute;
  regex: RegExp;
  keys: string[];
}

export interface RouteMatch {
  route: MockRoute;
  params: Record<string, string>;
}

/** `/sessions/:id/diff` -> /^\/sessions\/([^/]+)\/diff$/ with keys ["id"]. */
export function compile(route: MockRoute): CompiledRoute {
  const keys: string[] = [];
  const source = route.path
    .split("/")
    .map((seg) => {
      if (seg.startsWith(":")) {
        keys.push(seg.slice(1));
        return "([^/]+)";
      }
      return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    })
    .join("/");
  return { route, regex: new RegExp(`^${source}/?$`), keys };
}

/**
 * Method + path pattern table. Static segments win over params when both match
 * (`/automations/node-types` before `/automations/:id`), so registration order does not matter.
 */
export class RouteTable {
  private readonly routes: CompiledRoute[];

  constructor(routes: readonly MockRoute[]) {
    this.routes = routes
      .map(compile)
      .sort((a, b) => a.keys.length - b.keys.length || b.route.path.length - a.route.path.length);
  }

  match(method: Method, path: string): RouteMatch | "method_not_allowed" | null {
    let pathMatched = false;
    for (const c of this.routes) {
      const m = c.regex.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (c.route.method !== method) continue;
      const params: Record<string, string> = {};
      c.keys.forEach((k, i) => (params[k] = decodeURIComponent(m[i + 1] ?? "")));
      return { route: c.route, params };
    }
    return pathMatched ? "method_not_allowed" : null;
  }

  /** "METHOD /path" for every route, sorted: the README lists the same surface. */
  list(): string[] {
    return this.routes.map((c) => `${c.route.method} ${c.route.path}`).sort();
  }
}
