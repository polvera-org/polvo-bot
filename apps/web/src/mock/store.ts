/**
 * In-memory store for the mock server: named tables of rows keyed by `id`, seeded from
 * `fixtures/`, persisted to localStorage so demo edits survive a reload. `reset()` reseeds.
 */

export interface Row {
  id: string;
}

export type Seed = Record<string, Row[]>;

/**
 * Bumped when a stored row's shape changes, so state saved before it is dropped for the seed.
 * 2: the GitHub connection has `loopMissing` (issue #57); a saved one without it broke Settings.
 */
const STORAGE_VERSION = 2;

export interface MockDbOptions {
  /** Where to persist; null keeps everything in memory (tests). */
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  key?: string;
  seed: () => Seed;
  /** Delay before writing to storage, so a burst of streamed events is one write. */
  saveDelayMs?: number;
}

export class Table<T extends Row> {
  constructor(
    private readonly rows: Map<string, Row>,
    private readonly changed: () => void,
  ) {}

  all(): T[] {
    return [...this.rows.values()] as T[];
  }

  where(pred: (row: T) => boolean): T[] {
    return this.all().filter(pred);
  }

  find(pred: (row: T) => boolean): T | undefined {
    return this.all().find(pred);
  }

  get(id: string): T | undefined {
    return this.rows.get(id) as T | undefined;
  }

  insert(row: T): T {
    this.rows.set(row.id, row);
    this.changed();
    return row;
  }

  update(id: string, patch: Partial<T>): T | undefined {
    const prev = this.get(id);
    if (!prev) return undefined;
    const next = { ...prev, ...patch, id };
    this.rows.set(id, next);
    this.changed();
    return next;
  }

  remove(id: string): boolean {
    const had = this.rows.delete(id);
    if (had) this.changed();
    return had;
  }

  removeWhere(pred: (row: T) => boolean): number {
    let n = 0;
    for (const row of this.all()) if (pred(row) && this.rows.delete(row.id)) n += 1;
    if (n > 0) this.changed();
    return n;
  }
}

export class MockDb {
  private tables = new Map<string, Map<string, Row>>();
  private readonly storage: MockDbOptions["storage"];
  private readonly key: string;
  private readonly seedFn: () => Seed;
  private readonly saveDelay: number;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: MockDbOptions) {
    this.storage = opts.storage ?? null;
    this.key = opts.key ?? "polvo.mock.v1";
    this.seedFn = opts.seed;
    this.saveDelay = opts.saveDelayMs ?? 50;
    if (!this.load()) this.fill(this.seedFn());
  }

  table<T extends Row>(name: string): Table<T> {
    let rows = this.tables.get(name);
    if (!rows) {
      rows = new Map();
      this.tables.set(name, rows);
    }
    return new Table<T>(rows, () => this.scheduleSave());
  }

  /** Back to the fixtures, dropping everything the session changed. */
  reset(): void {
    this.tables = new Map();
    this.fill(this.seedFn());
    this.flush();
  }

  /** Write pending changes now. */
  flush(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (!this.storage) return;
    const data: Seed = {};
    for (const [name, rows] of this.tables) data[name] = [...rows.values()];
    try {
      this.storage.setItem(this.key, JSON.stringify({ v: STORAGE_VERSION, data }));
    } catch {
      /* quota or storage unavailable: memory only */
    }
  }

  /** Plain copy of every table (tests, debugging). */
  snapshot(): Seed {
    const out: Seed = {};
    for (const [name, rows] of this.tables) out[name] = [...rows.values()];
    return out;
  }

  private fill(seed: Seed): void {
    for (const [name, rows] of Object.entries(seed)) {
      const table = this.tables.get(name) ?? new Map<string, Row>();
      for (const row of rows) table.set(row.id, row);
      this.tables.set(name, table);
    }
  }

  private load(): boolean {
    if (!this.storage) return false;
    try {
      const raw = this.storage.getItem(this.key);
      if (!raw) return false;
      const parsed = JSON.parse(raw) as { v?: number; data?: Seed };
      if (parsed.v !== STORAGE_VERSION || !parsed.data) return false;
      this.fill(parsed.data);
      return true;
    } catch {
      return false;
    }
  }

  private scheduleSave(): void {
    if (!this.storage || this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.flush(), this.saveDelay);
  }
}
