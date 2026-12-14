import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { createMemoryRouter, RouterProvider, useLocation } from "react-router";

import { useGoBack } from "../src/lib/back";
import { resetNavLedger, useRecordNav } from "../src/lib/navLedger";

function Up({ parent }: { parent: string }) {
  const up = useGoBack(parent);
  const { pathname } = useLocation();
  return (
    <button type="button" onClick={up}>
      up from {pathname}
    </button>
  );
}

function Frame() {
  useRecordNav();
  return <Up parent="/parent" />;
}

function mount(initial: string[], index?: number) {
  const router = createMemoryRouter([{ path: "*", element: <Frame /> }], {
    initialEntries: initial,
    initialIndex: index,
  });
  render(<RouterProvider router={router} />);
  return router;
}

const at = (r: ReturnType<typeof mount>) => r.state.location.pathname;
const click = () =>
  act(() => {
    screen.getByRole("button").click();
    return Promise.resolve();
  });
const go = (r: ReturnType<typeof mount>, to: string, replace = false) =>
  act(() => r.navigate(to, { replace }));

beforeEach(resetNavLedger);

describe("up", () => {
  it("pops when the parent is the entry behind", async () => {
    const r = mount(["/parent"]);
    await go(r, "/child");
    await click();
    expect(at(r)).toBe("/parent");
    expect(r.state.historyAction).toBe("POP");
    await act(() => r.navigate(1)); // the child is still ahead: it was popped, not replaced
    expect(at(r)).toBe("/child");
  });

  it("replaces when the parent is not behind, keeping the previous entry", async () => {
    const r = mount(["/other"]);
    await go(r, "/child");
    await click();
    expect(at(r)).toBe("/parent");
    expect(r.state.historyAction).toBe("REPLACE");
    await act(() => r.navigate(-1)); // browser back: the entry that was behind the child
    expect(at(r)).toBe("/other");
  });

  it("replaces on the first entry of a visit", async () => {
    const r = mount(["/child"]);
    await click();
    expect(at(r)).toBe("/parent");
    expect(r.state.historyAction).toBe("REPLACE");
    await act(() => r.navigate(-1)); // nothing behind: stays
    expect(at(r)).toBe("/parent");
  });

  it("works after a pop: the entry it lands on knows what is behind it", async () => {
    const r = mount(["/parent"]);
    await go(r, "/a");
    await go(r, "/b");
    await act(() => r.navigate(-1)); // POP to /a, whose parent behind is /parent
    expect(at(r)).toBe("/a");
    await click();
    expect(at(r)).toBe("/parent");
    expect(r.state.historyAction).toBe("POP");
  });

  it("follows a replaced entry's link", async () => {
    const r = mount(["/parent"]);
    await go(r, "/a");
    await go(r, "/b", true); // /b replaces /a, still behind it: /parent
    await click();
    expect(at(r)).toBe("/parent");
    expect(r.state.historyAction).toBe("POP");
  });

  it("ignores search and hash", async () => {
    const r = mount(["/parent?tab=2"]);
    await go(r, "/child");
    await click();
    expect(r.state.historyAction).toBe("POP");
    expect(at(r)).toBe("/parent");
  });
});
