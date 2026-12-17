import { readFileSync } from "node:fs";
import { join } from "node:path";

import { act, render, screen, waitFor, within } from "@testing-library/react";
import { renderApp } from "./helpers";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { PHONE_QUERY } from "../src/lib/viewport";
import { NARROW_PHONE_QUERY, PhoneSubLine, useIsNarrowPhone } from "../src/routes/chat/ThreadBar";

/*
 * #726: the chat header's status word was cut off beside the header buttons. Under 480px the
 * sub-line now sits on its own line under the bar (Screen's `belowBar`). jsdom lays nothing out,
 * so these tests cannot prove that a word FITS: they pin which branch renders and the rules that
 * make a too-long word end in an ellipsis. The widths were measured in the mock browser
 * (scrollWidth against clientWidth, 360 to 479px, with and without the open-chats count badge,
 * light and dark); a layout that stopped fitting would still pass here.
 */
const css = readFileSync(join(import.meta.dirname, "../src/routes/chat/chat.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

function Probe() {
  return <p>{useIsNarrowPhone() ? "narrow" : "wide"}</p>;
}

function mockMatchMedia(narrow: boolean) {
  const listeners = new Set<() => void>();
  const state = { narrow };
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === NARROW_PHONE_QUERY && state.narrow,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  }));
  return (next: boolean) => {
    state.narrow = next;
    for (const fn of listeners) fn();
  };
}

afterEach(() => vi.unstubAllGlobals());

/** A phone, narrow (under 480px) or not: both queries answered, as a browser would. */
function stubPhone(narrow: boolean) {
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: media === PHONE_QUERY || (narrow && media === NARROW_PHONE_QUERY),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

describe("ThreadScreen's status line, while the agent waits on the owner", () => {
  const path = `/chat/${threadOf(AGENT.polLesson)}`;
  const opts = { spaceId: SPACE.polvera, resume: false };

  it("sits under the bar, not in it, on a narrow phone", async () => {
    stubPhone(true);
    const { container } = renderApp(path, opts);
    const below = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>(".polvo-screen__below-bar");
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
    await waitFor(() => expect(within(below).getByText("Needs your OK")).toBeInTheDocument(), {
      timeout: 3000,
    });
    expect(
      within(container.querySelector<HTMLElement>(".polvo-screen__bar")!).queryByText(
        "Needs your OK",
      ),
    ).toBeNull();
  });

  it("stays in the bar's row on a wider phone", async () => {
    stubPhone(false);
    const { container } = renderApp(path, opts);
    const bar = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>(".polvo-screen__bar");
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
    await waitFor(() => expect(within(bar).getByText("Needs your OK")).toBeInTheDocument(), {
      timeout: 3000,
    });
    expect(container.querySelector(".polvo-screen__below-bar")).toBeNull();
  });
});

describe("the chat header's status line", () => {
  it("is the row's own below 480px only", () => {
    expect(NARROW_PHONE_QUERY).toBe("(max-width: 479px)");
    const set = mockMatchMedia(true);
    render(<Probe />);
    expect(screen.getByText("narrow")).toBeInTheDocument();
    act(() => set(false));
    expect(screen.getByText("wide")).toBeInTheDocument();
  });
  it("stays in the row where there is no matchMedia", () => {
    render(<Probe />);
    expect(screen.getByText("wide")).toBeInTheDocument();
  });
  it("shows every state's words", () => {
    for (const words of ["Working", "Needs your OK", "Compacting…", "Couldn't finish"]) {
      const { unmount } = render(
        <PhoneSubLine title={null} status={{ tone: "working", words }} tone="working" />,
      );
      expect(screen.getByText(words)).toHaveClass("thread-sub__status");
      unmount();
    }
  });
  it("keeps its width so the chat title gives way first, and ellipsizes only a lone overlong word", () => {
    const m = css.match(/\.thread-sub__status\s*\{([^}]*)\}/)![1]!;
    expect(m).toMatch(/flex:\s*none/);
    expect(m).toMatch(/max-width:\s*100%/);
    expect(m).toMatch(/overflow:\s*hidden/);
    expect(m).toMatch(/text-overflow:\s*ellipsis/);
    const where = css.match(/\.thread-sub__where\s*\{([^}]*)\}/)![1]!;
    expect(where).toMatch(/flex:\s*0 1 auto/);
    expect(where).toMatch(/text-overflow:\s*ellipsis/);
  });
});

/*
 * #730: at 360px the bar's avatar and five or six buttons left the agent's name about 36px ("Re…").
 * Under 400px the chat's bar drops the avatar, so the name shows several letters with an ellipsis,
 * not always in full: in review, Researcher with the open-chats badge read "Researc…" at 360px
 * (65 of its 88px), light and dark.
 */
describe("the chat header's name on a narrow phone (#730)", () => {
  it("drops the avatar from the chat's bar under 400px only", () => {
    const block = css.match(/@media \(max-width: 399px\)\s*\{([\s\S]*?\})\s*\}/)?.[1] ?? "";
    expect(block).toMatch(
      /\.thread-screen\s*>\s*\.polvo-screen__bar\s+\.polvo-screen__media\s*\{\s*display:\s*none;?\s*\}/,
    );
  });
  it("still renders the avatar (CSS hides it, the title button keeps the agent's name)", async () => {
    stubPhone(true);
    const { container } = renderApp(`/chat/${threadOf(AGENT.polLesson)}`, {
      spaceId: SPACE.polvera,
      resume: false,
    });
    const bar = await waitFor(
      () => {
        const el = container.querySelector<HTMLElement>(".thread-screen > .polvo-screen__bar");
        expect(el).not.toBeNull();
        return el!;
      },
      { timeout: 3000 },
    );
    expect(bar.querySelector(".polvo-screen__media [data-testid='thread-face']")).not.toBeNull();
  });
});
