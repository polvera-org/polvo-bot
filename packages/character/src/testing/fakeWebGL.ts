/*
 * A stand-in for WebGL in a DOM that has none (jsdom), so a GL style can run `styleConformance`
 * with its context checks real. `installFakeWebGL()` makes `canvas.getContext("webgl")` return a
 * fake context that accepts every call, keeps what a frame depends on (each buffer's contents,
 * each uniform's last value), and can be lost through `WEBGL_lose_context`. A canvas with a fake
 * context answers `toDataURL()` with a digest of its last frame, so two frames that would draw
 * the same pixels give the same URL, different ones a different URL, and a frame drawn with a NaN
 * or Infinity uniform says so in its URL. It draws no pixels: it cannot say what a frame looks
 * like, only that it is the same as another, or not. `getContext("2d")` returns null.
 */

const GL_IDS = new Set(["webgl", "webgl2", "experimental-webgl"]);

/** FNV-1a over a string. */
function hashText(text: string, h = 0x811c9dc5): number {
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

/** FNV-1a over the bytes of a buffer source. */
function hashBytes(data: unknown, h = 0x811c9dc5): number {
  if (!ArrayBuffer.isView(data) && !(data instanceof ArrayBuffer)) return hashText(String(data), h);
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i]!, 0x01000193);
  return h >>> 0;
}

/** A uniform's values as text: numbers and arrays, the transpose flag of a matrix left out. */
function valuesText(args: unknown[]): string {
  return args
    .filter((a) => typeof a !== "boolean")
    .map((a) =>
      ArrayBuffer.isView(a) || Array.isArray(a)
        ? Array.from(a as ArrayLike<number>).join(",")
        : String(a),
    )
    .join(";");
}

interface Named {
  id: number;
  name?: string;
}

class FakeContext {
  lost = false;
  readonly canvas: HTMLCanvasElement;
  /** The digest of the last frame: every draw since the last clear. */
  picture = "";
  private next = 1;
  private readonly constants = new Map<string, number>();
  /** Per buffer: what was written at each offset (`bufferData` is offset -1, the whole buffer). */
  private readonly buffers = new Map<number, Map<number, number>>();
  private readonly bound = new Map<number, number>();
  /** Per program: each uniform's last value. */
  private readonly uniforms = new Map<number, Map<string, string>>();
  /** Per attribute index: the buffer `vertexAttribPointer` wired to it. */
  private readonly attribs = new Map<number, number>();
  private program = 0;
  private draws: number[] = [];
  private broken = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  /** A GL enum (`gl.TRIANGLES`): a stable number per name. */
  constant(name: string): number {
    let v = this.constants.get(name);
    if (v === undefined) {
      v = 0x1000 + this.constants.size;
      this.constants.set(name, v);
    }
    return v;
  }

  private object(name?: string): Named {
    return { id: this.next++, name };
  }

  isContextLost() {
    return this.lost;
  }
  getExtension(name: string) {
    if (name === "WEBGL_lose_context")
      return {
        loseContext: () => {
          this.lost = true;
        },
        restoreContext: () => undefined,
      };
    return {};
  }
  createProgram() {
    return this.object();
  }
  createShader() {
    return this.object();
  }
  createBuffer() {
    return this.object();
  }
  createFramebuffer() {
    return this.object();
  }
  createTexture() {
    return this.object();
  }
  createRenderbuffer() {
    return this.object();
  }
  getShaderParameter() {
    return true;
  }
  getProgramParameter() {
    return true;
  }
  getShaderInfoLog() {
    return "";
  }
  getProgramInfoLog() {
    return "";
  }
  getUniformLocation(program: Named, name: string): Named {
    return { id: program.id, name };
  }
  getAttribLocation(_program: Named, name: string) {
    return hashText(name) % 16;
  }
  useProgram(program: Named | null) {
    this.program = program ? program.id : 0;
  }
  vertexAttribPointer(index: number) {
    this.attribs.set(index, this.bound.get(this.constant("ARRAY_BUFFER")) ?? 0);
  }
  bindBuffer(target: number, buffer: Named | null) {
    this.bound.set(target, buffer ? buffer.id : 0);
  }
  bufferData(target: number, data: unknown) {
    this.buffers.set(this.bound.get(target) ?? 0, new Map([[-1, hashBytes(data)]]));
  }
  /** Keyed by offset, not chained: the same contents written again digest the same. */
  bufferSubData(target: number, offset: number, data: unknown) {
    const id = this.bound.get(target) ?? 0;
    const parts = this.buffers.get(id) ?? new Map<number, number>();
    parts.set(offset, hashBytes(data));
    this.buffers.set(id, parts);
  }
  private bufferText(id: number): string {
    const parts = this.buffers.get(id);
    if (!parts) return "";
    return [...parts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([offset, h]) => `${offset}=${h}`)
      .join(",");
  }
  /** Any `uniform*` call: the location's last value. */
  uniform(location: Named | null, args: unknown[]) {
    if (!location) return;
    const text = valuesText(args);
    if (/NaN|Infinity/.test(text)) this.broken = true;
    const own = this.uniforms.get(location.id) ?? new Map<string, string>();
    own.set(location.name ?? "", text);
    this.uniforms.set(location.id, own);
  }
  clear() {
    this.draws = [];
    this.broken = false;
  }
  /**
   * A draw depends on the program in use, its uniforms, the buffers wired to attributes and the
   * index buffer: nothing another program set, nor a buffer merely bound last.
   */
  private draw(args: unknown[]) {
    let h = hashText(`${this.program}|${valuesText(args)}`);
    const own = this.uniforms.get(this.program) ?? new Map<string, string>();
    for (const key of [...own.keys()].sort()) h = hashText(`${key}=${own.get(key)}`, h);
    const used = new Set([
      ...this.attribs.values(),
      this.bound.get(this.constant("ELEMENT_ARRAY_BUFFER")) ?? 0,
    ]);
    for (const id of [...used].sort((a, b) => a - b))
      h = hashText(`${id}:${this.bufferText(id)}`, h);
    this.draws.push(h);
    this.picture = this.draws.map((d) => d.toString(36)).join(".") + (this.broken ? ";NaN" : "");
  }
  drawElements(...args: unknown[]) {
    this.draw(args);
  }
  drawArrays(...args: unknown[]) {
    this.draw(args);
  }
}

/** The fake as a WebGL context: unknown methods do nothing, upper-case names are enums. */
function asContext(fake: FakeContext): WebGLRenderingContext {
  return new Proxy(fake, {
    get(target, prop, receiver) {
      if (typeof prop !== "string") return Reflect.get(target, prop, receiver) as unknown;
      if (prop in target) {
        const value = Reflect.get(target, prop, receiver) as unknown;
        return typeof value === "function"
          ? (value as (...a: unknown[]) => unknown).bind(target)
          : value;
      }
      if (/^[A-Z0-9_]+$/.test(prop)) return target.constant(prop);
      if (prop.startsWith("uniform"))
        return (location: Named | null, ...args: unknown[]) => target.uniform(location, args);
      return () => undefined;
    },
  }) as unknown as WebGLRenderingContext;
}

/**
 * Give every canvas a fake WebGL context until the returned function is called. Install it before
 * `styleConformance` runs (in `beforeAll`), so the suite's own context counting wraps it.
 */
export function installFakeWebGL(): () => void {
  if (typeof HTMLCanvasElement === "undefined") return () => undefined;
  const proto = HTMLCanvasElement.prototype;
  const realGetContext = Reflect.get(proto, "getContext") as (
    this: HTMLCanvasElement,
    id: string,
    o?: unknown,
  ) => unknown;
  const realToDataURL = Reflect.get(proto, "toDataURL") as (
    this: HTMLCanvasElement,
    ...a: unknown[]
  ) => string;
  const fakes = new WeakMap<HTMLCanvasElement, { fake: FakeContext; gl: WebGLRenderingContext }>();
  Reflect.set(proto, "getContext", function (this: HTMLCanvasElement, id: string, o?: unknown) {
    if (id === "2d") return null;
    if (!GL_IDS.has(id)) return realGetContext.call(this, id, o);
    let entry = fakes.get(this);
    if (!entry) {
      const fake = new FakeContext(this);
      entry = { fake, gl: asContext(fake) };
      fakes.set(this, entry);
    }
    return entry.gl;
  });
  Reflect.set(proto, "toDataURL", function (this: HTMLCanvasElement, ...args: unknown[]) {
    const entry = fakes.get(this);
    if (!entry) return realToDataURL.apply(this, args);
    return `data:image/x-fake-webgl,${entry.fake.picture || "blank"}`;
  });
  return () => {
    Reflect.set(proto, "getContext", realGetContext);
    Reflect.set(proto, "toDataURL", realToDataURL);
  };
}
