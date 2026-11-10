import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { buildSite } from "./build.js";
import { DEFAULT_OUT_DIR, DEFAULT_SITE_DIR, SiteError, errorLine, progressLine } from "./common.js";
import { packSite } from "./pack.js";
import { findBlockDoc, formatBlockIndex, loadBlockDocs, newSite } from "./scaffold.js";

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
}

const processIo: CliIo = {
  out: (line) => process.stdout.write(`${line}\n`),
  err: (line) => process.stderr.write(`${line}\n`),
};

export const USAGE = `polvo-site: build static pages from @polvo/ui blocks. Run it in your checkout.

  polvo-site new [dir] [--name my-page] [--title "My Page"] [--lang en|pt-BR]
        copies the starter site into dir (default ${DEFAULT_SITE_DIR}/)
  polvo-site build [dir] [--out ${DEFAULT_OUT_DIR}]
        renders the site in dir (default ${DEFAULT_SITE_DIR}/) to static files in --out
  polvo-site package [--out ${DEFAULT_OUT_DIR}] [--file path.tar.gz]
        packs the built output into one .tar.gz (for an upload; page_deploy does not need it)
  polvo-site blocks [Name]
        lists the blocks; with a name, its props and examples

Everything runs offline. Nothing is installed in your checkout.`;

/** Runs one command; returns the exit code: 0 ok, 1 failed (error[<code>] on stderr), 2 usage. */
export async function runCli(argv: string[], io: CliIo = processIo, cwd = process.cwd()): Promise<number> {
  const progress = (message: string) => io.out(progressLine(message));
  try {
    const { values, positionals } = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        name: { type: "string" },
        title: { type: "string" },
        lang: { type: "string" },
        out: { type: "string" },
        file: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    });
    const [command, arg] = positionals;
    if (values.help || !command) {
      io.out(USAGE);
      return command || values.help ? 0 : 2;
    }
    switch (command) {
      case "new": {
        const dir = await newSite({ cwd, ...(arg ? { dir: arg } : {}), ...values });
        io.out(`Created the site in ${dir}. Edit src/pages/Home.tsx and polvo.site.json, then run: polvo-site build${arg ? ` ${arg}` : ""}`);
        return 0;
      }
      case "build": {
        const r = await buildSite({ cwd, ...(arg ? { dir: arg } : {}), ...(values.out ? { out: values.out } : {}), progress });
        io.out(`Built ${r.pages.length} page(s) into ${r.outDir}. Next: call the page_deploy tool with a page name.`);
        return 0;
      }
      case "package": {
        const r = await packSite({ cwd, ...(values.out ? { out: values.out } : {}), ...(values.file ? { file: values.file } : {}) });
        io.out(JSON.stringify(r));
        return 0;
      }
      case "blocks": {
        const docs = await loadBlockDocs();
        io.out(arg ? findBlockDoc(docs, arg).doc : formatBlockIndex(docs));
        return 0;
      }
      default:
        io.err(`Unknown command "${command}".\n\n${USAGE}`);
        return 2;
    }
  } catch (err) {
    if (err instanceof SiteError) {
      io.err(errorLine(err));
      return err.code === "usage" ? 2 : 1;
    }
    const message = err instanceof Error ? err.message.split("\n")[0]! : "Unexpected error";
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS")) {
      io.err(`${errorLine(new SiteError("usage", message))}\n\n${USAGE}`);
      return 2;
    }
    io.err(errorLine(new SiteError("build_failed", message)));
    return 1;
  }
}

// Run as the bin, not when imported by tests (the bin path may be a symlink).
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await runCli(process.argv.slice(2));
}
