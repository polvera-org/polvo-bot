// Issue #89: with an approval waiting and a card on screen, the approval kept the side column (wide)
// or most of the height (phone), so the transcript and the card in front shrank to a sliver.
// jsdom has no layout, so this reads the rules that make the room. It cannot prove the room itself
// (that Allow, Not now and Always allow are whole on screen, the summary shows, and how tall the
// transcript is):
// that was measured in the mock at 390x844, 390x700, 360x740, 360x640, 844x390 and 1280x800, in
// light and dark, with one and two approvals waiting (see the pull request).
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const css = readFileSync(join(import.meta.dirname, "../src/routes/call/call.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** Every top-level rule or at-rule block, as `[prelude, body]` (at-rules keep their nested rules). */
function blocks(text: string): [string, string][] {
  const out: [string, string][] = [];
  let depth = 0;
  let start = 0;
  let open = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "{" && depth++ === 0) open = i;
    if (text[i] === "}" && --depth === 0) {
      out.push([text.slice(start, open).trim(), text.slice(open + 1, i)]);
      start = i + 1;
    }
  }
  return out;
}

/** Every style rule (selector, declarations), nested at-rule blocks flattened, with its queries. */
function rules(
  text = css,
  queries: string[] = [],
): { selector: string; body: string; queries: string[] }[] {
  return blocks(text).flatMap(([prelude, body]) =>
    prelude.startsWith("@")
      ? rules(body, [...queries, prelude])
      : [{ selector: prelude, body, queries }],
  );
}

const all = rules();
const shown0 = () =>
  all.find((r) => r.selector.endsWith(".call-approval-toggle") && /inline-flex/.test(r.body));
const waiting = (r: { selector: string }) => r.selector.includes('[data-approval="waiting"]');
const hasQuery = (r: { queries: string[] }, q: string) => r.queries.some((x) => x.includes(q));

describe("the call screen with an approval waiting (#89)", () => {
  it("never caps the notes or the approval: the approval is whole, or its details scroll inside it", () => {
    const capped = all.filter(
      (r) =>
        waiting(r) &&
        /\.call-notes(__waiting)?(\s|,|$)/.test(r.selector) &&
        /max-height:\s*(?!none)\S/.test(r.body),
    );
    expect(capped.map((r) => r.selector)).toEqual([]);
    expect(
      all.find((r) => r.selector === '.call-screen__live[data-approval="waiting"] .call-notes')
        ?.body,
    ).toMatch(/max-height:\s*none/);
  });

  it("caps only what sits behind the approval: the hand-off rows and the list of the others", () => {
    for (const sel of [".call-rows", ".call-more__list"]) {
      const rule = all.find(
        (r) =>
          r.selector === `.call-screen__live[data-approval="waiting"] ${sel}` && !r.queries.length,
      );
      expect(rule?.body, sel).toMatch(/max-height:\s*[\d.]+rem/);
      expect(rule?.body, sel).toMatch(/overflow-y:\s*auto/);
    }
  });

  it("on a phone, the card in front gives way by a floor that a short screen lowers", () => {
    const rows = all.find(
      (r) => r.body.includes("--call-deck-floor") && r.body.includes("grid-template-rows"),
    );
    expect(rows?.body).toMatch(/minmax\(var\(--call-deck-floor\)/);
    const short = all.find(
      (r) => hasQuery(r, "height < 44rem") && r.body.includes("--call-deck-floor"),
    );
    expect(short?.body).toMatch(/--call-deck-floor:\s*2\.75rem/);
  });

  it("on a phone, the facts and the deadline wait behind the Details button, closed by default; the body keeps a floor", () => {
    const hidden = all.find(
      (r) =>
        hasQuery(r, "width < 56rem") &&
        r.selector.includes('.call-approval-toggle[aria-expanded="false"]') &&
        /display:\s*none/.test(r.body),
    );
    expect(hidden?.selector).toMatch(/chat-facts/);
    expect(hidden?.selector).toMatch(/chat-card__note/);
    expect(shown0()?.body).toMatch(/flex-shrink:\s*0/);
    expect(shown0()?.body).toMatch(/min-height:\s*1\.75rem/);
    const shown = all.find(
      (r) => r.selector.endsWith(".call-approval-toggle") && /display:\s*inline-flex/.test(r.body),
    );
    expect(shown && hasQuery(shown, "width < 56rem")).toBe(true);
    // Not shown at all outside the narrow query.
    expect(
      all.find((r) => r.selector.endsWith(".call-approval-toggle") && !r.queries.length),
    ).toBeUndefined();
    const body = all.find(
      (r) => r.selector.endsWith(".chat-card__body--scroll") && hasQuery(r, "width < 56rem"),
    );
    expect(body?.body).toMatch(/min-height:\s*4\.5rem/);
    const lines = all.find(
      (r) => hasQuery(r, "width < 56rem") && r.body.includes("--call-lines: 7.25rem"),
    );
    expect(lines).toBeDefined();
  });

  it("on a phone on its side, the card and the work behind the approval step aside", () => {
    const side = all.filter((r) => hasQuery(r, "height < 32rem") && waiting(r));
    expect(side.some((r) => r.body.includes("--call-character: 0px"))).toBe(true);
    const hidden = side
      .filter((r) => /display:\s*none/.test(r.body))
      .flatMap((r) => r.selector.split(","));
    expect(hidden.join(" ")).toMatch(/call-screen__deck/);
    expect(hidden.join(" ")).toMatch(/call-rows/);
    // Never the Details button or the facts: a fact the summary lacks must stay reachable.
    expect(hidden.join(" ")).not.toMatch(/call-approval-toggle|chat-facts|chat-card__note/);
  });

  it("on a phone on its side, the approval body keeps two lines of its summary and the notes scroll instead", () => {
    const body = all.find(
      (r) => hasQuery(r, "height < 32rem") && r.selector.endsWith(".chat-card__body--scroll"),
    );
    expect(body?.body).toMatch(/min-height:\s*3\.5rem/);
    const notes = all.find(
      (r) => hasQuery(r, "height < 32rem") && r.selector.endsWith(".call-notes"),
    );
    expect(notes?.body).toMatch(/overflow-y:\s*auto/);
    const card = all.find(
      (r) => hasQuery(r, "height < 32rem") && r.selector.endsWith("> .chat-card--consent"),
    );
    expect(card?.body).toMatch(/min-height:\s*9\.5rem/);
  });

  it("a scrolling approval body shows there is more below (a shadow that follows the scroll)", () => {
    const body = all.find((r) => r.selector === ".call-notes__waiting .chat-card__body--scroll");
    expect(body?.body).toMatch(/local/);
    expect(body?.body).toMatch(/radial-gradient/);
  });

  it("on a wide screen, sets the approval under the card and gives the side column to the transcript", () => {
    const wide = all.find(
      (r) => hasQuery(r, "width >= 56rem") && r.body.includes('"notes transcript"'),
    );
    expect(wide?.body).toContain('"panel stage"');
    expect(wide?.body).toContain('"panel transcript"');
  });
});
