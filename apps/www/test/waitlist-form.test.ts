// @vitest-environment node
// The waitlist definition and the rules read from it: order, conditions, what a step sends.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { captureHidden, isWaitlistPath, waitlistHref } from "../src/waitlist/capture";
import { formsApi } from "../src/waitlist/client";
import {
  FORM,
  splitLinks,
  STEP_COUNT,
  missingRequired,
  orderOptions,
  skippedAnswers,
  stepAnswers,
  toggleMulti,
  visibleFields,
  type FormField,
} from "../src/waitlist/form";

const field = (name: string): FormField => FORM.fields.find((f) => f.name === name)!;

describe("waitlist definition", () => {
  it("has six steps, the email alone on the first and the Terms required on the last", () => {
    expect(STEP_COUNT).toBe(6);
    expect(visibleFields(1, {}).map((f) => f.name)).toEqual(["email"]);
    expect(FORM.fields.filter((f) => f.required).map((f) => f.name)).toEqual(["email", "terms"]);
    expect(field("terms").step).toBe(6);
    expect(field("newsletter")).toMatchObject({ step: 6, required: false, default: false });
    for (const f of FORM.fields) expect(f.step).toBeGreaterThanOrEqual(1);
  });

  it("names every option value once per field", () => {
    for (const f of FORM.fields.filter((x) => x.options)) {
      const values = f.options!.map((o) => o.value);
      expect(new Set(values).size, f.name).toBe(values.length);
      for (const pinned of f.pinLast ?? []) expect(values, f.name).toContain(pinned);
    }
  });
});

describe("links in a label", () => {
  it("takes the page addresses out of the Terms label and links them by path", () => {
    const { text, links } = splitLinks(field("terms").label);
    expect(text).toBe("I accept the Terms of Use and the Privacy Policy");
    expect(links.map((l) => l.href)).toEqual(["/terms", "/privacy"]);
    expect(splitLinks("Plain")).toEqual({ text: "Plain", links: [] });
  });
});

describe("option order", () => {
  it("keeps a scale in order", () => {
    const sizes = field("team_size");
    expect(orderOptions(sizes, () => 0)).toEqual(sizes.options);
  });

  it("shuffles a list and keeps the honest exit last", () => {
    const agents = field("agents_used");
    const reversed = orderOptions(agents, () => 0);
    const kept = orderOptions(agents, () => 0.9999);
    expect(reversed.at(-1)!.value).toBe("none");
    expect(kept.at(-1)!.value).toBe("none");
    expect(reversed.map((o) => o.value)).not.toEqual(agents.options!.map((o) => o.value));
    expect([...reversed].sort((a, b) => a.value.localeCompare(b.value))).toEqual(
      [...agents.options!].sort((a, b) => a.value.localeCompare(b.value)),
    );
  });
});

describe("multi choice", () => {
  const jobs = field("first_jobs");

  it("stops at the cap until one is taken off", () => {
    let picked = toggleMulti(jobs, [], "pr_review");
    picked = toggleMulti(jobs, picked, "research");
    expect(toggleMulti(jobs, picked, "pages")).toEqual(["pr_review", "research"]);
    expect(toggleMulti(jobs, picked, "research")).toEqual(["pr_review"]);
  });

  it("lets the exclusive answer clear the rest, and any other clear it", () => {
    expect(toggleMulti(jobs, ["pr_review", "research"], "unsure")).toEqual(["unsure"]);
    expect(toggleMulti(jobs, ["unsure"], "pages")).toEqual(["pages"]);
  });
});

describe("conditional field", () => {
  it("shows the handle only when the call answer is yes", () => {
    const names = (call?: string) => visibleFields(5, call ? { call } : {}).map((f) => f.name);
    expect(names()).not.toContain("handle");
    expect(names("later")).not.toContain("handle");
    expect(names("yes")).toContain("handle");
  });

  it("sends a handle left behind by a changed answer as null", () => {
    expect(stepAnswers(5, { call: "no", handle: "octo" })).toMatchObject({
      call: "no",
      handle: null,
    });
    expect(stepAnswers(5, { call: "yes", handle: " octo " })).toMatchObject({ handle: "octo" });
  });
});

describe("what a step sends", () => {
  it("stores the unanswered as null, never a default", () => {
    expect(stepAnswers(4, { first_jobs: [], task_this_week: "  " })).toEqual({
      first_jobs: null,
      blocker: null,
      task_this_week: null,
    });
    expect(skippedAnswers(2)).toEqual({ role: null, team_size: null });
  });

  it("sends the newsletter unticked unless ticked", () => {
    expect(stepAnswers(6, { terms: true })).toEqual({ terms: true, newsletter: false });
  });

  it("requires an email and the Terms, and nothing else", () => {
    expect(missingRequired(1, {}).map((f) => f.name)).toEqual(["email"]);
    expect(missingRequired(1, { email: "not-an-email" })).toHaveLength(1);
    expect(missingRequired(1, { email: "you@example.com" })).toEqual([]);
    for (const step of [2, 3, 4, 5]) expect(missingRequired(step, {})).toEqual([]);
    expect(missingRequired(6, { newsletter: true }).map((f) => f.name)).toEqual(["terms"]);
    expect(missingRequired(6, { terms: true })).toEqual([]);
  });
});

describe("hidden capture", () => {
  it("keeps the tags, the ref, the referrer, the section and the language", () => {
    const hidden = captureHidden(
      "?utm_source=hn&utm_medium=social&utm_campaign=launch&utm_content=post-1&ref=friend&from=hero&other=x",
      "https://news.example/item",
      "pt-BR",
    );
    /* what the canonical definition keeps; last_step is the server's own */
    expect(hidden).toEqual({
      ref: "friend",
      utm_source: "hn",
      utm_medium: "social",
      utm_campaign: "launch",
      utm_term: null,
      utm_content: "post-1",
      referrer: "https://news.example/item",
      cta_section: "hero",
      locale: "pt-BR",
    });
  });

  it("links to the waitlist with the section, and knows its path", () => {
    expect(waitlistHref("closing")).toBe("/waitlist?from=closing");
    expect(isWaitlistPath("/waitlist")).toBe(true);
    expect(isWaitlistPath("/waitlist/")).toBe(true);
    expect(isWaitlistPath("/")).toBe(false);
    expect(isWaitlistPath("/waitlisted")).toBe(false);
  });
});

describe("forms server address", () => {
  it("defaults to the public server and trims a configured one", () => {
    expect(formsApi(undefined)).toBe("https://api.polvo.work");
    expect(formsApi(" ")).toBe("https://api.polvo.work");
    expect(formsApi("http://127.0.0.1:9000/")).toBe("http://127.0.0.1:9000");
  });
});

describe("waitlist styles on a phone", () => {
  const css = readFileSync(
    fileURLToPath(new URL("../src/styles/waitlist.css", import.meta.url)),
    "utf8",
  );
  const phone = css.slice(css.indexOf("@media (max-width: 799px)"));

  it("keeps Polvo small above the single-column form", () => {
    expect(phone).toMatch(/\.wl-page__in\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\)/);
    expect(phone).toMatch(/\.wl-panel__polvo\s*\{[^}]*width:\s*60px/);
  });
});
