import { readFileSync } from "node:fs";
import { join } from "node:path";

import { StrictMode } from "react";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));
const loadMath = vi.hoisted(() => vi.fn());

vi.mock("../src/components/Markdown/lazy.js", async (importActual) => ({
  ...(await importActual<typeof import("../src/components/Markdown/lazy.js")>()),
  loadMath,
  loadMermaid: () => Promise.resolve(mermaid),
}));

import { Markdown } from "../src/index.js";
import { isNumericText } from "../src/components/Markdown/plugins.js";

const TABLE = "| Item | Amount |\n|---|---:|\n| Received | R$ 0,00 |\n| Open | R$ 1.250,50 |";

beforeEach(() => {
  mermaid.initialize.mockReset();
  mermaid.render.mockReset();
  loadMath.mockReset();
});

describe("Markdown: heading level", () => {
  const DOC = "# Title\n\n## Part\n\n###### Small";

  it("renders a # as h1 by default", () => {
    render(<Markdown>{DOC}</Markdown>);
    expect(screen.getByRole("heading", { level: 1, name: "Title" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2, name: "Part" })).toBeInTheDocument();
  });

  it("starts lower when the screen already has its h1, keeping the written size", () => {
    render(<Markdown topHeading={2}>{DOC}</Markdown>);
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    const title = screen.getByRole("heading", { level: 2, name: "Title" });
    expect(title).toHaveClass("polvo-md__h1");
    expect(screen.getByRole("heading", { level: 3, name: "Part" })).toHaveClass("polvo-md__h2");
    // Never past h6.
    expect(screen.getByRole("heading", { level: 6, name: "Small" })).toHaveClass("polvo-md__h6");
  });
});

describe("Markdown: GFM", () => {
  it("renders tables through the shared Table, in a themed horizontal scroller", () => {
    const { container } = render(<Markdown>{TABLE}</Markdown>);
    const wrap = container.querySelector(".polvo-table__scroll");
    expect(wrap).toHaveClass("polvo-scroll", "polvo-table__scroll--scroll");
    const table = screen.getByRole("table");
    expect(table).toHaveClass("polvo-table", "polvo-table--scroll");
    expect(wrap).toContainElement(table);
    expect(screen.getByRole("columnheader", { name: "Item" })).toHaveClass(
      "polvo-table__header-cell",
    );
    expect(screen.getByRole("cell", { name: "Received" })).toHaveClass("polvo-table__cell");
  });

  it("keeps an untitled column's cells beside their header, with no data-label", () => {
    render(<Markdown>{"| | Area |\n|---|---|\n| Install, no root | CLI |"}</Markdown>);
    const header = screen.getAllByRole("columnheader");
    expect(header).toHaveLength(2);
    expect(header[0]).toHaveTextContent("");
    const cell = screen.getByRole("cell", { name: "Install, no root" });
    expect(cell).not.toHaveAttribute("data-label");
  });

  it("leaks no react-markdown `node` onto any element of a table", () => {
    const { container } = render(
      <Markdown>{`| Item | Amount |\n|---|---|\n| Received | R$ 0,00 |\n\n| | |\n|---|---|\n| Open | R$ 5,00 |`}</Markdown>,
    );
    expect(container.querySelectorAll("table")).toHaveLength(2);
    const leaked = [...container.querySelectorAll("*")].filter((el) => el.hasAttribute("node"));
    expect(leaked.map((el) => el.tagName)).toEqual([]);
  });

  it("drops an empty header band", () => {
    const { container } = render(
      <Markdown>{"| | |\n|---|---|\n| Received | R$ 0,00 |\n| Open | R$ 5,00 |"}</Markdown>,
    );
    expect(container.querySelector("thead")).toBeNull();
    expect(screen.getAllByRole("row")).toHaveLength(2);
  });

  it("right-aligns numeric cells with tabular figures, leaves text alone", () => {
    render(<Markdown>{"| | |\n|---|---|\n| Received | R$ 0,00 |\n| Rate | -12% |"}</Markdown>);
    expect(screen.getByRole("cell", { name: "R$ 0,00" })).toHaveClass("polvo-md__num");
    expect(screen.getByRole("cell", { name: "-12%" })).toHaveClass("polvo-md__num");
    expect(screen.getByRole("cell", { name: "Received" })).not.toHaveClass("polvo-md__num");
  });

  it("aligns the header of an all-numeric column too", () => {
    render(<Markdown>{TABLE}</Markdown>);
    expect(screen.getByRole("columnheader", { name: "Amount" })).not.toHaveClass("polvo-md__num");
    // explicit `---:` alignment wins over the numeric class
    expect(screen.getByRole("cell", { name: "R$ 0,00" })).not.toHaveClass("polvo-md__num");
    render(<Markdown>{"| Name | Total |\n|---|---|\n| a | 10 |\n| b | 20 |"}</Markdown>);
    expect(screen.getByRole("columnheader", { name: "Total" })).toHaveClass("polvo-md__num");
    expect(screen.getByRole("columnheader", { name: "Name" })).not.toHaveClass("polvo-md__num");
  });

  it("recognises numeric text", () => {
    for (const t of [
      "12",
      "-3,50",
      "R$ 1.250,50",
      "$5",
      "€ 2",
      "+4%",
      "−7",
      "R$ 0,00 (0)",
      "R$ 450,00 (2)",
    ]) {
      expect(isNumericText(t), t).toBe(true);
    }
    for (const t of ["", "-", "abc", "R$", "12 apples", "1-2", "(3)"]) {
      expect(isNumericText(t), t).toBe(false);
    }
  });

  it("handles a table that is still streaming", () => {
    const { rerender, container } = render(<Markdown>{"| Item | Amount |"}</Markdown>);
    expect(container.querySelector("table")).toBeNull();
    expect(screen.getByText("| Item | Amount |")).toBeInTheDocument();
    rerender(<Markdown>{"| Item | Amount |\n|---|---|\n| Recei"}</Markdown>);
    expect(container.querySelector("table")).toBeInTheDocument();
    rerender(<Markdown>{"| Item | Amount |\n|---|---|\n| Received | R$ 0,00 |\n| Op"}</Markdown>);
    expect(screen.getByRole("cell", { name: "R$ 0,00" })).toBeInTheDocument();
  });

  it("renders an unclosed fence as code while streaming", () => {
    const { container } = render(<Markdown>{"```ts\nconst a = 1;"}</Markdown>);
    expect(container.querySelector("pre code")?.textContent).toBe("const a = 1;\n");
  });

  it("renders task lists with disabled, labelled checkboxes", () => {
    render(<Markdown>{"- [x] done\n- [ ] todo"}</Markdown>);
    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map((b) => b.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    expect(boxes[0]).toHaveAttribute("aria-disabled", "true");
  });

  it("renders strikethrough, nested lists, headings and rules", () => {
    const { container } = render(
      <Markdown>{"## Title\n\n~~gone~~\n\n- a\n  - b\n\n---\n\n> quote"}</Markdown>,
    );
    expect(screen.getByRole("heading", { level: 2, name: "Title" })).toBeInTheDocument();
    expect(container.querySelector("del")?.textContent).toBe("gone");
    expect(container.querySelector("ul ul li")?.textContent).toBe("b");
    expect(container.querySelector("hr")).toBeInTheDocument();
    expect(container.querySelector("blockquote")?.textContent).toContain("quote");
  });

  it("renders footnotes with in-page links", () => {
    const { container } = render(<Markdown>{"Claim[^1].\n\n[^1]: The source."}</Markdown>);
    const section = container.querySelector("section[data-footnotes]");
    expect(section).toHaveTextContent("The source.");
    const ref = container.querySelector("a[data-footnote-ref]");
    expect(ref?.getAttribute("href")).toMatch(/^#/);
    expect(ref).not.toHaveAttribute("target");
  });

  describe("footnote ids", () => {
    // `[^1]` twice makes a repeated reference: its id is fnref-1-2.
    const text = "Claim[^1] and again[^1].\n\n[^1]: The source.";

    function expectOwnIds(container: HTMLElement, count: number) {
      const roots = [...container.querySelectorAll<HTMLElement>(".polvo-md")];
      expect(roots).toHaveLength(count);
      const ids = [...container.querySelectorAll("[id]")].map((el) => el.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const root of roots) {
        const refs = [...root.querySelectorAll<HTMLAnchorElement>("a[data-footnote-ref]")];
        const backs = [...root.querySelectorAll<HTMLAnchorElement>("a[data-footnote-backref]")];
        const note = root.querySelector<HTMLElement>("section[data-footnotes] li")!;
        const label = root.querySelector("section[data-footnotes] h2")!;
        expect(refs).toHaveLength(2);
        expect(refs[1]!.id).toBe(`${refs[0]!.id}-2`);
        expect(backs.map((b) => b.getAttribute("href"))).toEqual(refs.map((r) => `#${r.id}`));
        for (const ref of refs) {
          expect(ref.getAttribute("href")).toBe(`#${note.id}`);
          expect(ref.getAttribute("aria-describedby")).toBe(label.id);
        }
        // Safe in an unescaped CSS selector.
        for (const id of [note.id, label.id, ...refs.map((r) => r.id)])
          expect(id).toMatch(/^[A-Za-z][\w-]*$/);
        // Every target is inside this render.
        for (const a of [...refs, ...backs])
          expect(root.querySelector(`#${a.getAttribute("href")!.slice(1)}`)).not.toBeNull();
      }
    }

    it("gives each of several renders its own ids and back links", () => {
      const { container } = render(
        <>
          <Markdown>{text}</Markdown>
          <Markdown>{text}</Markdown>
          <Markdown>{text}</Markdown>
        </>,
      );
      expectOwnIds(container, 3);
    });

    it("keeps them apart under StrictMode", () => {
      const { container } = render(
        <StrictMode>
          <Markdown>{text}</Markdown>
          <Markdown>{text}</Markdown>
        </StrictMode>,
      );
      expectOwnIds(container, 2);
    });
  });

  it("converts emoji shortcodes", async () => {
    render(<Markdown>{"Shipped :rocket:"}</Markdown>);
    expect(await screen.findByText(/Shipped 🚀/)).toBeInTheDocument();
  });
});

describe("Markdown: safety", () => {
  it("opens http(s) and mailto links safely in a new tab", () => {
    render(<Markdown>{"[a](https://example.com) [b](mailto:x@y.z)"}</Markdown>);
    for (const name of ["a", "b"]) {
      const link = screen.getByRole("link", { name });
      if (name === "a") expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
    }
  });

  it.each(["javascript:alert(1)", "data:text/html,hi", "vbscript:x", "/relative", "file:///etc"])(
    "renders %s links as plain text",
    (url) => {
      render(<Markdown>{`[click](${url})`}</Markdown>);
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.getByText("click")).toBeInTheDocument();
    },
  );

  it("never loads images", () => {
    const { container } = render(
      <Markdown>{"![chart](https://evil.test/p.png) ![x](data:image/png;base64,AAAA)"}</Markdown>,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("link", { name: "chart" })).toHaveAttribute(
      "href",
      "https://evil.test/p.png",
    );
    expect(screen.getByText("x")).toBeInTheDocument();
  });

  it("does not render raw HTML", () => {
    const { container } = render(
      <Markdown>{'<script>alert(1)</script><img src=x onerror="alert(1)"><b>hi</b>'}</Markdown>,
    );
    expect(container.querySelector("script, img, b")).toBeNull();
  });

  it("merges className and compact", () => {
    const { container } = render(
      <Markdown className="extra" compact>
        hi
      </Markdown>,
    );
    expect(container.firstChild).toHaveClass("polvo-md", "polvo-md--compact", "extra");
  });
});

describe("Markdown: code", () => {
  it("highlights known languages, labels them and copies", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });
    const { container } = render(<Markdown>{"```ts\nconst a = 1;\n```"}</Markdown>);
    await waitFor(() =>
      expect(container.querySelector(".hljs-keyword")?.textContent).toBe("const"),
    );
    expect(container.querySelector(".polvo-md__code-lang")?.textContent).toBe("ts");
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("const a = 1;");
    expect(await screen.findByRole("button", { name: "Copied" })).toBeInTheDocument();
  });

  it("leaves unlabeled fences unhighlighted", () => {
    const { container } = render(<Markdown>{"```\nconst a = 1;\n```"}</Markdown>);
    expect(container.querySelector(".hljs-keyword")).toBeNull();
    expect(container.querySelector(".polvo-md__code-lang")?.textContent).toBe("");
  });
});

/*
 * A reply must never be wider than the column it is given (#146). The case that was: a fenced
 * command in a list item. The list is a grid, and a grid item will not shrink below its content
 * unless its track says so, so the <pre> widened the item, the list's one column and every bullet
 * in it. jsdom lays nothing out, so the rules that keep it in are read from the stylesheet, and the
 * long line is drawn to check it lands in the elements those rules are about.
 */
describe("Markdown: wide content stays in its column", () => {
  const LONG = `curl -fsSL https://raw.githubusercontent.com/org/repo/${"x".repeat(400)}/install.sh | bash`;
  const css = readFileSync(
    join(import.meta.dirname, "../src/components/Markdown/Markdown.css"),
    "utf8",
  ).replace(/\/\*[\s\S]*?\*\//g, "");

  /** The declarations of every rule whose selector list is exactly `selector`. */
  function rule(selector: string): string {
    const out: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
      if (m[1]!.trim().replace(/\s+/g, " ") === selector) out.push(m[2]!);
    expect(out, `no rule for ${selector}`).not.toHaveLength(0);
    return out.join("\n");
  }

  it("draws a long fence in a list item and in an alert inside its own scroller", () => {
    const { container } = render(
      <Markdown>{`- Installer:\n\n  \`\`\`bash\n  ${LONG}\n  \`\`\`\n\n> [!NOTE]\n> \`\`\`bash\n> ${LONG}\n> \`\`\``}</Markdown>,
    );
    const pres = [...container.querySelectorAll("pre")];
    expect(pres).toHaveLength(2);
    expect(pres[0]!.closest("li")?.parentElement?.closest(".polvo-md")).toBe(container.firstChild);
    expect(pres[1]!.closest(".polvo-md__alert")).not.toBeNull();
    for (const pre of pres) {
      expect(pre).toHaveTextContent(LONG);
      expect(pre).toHaveClass("polvo-scroll");
    }
  });

  it("gives every grid it lays out one column that takes the width it is given", () => {
    for (const grid of [".polvo-md", ".polvo-md ul, .polvo-md ol", ".polvo-md__alert"]) {
      expect(rule(grid)).toMatch(/display:\s*grid/);
      expect(rule(grid)).toMatch(/grid-template-columns:\s*minmax\(0, 1fr\)/);
    }
  });

  it("scrolls a fence sideways inside its box and wraps everything else", () => {
    expect(rule(".polvo-md__code pre")).toMatch(/overflow-x:\s*auto/);
    expect(rule(".polvo-md__code pre")).toMatch(/white-space:\s*pre;/);
    expect(rule(".polvo-md")).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it("keeps no table styles of its own: tables are Table's", () => {
    for (const selector of [".polvo-md__table", ".polvo-md table", ".polvo-md th", ".polvo-md td"]) {
      const found: string[] = [];
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g))
        if (m[1]!.trim().replace(/\s+/g, " ") === selector) found.push(m[2]!);
      expect(found, selector).toHaveLength(0);
    }
    // the Markdown-only additions stay
    expect(rule(".polvo-md .polvo-md__num")).toMatch(/text-align:\s*right/);
  });
});

describe("Markdown: alerts", () => {
  it.each(["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"])("renders %s", (kind) => {
    render(<Markdown>{`> [!${kind}]\n> Body text`}</Markdown>);
    const note = screen.getByRole("note");
    expect(note).toHaveClass(`polvo-md__alert--${kind.toLowerCase()}`);
    expect(note).toHaveTextContent(/Body text/);
    expect(note).not.toHaveTextContent(`[!${kind}]`);
    expect(note.querySelector("svg")).toBeInTheDocument();
  });

  it("leaves plain blockquotes alone", () => {
    const { container } = render(<Markdown>{"> [!OTHER]\n> hi"}</Markdown>);
    expect(screen.queryByRole("note")).toBeNull();
    expect(container.querySelector("blockquote")).toBeInTheDocument();
  });
});

describe("Markdown: math (lazy)", () => {
  it("does not load math for ordinary text, including money", () => {
    render(<Markdown>{"It costs $5 and R$ 10, or $5-$10, or `$x$`."}</Markdown>);
    expect(loadMath).not.toHaveBeenCalled();
  });

  it("loads the math plugins on the first $$ block", async () => {
    loadMath.mockImplementation(async () => {
      const [{ default: remarkMath }, { default: rehypeKatex }] = await Promise.all([
        import("remark-math"),
        import("rehype-katex"),
      ]);
      return {
        remark: [[remarkMath, { singleDollarTextMath: false }]],
        rehype: [[rehypeKatex, { trust: false, strict: "ignore", throwOnError: false }]],
      };
    });
    const { container } = render(<Markdown>{"$$\nx^2 + y^2\n$$"}</Markdown>);
    await waitFor(() => expect(container.querySelector(".katex")).toBeInTheDocument());
    expect(loadMath).toHaveBeenCalledTimes(1);
  });

  it("renders $x^2$ inline math", async () => {
    loadMath.mockImplementation(async () => {
      const [{ default: remarkMath }, { default: rehypeKatex }] = await Promise.all([
        import("remark-math"),
        import("rehype-katex"),
      ]);
      return {
        remark: [[remarkMath, { singleDollarTextMath: false }]],
        rehype: [[rehypeKatex, { trust: false, strict: "ignore", throwOnError: false }]],
      };
    });
    const { container } = render(<Markdown>{"Area is $x^2$, it costs $5 and $10."}</Markdown>);
    await waitFor(() => expect(container.querySelectorAll(".katex")).toHaveLength(1));
    expect(container).toHaveTextContent("it costs $5 and $10.");
  });
});

describe("Markdown: mermaid (lazy)", () => {
  const DIAGRAM = "```mermaid\ngraph TD; A-->B\n```";

  it("renders a closed fence as an svg using strict settings and token colors", async () => {
    document.documentElement.style.setProperty("--polvo-surface-2", "#112233");
    mermaid.render.mockResolvedValue({ svg: '<svg data-testid="diagram"></svg>' });
    render(<Markdown>{DIAGRAM}</Markdown>);
    expect(await screen.findByTestId("diagram")).toBeInTheDocument();
    const config = mermaid.initialize.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(config).toMatchObject({
      securityLevel: "strict",
      htmlLabels: false,
      theme: "base",
      themeVariables: { primaryColor: "#112233" },
    });
    expect(mermaid.render).toHaveBeenCalledWith(expect.any(String), "graph TD; A-->B");
    document.documentElement.style.removeProperty("--polvo-surface-2");
  });

  it("waits for the closing fence while streaming", () => {
    const { container } = render(<Markdown>{"```mermaid\ngraph TD; A-->B"}</Markdown>);
    expect(mermaid.render).not.toHaveBeenCalled();
    expect(container.querySelector("pre")).toBeInTheDocument();
  });

  it("keeps the code visible when the diagram does not parse", async () => {
    mermaid.render.mockRejectedValue(new Error("Parse error"));
    const { container } = render(<Markdown>{DIAGRAM}</Markdown>);
    await waitFor(() => expect(mermaid.render).toHaveBeenCalled());
    expect(container.querySelector("pre code")?.textContent).toBe("graph TD; A-->B\n");
    expect(screen.queryByRole("img", { name: "Diagram" })).toBeNull();
  });

  it("re-renders when the theme flips", async () => {
    mermaid.render.mockResolvedValue({ svg: "<svg></svg>" });
    render(<Markdown>{DIAGRAM}</Markdown>);
    await waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(1));
    act(() => {
      document.documentElement.setAttribute("data-theme", "dark");
    });
    await waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(2));
    document.documentElement.removeAttribute("data-theme");
  });
});
