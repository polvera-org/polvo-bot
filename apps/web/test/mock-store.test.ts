import { describe, expect, it, vi } from "vitest";

import { MockDb, type Seed } from "../src/mock/store";

const seed = (): Seed => ({ things: [{ id: "a" }, { id: "b" }] });

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

interface Thing {
  id: string;
  name?: string;
}

describe("mock store", () => {
  it("seeds tables and supports CRUD", () => {
    const db = new MockDb({ storage: null, seed });
    const t = db.table<Thing>("things");
    expect(t.all().map((r) => r.id)).toEqual(["a", "b"]);
    t.insert({ id: "c", name: "C" });
    expect(t.update("c", { name: "See" })?.name).toBe("See");
    expect(t.update("zzz", { name: "x" })).toBeUndefined();
    expect(t.remove("a")).toBe(true);
    expect(t.removeWhere((r) => r.id === "b")).toBe(1);
    expect(t.all()).toEqual([{ id: "c", name: "See" }]);
  });

  it("persists to storage and loads it back", () => {
    vi.useFakeTimers();
    const storage = memoryStorage();
    const db = new MockDb({ storage, seed, key: "k" });
    db.table<Thing>("things").insert({ id: "z" });
    expect(storage.data.has("k")).toBe(false); // debounced
    vi.runAllTimers();
    expect(storage.data.has("k")).toBe(true);

    const again = new MockDb({ storage, seed, key: "k" });
    expect(again.table<Thing>("things").get("z")).toEqual({ id: "z" });
  });

  it("reset drops edits and reseeds", () => {
    const storage = memoryStorage();
    const db = new MockDb({ storage, seed, key: "k" });
    db.table<Thing>("things").remove("a");
    db.table<Thing>("things").insert({ id: "new" });
    db.reset();
    expect(
      db
        .table<Thing>("things")
        .all()
        .map((r) => r.id),
    ).toEqual(["a", "b"]);
    const reloaded = new MockDb({ storage, seed, key: "k" });
    expect(reloaded.table<Thing>("things").get("new")).toBeUndefined();
  });

  it("ignores corrupt or old storage", () => {
    const storage = memoryStorage();
    storage.setItem("k", "{not json");
    expect(new MockDb({ storage, seed, key: "k" }).table("things").all()).toHaveLength(2);
    storage.setItem("k", JSON.stringify({ v: 999, data: {} }));
    expect(new MockDb({ storage, seed, key: "k" }).table("things").all()).toHaveLength(2);
    // State saved under the version before this one (rows without today's fields) is dropped for the seed.
    storage.setItem("k", JSON.stringify({ v: 1, data: { things: [{ id: "old", name: "Old" }] } }));
    const dropped = new MockDb({ storage, seed, key: "k" });
    expect(dropped.table<Thing>("things").get("old")).toBeUndefined();
    expect(dropped.table("things").all()).toHaveLength(2);
  });
});
