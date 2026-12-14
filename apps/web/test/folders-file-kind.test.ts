import { describe, expect, it } from "vitest";

import { fileIconOf, isMarkdownPath, languageOf } from "../src/routes/folders/fileKind";

describe("languageOf", () => {
  const table: [string, string | null][] = [
    ["src/index.ts", "typescript"],
    ["a/b/App.tsx", "typescript"],
    ["x.js", "javascript"],
    ["x.mjs", "javascript"],
    ["x.cjs", "javascript"],
    ["package.json", "json"],
    ["a.css", "css"],
    ["a.scss", "scss"],
    ["a.html", "xml"],
    ["a.xml", "xml"],
    ["logo.svg", "xml"],
    ["README.md", "markdown"],
    ["page.mdx", "markdown"],
    [".github/workflows/ci.yml", "yaml"],
    ["a.yaml", "yaml"],
    ["Cargo.toml", "ini"],
    ["a.py", "python"],
    ["a.go", "go"],
    ["a.rs", "rust"],
    ["a.rb", "ruby"],
    ["A.java", "java"],
    ["a.kt", "kotlin"],
    ["a.swift", "swift"],
    ["run.sh", "bash"],
    ["q.sql", "sql"],
    ["a.c", "c"],
    ["a.h", "c"],
    ["a.cpp", "cpp"],
    ["a.cs", "csharp"],
    ["a.php", "php"],
    ["conf.ini", "ini"],
    ["Dockerfile", "dockerfile"],
    ["deploy/Dockerfile", "dockerfile"],
    ["Makefile", "makefile"],
    [".env", null],
    [".env.local", null],
    ["notes.txt", null],
    ["LICENSE", null],
    [".gitignore", null],
    ["data.unknownext", null],
  ];
  it.each(table)("%s -> %s", (path, language) => {
    expect(languageOf(path)).toBe(language);
  });
  it("only markdown is markdown", () => {
    expect(isMarkdownPath("a/README.md")).toBe(true);
    expect(isMarkdownPath("a.ts")).toBe(false);
  });
});

describe("fileIconOf", () => {
  it("one table for the tab, the tree and the header: the extensions the tab used to know", () => {
    const text = fileIconOf("a.md");
    const code = fileIconOf("a.ts");
    const image = fileIconOf("a.png");
    for (const p of ["a.adoc", "a.csv", "a.txt", "a.rst"]) expect(fileIconOf(p), p).toBe(text);
    for (const p of ["a.lua", "a.vue", "a.svelte", "a.graphql", "a.svg", "a.jsonc", "a.hpp", "a.cc", "a.zsh"])
      expect(fileIconOf(p), p).toBe(code);
    for (const p of ["a.avif", "a.bmp", "a.ico", "a.jpeg", "a.webp"]) expect(fileIconOf(p), p).toBe(image);
  });
  it("picks one icon per family", () => {
    const text = fileIconOf("a.md");
    const code = fileIconOf("a.ts");
    const image = fileIconOf("a.png");
    const plain = fileIconOf("a.woff2");
    expect(new Set([text, code, image, plain]).size).toBe(4);
    expect(fileIconOf("x/y.md")).toBe(text);
    expect(fileIconOf("LICENSE")).toBe(plain);
  });
});
