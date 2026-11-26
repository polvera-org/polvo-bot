// The repository's own lint rules, registered as plugin `polvo` in eslint.config.js (health design,
// sections 1.7 and 4.3). Syntax only: no type information, so they run on any file.
//
//   polvo/catch-policy      a caught error is logged, rethrown, or ignored with `// ignore: <why>`
//   polvo/log-shape         static log messages; `err` holds the thrown value itself
//   polvo/no-helper-copies  no local copy of an @polvo/base helper
//   polvo/no-process-env    no `process.env` outside the process entry points
//   polvo/no-spawn          nothing starts a process outside the local launcher
//   polvo/engine-areas      the engine's areas import one way, by group (ENGINE_AREAS)
//
// Tests: scripts/eslint-rules.test.mjs (`pnpm test:scripts`).

const IGNORE_COMMENT = /^\s*ignore:\s*\S/;
const FUNCTION_TYPES = new Set(["FunctionExpression", "ArrowFunctionExpression", "FunctionDeclaration"]);
const isFunction = (node) => node != null && FUNCTION_TYPES.has(node.type);

/** The property name of a non-computed member access, or of a computed one with a string key. */
function memberName(node) {
  if (node?.type !== "MemberExpression") return null;
  if (!node.computed && node.property.type === "Identifier") return node.property.name;
  if (node.computed && node.property.type === "Literal" && typeof node.property.value === "string")
    return node.property.value;
  return null;
}

/** Calls `visit` on every node under `node`, not entering nested functions. */
function walkOwn(node, visit, keys) {
  if (visit(node) === false) return;
  for (const key of keys[node.type] ?? []) {
    const child = node[key];
    for (const c of Array.isArray(child) ? child : [child]) {
      if (c && typeof c.type === "string" && !isFunction(c)) walkOwn(c, visit, keys);
    }
  }
}

/** The statement (or declaration) that holds `node`: where a comment "above it" is looked for. */
function enclosingStatement(node) {
  let at = node.parent;
  while (at && !/(Statement|Declaration|PropertyDefinition)$/.test(at.type)) at = at.parent;
  return at ?? node;
}

// ---------- polvo/catch-policy ----------

const catchPolicy = {
  meta: {
    type: "suggestion",
    docs: { description: "A caught error is logged as { err }, rethrown typed with { cause }, or ignored with a reason." },
    schema: [],
    messages: {
      swallowed:
        "Swallowed error: log it as { err }, rethrow it typed with { cause }, or say why with `// ignore: <why>`.",
    },
  },
  create(context) {
    const source = context.sourceCode;
    const keys = source.visitorKeys;

    const hasIgnoreComment = (handler) => {
      const first = handler.loc.start.line;
      const above = enclosingStatement(handler).loc.start.line - 1;
      return source.getAllComments().some((c) => {
        if (!IGNORE_COMMENT.test(c.value)) return false;
        const inside = c.range[0] >= handler.range[0] && c.range[1] <= handler.range[1];
        return inside || c.loc.start.line === first || c.loc.end.line === above;
      });
    };

    const throws = (body) => {
      let found = false;
      walkOwn(
        body,
        (n) => {
          if (n.type === "ThrowStatement") found = true;
          return !found;
        },
        keys,
      );
      return found;
    };

    /** Whether a name bound by `param` (the error, or names destructured from it) is read. */
    const paramUsed = (owner, param) => {
      if (!param) return false;
      const inParam = (def) => def.name.range[0] >= param.range[0] && def.name.range[1] <= param.range[1];
      return source
        .getDeclaredVariables(owner)
        .some((v) => v.defs.some(inParam) && v.references.some((r) => !r.init));
    };

    const check = (handler, owner, param, body) => {
      if (throws(body) || paramUsed(owner, param) || hasIgnoreComment(handler)) return;
      context.report({ node: handler, messageId: "swallowed" });
    };

    const checkFn = (fn) => {
      if (!isFunction(fn)) return; // a named handler (`.catch(onError)`) is not checked
      check(fn, fn, fn.params[0], fn.body);
    };

    return {
      CatchClause(node) {
        check(node, node, node.param, node.body);
      },
      CallExpression(node) {
        const name = memberName(node.callee);
        if (name === "catch") checkFn(node.arguments[0]);
        else if (name === "then") checkFn(node.arguments[1]);
      },
    };
  },
};

// ---------- polvo/log-shape ----------

const LEVELS = new Set(["trace", "debug", "info", "warn", "error", "fatal"]);
const LOGGER_NAMES = new Set(["log", "logger"]);
const STRINGIFIERS = new Set(["errorMessage", "errorText", "errText", "String"]);
const CAUGHT_NAMES = new Set(["err", "e", "error", "cause"]);

function isLoggerCall(node) {
  const level = memberName(node.callee);
  if (!level || !LEVELS.has(level)) return false;
  const target = node.callee.object;
  if (target.type === "Identifier") return LOGGER_NAMES.has(target.name);
  return LOGGER_NAMES.has(memberName(target) ?? "");
}

const isStringy = (n) =>
  (n.type === "Literal" && typeof n.value === "string") ||
  n.type === "TemplateLiteral" ||
  (n.type === "BinaryExpression" && n.operator === "+" && (isStringy(n.left) || isStringy(n.right)));

const isInstanceofError = (n) =>
  n.type === "BinaryExpression" &&
  n.operator === "instanceof" &&
  n.right.type === "Identifier" &&
  n.right.name === "Error";

/** A value that turns the caught error into a string (or drops it): not the error itself. */
function flattensError(value) {
  if (value.type === "CallExpression") {
    const callee = value.callee;
    if (callee.type === "Identifier") return STRINGIFIERS.has(callee.name);
    return memberName(callee) === "redactError";
  }
  if (value.type === "MemberExpression") return memberName(value) === "message";
  if (value.type === "ConditionalExpression") return isInstanceofError(value.test);
  return false;
}

function propertyKey(p) {
  if (p.type !== "Property" || p.computed) return null;
  if (p.key.type === "Identifier") return p.key.name;
  if (p.key.type === "Literal" && typeof p.key.value === "string") return p.key.value;
  return null;
}

const logShape = {
  meta: {
    type: "suggestion",
    docs: { description: "Log messages are static, and `err` holds the thrown value itself." },
    schema: [],
    messages: {
      dynamicMessage: "Log messages are static: put the values in fields, not in the message.",
      flattened: "Log the error itself as `err` (the logger keeps its stack, code and cause), not a string of it.",
      useErr: "Name the caught error `err` in a log call, not `{{ key }}`.",
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isLoggerCall(node)) return;
        for (const arg of node.arguments) {
          const dynamic =
            (arg.type === "TemplateLiteral" && arg.expressions.length > 0) ||
            (arg.type === "BinaryExpression" && arg.operator === "+" && isStringy(arg));
          if (dynamic) context.report({ node: arg, messageId: "dynamicMessage" });
        }
        const fields = node.arguments[0];
        if (fields?.type !== "ObjectExpression") return;
        for (const p of fields.properties) {
          const key = propertyKey(p);
          if (key !== "err" && key !== "error" && key !== "reason") continue;
          if (flattensError(p.value)) context.report({ node: p, messageId: "flattened" });
          else if (key !== "err" && p.value.type === "Identifier" && CAUGHT_NAMES.has(p.value.name))
            context.report({ node: p, messageId: "useErr", data: { key } });
        }
      },
    };
  },
};

// ---------- polvo/no-helper-copies ----------

const HELPERS = {
  errorMessage: "errorMessage from @polvo/base",
  errorText: "errorMessage from @polvo/base",
  errText: "errorMessage from @polvo/base",
  sleep: "sleep from @polvo/base",
  isRecord: "isRecord from @polvo/base",
  isObject: "isRecord from @polvo/base (it lets no array through: check the call sites)",
  sha256Hex: "sha256Hex from @polvo/base/node",
};

/** Source text of a simple reference (`err`, `this.err`), for comparing two of them. */
const refText = (source, n) =>
  n.type === "Identifier" || n.type === "MemberExpression" || n.type === "ThisExpression" ? source.getText(n) : null;

/** `new Promise((r) => setTimeout(r, ms))`, with an expression or a one-statement body. */
function isSleepPromise(node) {
  if (node.callee.type !== "Identifier" || node.callee.name !== "Promise") return false;
  const fn = node.arguments[0];
  if (!isFunction(fn) || fn.params[0]?.type !== "Identifier") return false;
  let call = fn.body;
  if (call.type === "BlockStatement") {
    if (call.body.length !== 1 || call.body[0].type !== "ExpressionStatement") return false;
    call = call.body[0].expression;
  }
  return (
    call.type === "CallExpression" &&
    call.callee.type === "Identifier" &&
    call.callee.name === "setTimeout" &&
    call.arguments[0]?.type === "Identifier" &&
    call.arguments[0].name === fn.params[0].name
  );
}

/** `createHash("sha256")...digest("hex")` as one chain. */
function isSha256HexChain(node) {
  if (memberName(node.callee) !== "digest") return false;
  const enc = node.arguments[0];
  if (enc?.type !== "Literal" || enc.value !== "hex") return false;
  let at = node.callee.object;
  while (at) {
    if (at.type === "CallExpression") {
      const callee = at.callee;
      const name = callee.type === "Identifier" ? callee.name : memberName(callee);
      if (name === "createHash") {
        const algo = at.arguments[0];
        return algo?.type === "Literal" && algo.value === "sha256";
      }
      at = callee.type === "MemberExpression" ? callee.object : null;
    } else if (at.type === "MemberExpression") {
      at = at.object;
    } else {
      return false;
    }
  }
  return false;
}

const noHelperCopies = {
  meta: {
    type: "suggestion",
    docs: { description: "Use the @polvo/base helpers instead of a local copy." },
    schema: [],
    messages: {
      copy: "`{{ name }}` copies a shared helper: import {{ use }} instead.",
      messageOf: "Use errorMessage from @polvo/base instead of `x instanceof Error ? x.message : ...`.",
      sleep: "Use sleep from @polvo/base instead of `new Promise((r) => setTimeout(r, ms))`.",
      sha256: 'Use sha256Hex from @polvo/base/node instead of createHash("sha256")...digest("hex").',
    },
  },
  create(context) {
    const source = context.sourceCode;
    const named = (id) => {
      if (id?.type === "Identifier" && Object.hasOwn(HELPERS, id.name))
        context.report({ node: id, messageId: "copy", data: { name: id.name, use: HELPERS[id.name] } });
    };
    return {
      FunctionDeclaration(node) {
        named(node.id);
      },
      VariableDeclarator(node) {
        if (node.parent.kind === "const") named(node.id);
      },
      ConditionalExpression(node) {
        const t = node.test;
        if (!isInstanceofError(t) || memberName(node.consequent) !== "message") return;
        const subject = refText(source, t.left);
        if (subject !== null && subject === refText(source, node.consequent.object))
          context.report({ node, messageId: "messageOf" });
      },
      NewExpression(node) {
        if (isSleepPromise(node)) context.report({ node, messageId: "sleep" });
      },
      CallExpression(node) {
        if (isSha256HexChain(node)) context.report({ node, messageId: "sha256" });
      },
    };
  },
};

// ---------- polvo/no-process-env ----------

const noProcessEnv = {
  meta: {
    type: "suggestion",
    docs: { description: "Configuration comes from the API's loadConfig, not from process.env." },
    schema: [],
    messages: {
      env: "No process.env here: take the value from the config slice the caller passes (loadConfig parses the environment once).",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (memberName(node) !== "env") return;
        const obj = node.object;
        const isProcess =
          (obj.type === "Identifier" && obj.name === "process") ||
          (memberName(obj) === "process" && obj.object.type === "Identifier" && obj.object.name === "globalThis");
        if (isProcess) context.report({ node, messageId: "env" });
      },
    };
  },
};


// ---------- polvo/no-spawn ----------

/** The module name of a string literal, or null. */
const literalOf = (node) => (node?.type === "Literal" && typeof node.value === "string" ? node.value : null);

/** `-x`: a negated first argument, a process group to `process.kill`. */
const isNegated = (node) => node?.type === "UnaryExpression" && node.operator === "-";

const noSpawn = {
  meta: {
    type: "problem",
    docs: { description: "Nothing starts a process outside the local launcher: go through a Launcher (@polvo/kernel/harness)." },
    schema: [
      {
        type: "object",
        properties: {
          modules: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      module: "`{{ name }}` starts processes: go through a Launcher (currentLauncher() or execCapture from @polvo/kernel/harness).",
      groupKill: "process.kill on a process group: stop it through its LaunchHandle (cancel) or Launcher.sweep.",
    },
  },
  create(context) {
    const opts = context.options[0] ?? {};
    const modules = new Set(opts.modules ?? []);
    const checkSource = (source, node) => {
      const name = literalOf(source);
      if (name !== null && modules.has(name)) context.report({ node, messageId: "module", data: { name } });
    };
    return {
      ImportDeclaration(node) {
        checkSource(node.source, node);
      },
      ExportNamedDeclaration(node) {
        if (node.source) checkSource(node.source, node);
      },
      ExportAllDeclaration(node) {
        checkSource(node.source, node);
      },
      ImportExpression(node) {
        checkSource(node.source, node);
      },
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === "Identifier" && callee.name === "require") checkSource(node.arguments[0], node);
        if (
          memberName(callee) === "kill" &&
          callee.object.type === "Identifier" &&
          callee.object.name === "process" &&
          isNegated(node.arguments[0])
        )
          context.report({ node, messageId: "groupKill" });
      },
    };
  },
};

// ---------- polvo/engine-areas ----------

/** The specifier of an import-like node with a literal source, or null. */
function importSource(node) {
  if (node.type === "TSImportType") return literalOf(node.argument?.literal ?? node.argument);
  return literalOf(node.source);
}

/** `a/b/../c.js` to `a/c.ts`: a relative import as the file under the root it names. */
function resolveUnder(dir, spec) {
  const out = dir ? dir.split("/") : [];
  for (const part of spec.split("/")) {
    if (part === "..") {
      if (out.length === 0) return null; // leaves the root
      out.pop();
    } else if (part !== "." && part !== "") out.push(part);
  }
  return out.join("/").replace(/\.js$/, ".ts");
}

/** The area of a path under the root: its first folder, or the file itself when it sits in the root. */
const areaOf = (rel) => rel.split("/")[0];

const engineAreas = {
  meta: {
    type: "problem",
    docs: { description: "The engine's areas import one way, by group: ENGINE_AREAS in eslint.config.js." },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          /** The package's own name: an import of it (or a subpath) from under `root` is refused. */
          package: { type: "string" },
          groups: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
          may: { type: "object", additionalProperties: { type: "array", items: { type: "string" } } },
          alone: { type: "array", items: { type: "string" } },
          except: {
            type: "array",
            items: {
              type: "object",
              properties: { from: { type: "string" }, to: { type: "string" }, why: { type: "string" }, until: { type: "string" } },
              required: ["from", "to", "why"],
              additionalProperties: false,
            },
          },
        },
        required: ["root", "groups"],
        additionalProperties: false,
      },
    ],
    messages: {
      unclassified: "Area `{{ area }}` is in no group of ENGINE_AREAS (eslint.config.js): put it in one.",
      edge: "{{ fromGroup }} area `{{ from }}` may not import {{ toGroup }} area `{{ to }}`: `{{ file }}` imports `{{ target }}` (ENGINE_AREAS in eslint.config.js).",
      self: "`{{ file }}` imports its own package as `{{ spec }}`: import the area by its relative path.",
    },
  },
  create(context) {
    const o = context.options[0];
    const filename = context.filename.replaceAll("\\", "/");
    const marker = `/${o.root}/`;
    const at = `/${filename}`.lastIndexOf(marker);
    if (at < 0) return {};
    const file = `/${filename}`.slice(at + marker.length);
    const groupOf = new Map();
    for (const [group, areas] of Object.entries(o.groups)) for (const a of areas) groupOf.set(a, group);
    const may = o.may ?? {};
    const alone = new Set(o.alone ?? []);
    const except = new Set((o.except ?? []).map((e) => `${e.from} ${e.to}`));
    const from = areaOf(file);
    const fromGroup = groupOf.get(from);
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";

    const check = (node) => {
      const spec = importSource(node);
      if (spec === null) return;
      // Through the package's name the import would skip every check below.
      if (o.package && (spec === o.package || spec.startsWith(`${o.package}/`)))
        return context.report({ node, messageId: "self", data: { file, spec } });
      if (!spec.startsWith(".")) return;
      const target = resolveUnder(dir, spec);
      if (target === null || target === "") return;
      const to = areaOf(target);
      if (to === from) return;
      const toGroup = groupOf.get(to);
      if (toGroup === undefined) return context.report({ node, messageId: "unclassified", data: { area: to } });
      if (toGroup === fromGroup && !alone.has(fromGroup)) return;
      if ((may[fromGroup] ?? []).includes(toGroup)) return;
      if (except.has(`${file} ${target}`)) return;
      context.report({ node, messageId: "edge", data: { fromGroup, from, toGroup, to, file, target } });
    };
    return {
      Program(node) {
        if (fromGroup === undefined) context.report({ node, messageId: "unclassified", data: { area: from } });
      },
      ...(fromGroup === undefined
        ? {}
        : {
            ImportDeclaration: check,
            ExportNamedDeclaration: (node) => node.source && check(node),
            ExportAllDeclaration: check,
            ImportExpression: check,
            TSImportType: check,
          }),
    };
  },
};

export default {
  meta: { name: "eslint-plugin-polvo" },
  rules: {
    "catch-policy": catchPolicy,
    "log-shape": logShape,
    "no-helper-copies": noHelperCopies,
    "no-process-env": noProcessEnv,
    "no-spawn": noSpawn,
    "engine-areas": engineAreas,
  },
};
