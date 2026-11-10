import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseManifest, relativizeHtml, runCli, PROGRESS_PREFIX, type CliIo } from "../src/index.js";

function capture(): CliIo & { stdout: string[]; stderr: string[] } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return { stdout, stderr, out: (l) => stdout.push(l), err: (l) => stderr.push(l) };
}

const valid = {
  version: 1,
  name: "my-site",
  title: "My Site",
  description: "A site.",
  pages: [{ path: "/", title: "Home", description: "Welcome.", entry: "src/pages/Home.tsx" }],
};

async function listAll(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await listAll(dir, rel)));
    else out.push(rel);
  }
  return out;
}

describe("manifest", () => {
  it("accepts the starter shape and fills defaults", () => {
    expect(parseManifest(valid)).toMatchObject({ lang: "en", colorScheme: "system", pages: [{ path: "/" }] });
    expect(parseManifest({ ...valid, pages: [...valid.pages, { path: "/about", title: "About", entry: "src/pages/About.tsx" }] }).pages[1]).toEqual({
      path: "/about/",
      title: "About",
      description: "About",
      entry: "src/pages/About.tsx",
    });
  });

  it.each([
    [{ ...valid, name: "My Site" }, /"name"/],
    [{ ...valid, extra: 1 }, /unknown field "extra"/],
    [{ ...valid, version: 2 }, /"version"/],
    [{ ...valid, pages: [] }, /"pages"/],
    [{ ...valid, pages: [{ ...valid.pages[0], path: "/About/" }] }, /pages\[0\]\.path/],
    [{ ...valid, pages: [{ ...valid.pages[0], entry: "../evil.tsx" }] }, /pages\[0\]\.entry/],
    [{ ...valid, pages: [{ ...valid.pages[0], path: "/x/" }] }, /home page/],
    [{ ...valid, favicon: "../secret" }, /favicon/],
  ])("names the field it refuses (%#)", (m, msg) => {
    expect(() => parseManifest(m)).toThrow(msg);
  });
});

describe("relativizeHtml", () => {
  it("makes root paths relative to the file's depth and leaves the rest", () => {
    const html = `<link href="/assets/a.css"><a href="/about/">x</a><img src="/i.png" srcset="/i.png 1x, /i@2.png 2x"><a href="//cdn.example/x">y</a><a href="https://e.x/">z</a><a href="#top">t</a>`;
    expect(relativizeHtml(html, 0)).toBe(
      `<link href="./assets/a.css"><a href="./about/">x</a><img src="./i.png" srcset="./i.png 1x, ./i@2.png 2x"><a href="//cdn.example/x">y</a><a href="https://e.x/">z</a><a href="#top">t</a>`,
    );
    expect(relativizeHtml(`<a href="/">home</a><script src="/assets/c.js"></script>`, 2)).toBe(`<a href="../../">home</a><script src="../../assets/c.js"></script>`);
  });
});

describe("polvo-site CLI in a bare checkout", () => {
  let cwd: string;
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), "site-kit-test-"));
  });
  afterAll(() => rm(cwd, { recursive: true, force: true }));

  it("prints usage and refuses unknown commands and options with exit 2", async () => {
    const io = capture();
    expect(await runCli([], io, cwd)).toBe(2);
    expect(io.stdout.join("\n")).toContain("polvo-site new");
    expect(await runCli(["frobnicate"], io, cwd)).toBe(2);
    expect(await runCli(["build", "--nope"], io, cwd)).toBe(2);
    expect(io.stderr.at(-1)).toMatch(/^error\[usage\]/);
  });

  it("lists the blocks and shows one block's guide", async () => {
    const io = capture();
    expect(await runCli(["blocks"], io, cwd)).toBe(0);
    expect(io.stdout.join("\n")).toMatch(/Hero/);
    const one = capture();
    expect(await runCli(["blocks", "Hero"], one, cwd)).toBe(0);
    expect(one.stdout.join("\n")).toMatch(/heading/);
  });

  it("scaffolds, then refuses to overwrite", async () => {
    const io = capture();
    expect(await runCli(["new", "--name", "kit-test", "--title", "Kit test"], io, cwd)).toBe(0);
    const manifest = JSON.parse(await readFile(join(cwd, "site/polvo.site.json"), "utf8")) as { name: string; title: string };
    expect(manifest).toMatchObject({ name: "kit-test", title: "Kit test" });
    const again = capture();
    expect(await runCli(["new"], again, cwd)).toBe(2);
    expect(again.stderr.at(-1)).toMatch(/already has files/);
  });

  it("builds a two-page site with one hydrating page into relative, static files", async () => {
    await writeFile(
      join(cwd, "site/src/pages/About.tsx"),
      `import { useState } from "react";\nimport { Site, Section, Text } from "@polvo/ui";\n\nexport const hydrate = true;\n\n` +
        `export default function About() {\n  const [n, setN] = useState(0);\n  return (\n    <Site>\n      <main id="main">\n        <Section heading="About">\n          <Text>{"Clicked " + n}</Text>\n          <button type="button" onClick={() => setN(n + 1)}>More</button>\n          <a href="/">Home</a>\n        </Section>\n      </main>\n    </Site>\n  );\n}\n`,
    );
    const mp = join(cwd, "site/polvo.site.json");
    const m = JSON.parse(await readFile(mp, "utf8")) as { pages: unknown[] };
    m.pages.push({ path: "/about/", title: "About", description: "About us.", entry: "src/pages/About.tsx" });
    await writeFile(mp, JSON.stringify(m, null, 2));

    const io = capture();
    const code = await runCli(["build"], io, cwd);
    expect(code, io.stderr.join("\n")).toBe(0);
    expect(io.stdout.some((l) => l.startsWith(PROGRESS_PREFIX))).toBe(true);

    expect(await readFile(join(cwd, ".polvo/.gitignore"), "utf8")).toBe("*\n");
    const out = join(cwd, ".polvo/out/site");
    const files = await listAll(out);
    expect(files).toEqual(expect.arrayContaining(["index.html", "about/index.html", "404.html", "favicon.svg"]));
    expect(files.some((f) => f.endsWith(".woff"))).toBe(false);
    const home = await readFile(join(out, "index.html"), "utf8");
    const about = await readFile(join(out, "about/index.html"), "utf8");
    expect(home).toContain("<title>Home | Kit test</title>");
    expect(home).not.toContain("<script");
    expect(about).toContain(`<a href="../">Home</a>`);
    expect(about).toMatch(/<script type="module" src="\.\.\/assets\/[^"]+\.js"><\/script>/);
    for (const html of [home, about]) expect(html).not.toMatch(/\s(?:href|src)="\/(?!\/)/);
    // Nothing was installed in the checkout, and no .env was read or written.
    await expect(stat(join(cwd, "node_modules"))).rejects.toThrow();
    await expect(stat(join(cwd, "site/node_modules"))).rejects.toThrow();
  }, 120_000);

  it("packages the output deterministically", async () => {
    const a = capture();
    expect(await runCli(["package"], a, cwd)).toBe(0);
    const first = JSON.parse(a.stdout.at(-1)!) as { sha256: string; files: number; file: string };
    const b = capture();
    expect(await runCli(["package"], b, cwd)).toBe(0);
    expect((JSON.parse(b.stdout.at(-1)!) as { sha256: string }).sha256).toBe(first.sha256);
    expect(first.file).toMatch(/\.polvo\/out\/site\.tar\.gz$/);
  });

  it("explains a bad import and a broken manifest with exit 1", async () => {
    await writeFile(join(cwd, "site/src/pages/Bad.tsx"), `import _ from "lodash";\nexport default function Bad() { return <p>{String(_)}</p>; }\n`);
    const mp = join(cwd, "site/polvo.site.json");
    const m = JSON.parse(await readFile(mp, "utf8")) as { pages: unknown[] };
    m.pages.push({ path: "/bad/", title: "Bad", entry: "src/pages/Bad.tsx" });
    await writeFile(mp, JSON.stringify(m));
    const io = capture();
    expect(await runCli(["build"], io, cwd)).toBe(1);
    expect(io.stderr.at(-1)).toMatch(/^error\[build_failed\].*lodash/);

    await writeFile(mp, "{ not json");
    const io2 = capture();
    expect(await runCli(["build"], io2, cwd)).toBe(1);
    expect(io2.stderr.at(-1)).toMatch(/^error\[manifest_invalid\]/);
  }, 120_000);
});
