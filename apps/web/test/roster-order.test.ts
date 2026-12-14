// The sidebar's agent order: stored ids first, the rest as today, unknown ids ignored, and the
// thread poll waiting while a row is lifted.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { holdThreadsPoll, THREADS_REFRESH_MS, useKeepThreadsFresh } from "../src/api/threads";
import { orderRows } from "../src/layout/roster-order";
import { setActiveSpaceId } from "../src/state/activeSpace";

const row = (id: string) => ({ id });
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
const order = (rows: string[], stored: string[]) =>
  ids(orderRows(rows.map(row), (r) => r.id, stored));

describe("orderRows", () => {
  it("is exactly today's order with nothing stored", () => {
    expect(order(["a", "b", "c"], [])).toEqual(["a", "b", "c"]);
  });

  it("puts the stored agents first, in the stored order", () => {
    expect(order(["a", "b", "c", "d"], ["c", "a"])).toEqual(["c", "a", "b", "d"]);
  });

  it("puts an agent that is not stored after the stored ones, in today's order", () => {
    // b and d are newcomers to the list: they follow, by activity as today (b before d)
    expect(order(["d", "b", "a", "c"], ["a", "c"])).toEqual(["a", "c", "d", "b"]);
  });

  it("ignores a stored id that has no agent", () => {
    expect(order(["a", "b"], ["gone", "b", "also-gone", "a"])).toEqual(["b", "a"]);
  });

  it("does not repeat an agent named twice", () => {
    expect(order(["a", "b"], ["b", "b", "a"])).toEqual(["b", "a"]);
  });

  it("does not change the rows it was given", () => {
    const rows = ["a", "b"].map(row);
    orderRows(rows, (r) => r.id, ["b"]);
    expect(ids(rows)).toEqual(["a", "b"]);
  });
});

describe("the thread poll", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActiveSpaceId("00000000-0000-4000-8000-000000000001");
  });
  afterEach(() => {
    vi.useRealTimers();
    setActiveSpaceId(null);
  });

  it("does not refetch while a row is lifted, and goes on when it is dropped", () => {
    const qc = new QueryClient();
    const spy = vi.spyOn(qc, "invalidateQueries");
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: qc }, children);
    renderHook(() => useKeepThreadsFresh(), { wrapper });
    vi.advanceTimersByTime(THREADS_REFRESH_MS);
    expect(spy).toHaveBeenCalledTimes(1);
    holdThreadsPoll(true);
    vi.advanceTimersByTime(THREADS_REFRESH_MS * 3);
    expect(spy).toHaveBeenCalledTimes(1);
    holdThreadsPoll(false);
    vi.advanceTimersByTime(THREADS_REFRESH_MS);
    expect(spy).toHaveBeenCalledTimes(2);
  });
});
