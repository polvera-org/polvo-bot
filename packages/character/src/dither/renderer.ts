/*
 * Draws one `dither` character on a canvas with raw WebGL (no dependency), ported from the
 * spike's engine: the lit figure into a small target, then the 1-bit dither over it in the
 * character's two colours. It owns the face's motion (breathing, blinks, glances, the head's
 * drift, the mouth from a voice level) but no clock: the style calls `draw(dt)` from its frame
 * loop, or with 0 for a still picture. Throws when the canvas has no WebGL.
 */
import type { Rgb } from "./colours.js";
import { buildControls, resolveValues, type Values } from "./controls.js";
import { POSES, type Pose, type ShapeName } from "./expressions.js";
import { FA, HA, buildGeometry, createGeometry, headNormals, addTarget } from "./geometry.js";
import { ss } from "./hair.js";
import { prepareMesh, type DitherMesh } from "./mesh.js";
import { POST_FS, POST_VS, SCENE_FS, SCENE_VS } from "./shaders.js";

/** Where the camera sits, in head units: the figure from collar to crown is about 4.6. */
export interface Framing {
  height: number;
  lookY: number;
  minWidth: number;
  lookZ: number;
}

/** Head and shoulders, as the spike framed a call. */
export const BUST: Framing = { height: 8.7, lookY: 0.5, minWidth: 7.4, lookZ: 0 };
/** The head, for a small picture. */
export const HEAD: Framing = { height: 6.2, lookY: 1.1, minWidth: 5.6, lookZ: 0 };

export interface RendererOptions {
  /** Offsets the idle timing, so characters on one page do not blink and sway in step. */
  seed: number;
  framing: Framing;
  /** Cut the picture to a disc with a clear outside. */
  round?: boolean;
  /** Overrides the character's own dot size: 1 keeps a small picture readable. */
  dotSize?: number;
  /** Keep the drawing after it is shown, to read it back (a still picture). */
  preserve?: boolean;
}

export interface DitherRenderer {
  /** Replace the character (its values) and its two colours. */
  setLook(values: Values, paper: Rgb, ink: Rgb): void;
  setColours(paper: Rgb, ink: Rgb): void;
  /** Ease into a pose, 0 (none) to 1. */
  pose(pose: Pose, amount: number): void;
  /** The voice's loudness, 0 to 1. */
  setLevel(level: number): void;
  /** Calm: no idle motion, and every eased value lands at once (a still frame). */
  setCalm(on: boolean): void;
  /** Size of the drawing in CSS pixels, and the device pixel ratio. */
  resize(width: number, height: number, dpr: number): void;
  /** Advance `dt` seconds and draw. */
  draw(dt: number): void;
  /** The browser took the GL context away (too many on the page, a GPU reset). */
  lost(): boolean;
  /** Delete everything on the GPU and lose the context. */
  destroy(): void;
}

const FOV = 24;

const hsh = (n: number) => {
  const x = Math.sin(n * 127.1) * 43758.5453;
  return x - Math.floor(x);
};
const noise = (t: number, seed: number) => {
  const i = Math.floor(t),
    f = t - i,
    u = f * f * (3 - 2 * f);
  return (hsh(i + seed * 57.3) * (1 - u) + hsh(i + 1 + seed * 57.3) * u) * 2 - 1;
};
const easeOver = (from: number, to: number, rate: number, dt: number) =>
  from + (to - from) * (1 - Math.exp(-dt * rate));
const mulberry = (seed: number) => () => {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

const SCENE_UNIFORMS = [
  "uMVP",
  "uRot",
  "uLight",
  "uEye",
  "uHA",
  "uHE",
  "uFA",
  "uFE",
  "uFade",
  "uSpeckle",
  "uStubble",
  "uContrast",
  "uRim",
  "uLipDark",
  "uLipSoft",
  "uIris",
  "uEyeWhite",
  "uLash",
  "uBrow",
  "uBrow2",
  "uBrowAnim",
  "uHead",
  "uPivot",
  "uBreath",
  "uHairLight",
  "uStrand",
] as const;
const POST_UNIFORMS = [
  "uScene",
  "uGrid",
  "uCell",
  "uT",
  "uLevel",
  "uEnergy",
  "uCollar",
  "uGain",
  "uGrain",
  "uFray",
  "uSpeech",
  "uTears",
  "uPaper",
  "uInk",
  "uRound",
  "uSize",
] as const;

function program(gl: WebGLRenderingContext, vs: string, fs: string): WebGLProgram {
  const pr = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(s) ?? "shader failed to compile");
    gl.attachShader(pr, s);
    gl.deleteShader(s);
  }
  gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(pr) ?? "program failed to link");
  return pr;
}

function uniforms<K extends string>(
  gl: WebGLRenderingContext,
  pr: WebGLProgram,
  names: readonly K[],
) {
  return Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(pr, n)])) as Record<
    K,
    WebGLUniformLocation | null
  >;
}

/** The face's moving parts, eased each frame toward what the pose, the voice and the clock ask. */
function createMotion(seed: number) {
  return {
    rand: mulberry(0x0721 + seed * 977),
    T: seed * 13.1,
    breathPh: seed * 1.7,
    breathV: 0,
    level: 0,
    energy: 0,
    extLevel: 0,
    extPrev: 0,
    vis: { wide: 0, round: 0, press: 0, flash: 0 },
    mth: { wide: 0, round: 0, press: 0, flash: 0 },
    blink: { t: 0.5, next: 1.5 + (seed % 3), lid: 0 },
    gz: { yaw: 0, pitch: 0, ty: 0, tp: 0, next: 1 + (seed % 2), away: false },
    head: { y: 0, p: 0, r: 0, follow: 0 },
    emoDef: POSES.neutral as Pose,
    emoAmt: 0,
    emo: {
      shapes: {} as Record<string, number>,
      head: [0, 0, 0],
      gaze: [0, 0],
      knit: 0,
      hold: 0,
      blink: 1,
    },
  };
}

// eslint-disable-next-line max-lines-per-function -- the spike's engine: one closure over the GL state
export function createDitherRenderer(
  canvas: HTMLCanvasElement,
  mesh: DitherMesh,
  opts: RendererOptions,
): DitherRenderer {
  const ctx = canvas.getContext("webgl", {
    antialias: false,
    alpha: true,
    premultipliedAlpha: true,
    preserveDrawingBuffer: opts.preserve ?? false,
  });
  if (!ctx) throw new Error("WebGL is not available");
  const gl: WebGLRenderingContext = ctx;

  // ---------- data ----------
  const prep = prepareMesh(mesh),
    { N, EXPR } = prep;
  const controls = buildControls(mesh);
  let val: Values = resolveValues(controls, undefined);
  const p = (k: string) => val["p:" + k] ?? 0;
  let PAPER: Rgb = [1, 1, 1],
    INK: Rgb = [0, 0, 0];
  const geo = createGeometry(prep);
  let dirty = true;

  // ---------- programs and buffers ----------
  const scene = program(gl, SCENE_VS, SCENE_FS),
    post = program(gl, POST_VS, POST_FS);
  const uS = uniforms(gl, scene, SCENE_UNIFORMS),
    uP = uniforms(gl, post, POST_UNIFORMS);
  const aS = {
    pos: gl.getAttribLocation(scene, "aPos"),
    nor: gl.getAttribLocation(scene, "aNor"),
    att: gl.getAttribLocation(scene, "aAtt"),
  };
  const aQ = gl.getAttribLocation(post, "aPos");
  gl.getExtension("OES_element_index_uint");
  const bPos = gl.createBuffer(),
    bNor = gl.createBuffer(),
    bAtt = gl.createBuffer(),
    bIdx = gl.createBuffer(),
    bQuad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, bQuad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

  function upload() {
    buildGeometry(geo, val);
    const vi = geo.vertexCount;
    gl.bindBuffer(gl.ARRAY_BUFFER, bPos);
    gl.bufferData(gl.ARRAY_BUFFER, geo.pos.subarray(0, vi * 3), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, bNor);
    gl.bufferData(gl.ARRAY_BUFFER, geo.nor.subarray(0, vi * 3), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, bAtt);
    gl.bufferData(gl.ARRAY_BUFFER, geo.att.subarray(0, vi * 4), gl.DYNAMIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.idx.subarray(0, geo.indexCount), gl.DYNAMIC_DRAW);
  }

  // ---------- the low-resolution scene target ----------
  const fbo = gl.createFramebuffer(),
    tex = gl.createTexture(),
    depth = gl.createRenderbuffer();
  let W = 0,
    H = 0,
    gw = 0,
    gh = 0,
    cell = 2,
    cssW = 2,
    cssH = 2,
    ratio = 1,
    sized = false;
  function size() {
    W = canvas.width = Math.max(2, Math.round(cssW * ratio));
    H = canvas.height = Math.max(2, Math.round(cssH * ratio));
    // small pictures get finer dots, so a face still reads at 150 px
    const fit = Math.min(1, Math.max(0.5, Math.min(W, H) / ratio / 300));
    cell = Math.max(1, Math.round((opts.dotSize ?? p("cell")) * ratio * fit));
    gw = Math.ceil(W / cell);
    gh = Math.ceil(H / cell);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gw, gh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.NEAREST],
      [gl.TEXTURE_MAG_FILTER, gl.NEAREST],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ] as const)
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, gw, gh);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
  }

  // ---------- motion ----------
  const mo = createMotion(opts.seed);
  let calm = false;
  const ease = (from: number, to: number, rate: number, dt: number) =>
    calm ? to : easeOver(from, to, rate, dt);
  const headM = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    browAnim = new Float32Array(4);
  const w: Record<string, number> = {};
  for (const k in EXPR) {
    w[k] = 0;
    mo.emo.shapes[k] = 0;
  }

  /** A syllable: the mouth leans wide or round; a strong one lifts the brows. */
  function syllable(strength: number) {
    const r = mo.rand();
    mo.vis.press = 0;
    mo.vis.wide = r < 0.3 ? 0.3 + 0.6 * mo.rand() : 0;
    mo.vis.round = r >= 0.3 && r < 0.55 ? 0.3 + 0.7 * mo.rand() : 0;
    if (strength > 0.82 && mo.rand() < 0.3) mo.vis.flash = 1;
  }
  function speech(dt: number) {
    const lv = mo.extLevel;
    if (lv > 0.25 && mo.extPrev <= 0.25) syllable(lv);
    if (lv < 0.06 && mo.extPrev >= 0.06) {
      mo.vis.wide = mo.vis.round = 0;
      mo.vis.press = mo.rand() < 0.35 ? 1 : 0;
    }
    mo.extPrev = lv;
    mo.level = ease(mo.level, lv, 14, dt);
    mo.energy = ease(mo.energy, mo.level, 3, dt);
  }

  /** The pose being held, eased. */
  function holdPose(dt: number) {
    const { emo, emoDef: def, emoAmt: amt } = mo;
    const es = def.shapes as Record<string, number | undefined>;
    for (const k in emo.shapes) emo.shapes[k] = ease(emo.shapes[k]!, (es[k] ?? 0) * amt, 7, dt);
    for (let i = 0; i < 3; i++) emo.head[i] = ease(emo.head[i]!, (def.head?.[i] ?? 0) * amt, 4, dt);
    for (let i = 0; i < 2; i++) emo.gaze[i] = ease(emo.gaze[i]!, (def.gaze?.[i] ?? 0) * amt, 9, dt);
    emo.knit = ease(emo.knit, (def.knit ?? 0) * amt, 7, dt);
    emo.hold = ease(emo.hold, def.gaze ? Math.min(1, amt) : 0, 6, dt);
    emo.blink = ease(emo.blink, 1 + ((def.blink ?? 1) - 1) * Math.min(1, amt), 4, dt);
  }

  /** Blinks and glances: mostly on you, with a look away now and then. */
  function eyes(dt: number) {
    const { blink, gz } = mo;
    const rate = p("blink") * mo.emo.blink;
    blink.t += dt;
    if (!calm && blink.t > blink.next && rate > 0.05) {
      blink.t = 0;
      blink.next = (mo.rand() < 0.15 ? 0.32 : 1.6 + mo.rand() * 4.4) / rate;
    }
    const bt = blink.t,
      lid = bt < 0.07 ? bt / 0.07 : bt < 0.11 ? 1 : bt < 0.27 ? 1 - (bt - 0.11) / 0.16 : 0;
    blink.lid = lid * lid * (3 - 2 * lid);
    gz.next -= dt;
    if (!calm && gz.next <= 0) {
      const awayNow = !gz.away && mo.rand() < (mo.energy > 0.05 ? 0.22 : 0.4);
      if (awayNow) {
        gz.ty = (mo.rand() < 0.5 ? -1 : 1) * (0.07 + mo.rand() * 0.22);
        gz.tp = -0.12 + mo.rand() * 0.2;
        gz.next = 0.4 + mo.rand() * 1.1;
        if (Math.abs(gz.ty) > 0.16 && mo.rand() < 0.6) blink.t = 0;
      } else {
        gz.ty = (mo.rand() - 0.5) * 0.03;
        gz.tp = (mo.rand() - 0.5) * 0.02;
        gz.next = 0.9 + mo.rand() * 3;
      }
      gz.away = awayNow;
    }
    gz.yaw = ease(gz.yaw, gz.ty, 38, dt);
    gz.pitch = ease(gz.pitch, gz.tp, 38, dt);
  }

  /** The head: slow drift, a follow of the glance, a nod with the voice, the pose's attitude. */
  function headTurn(dt: number, b: number) {
    const { head, gz, emo } = mo,
      t = mo.T;
    const glance = 1 - emo.hold,
      sw = calm ? 0 : p("sway");
    head.follow = ease(head.follow, gz.ty * glance, 2.2, dt);
    const hy =
      sw * (noise(t * 0.13, 2) + 0.35 * noise(t * 0.41, 3)) +
      head.follow * 0.35 * p("gaze") * Math.min(1, sw * 20) +
      emo.head[0]!;
    const hp =
      sw * 0.45 * (noise(t * 0.11, 4) + 0.3 * noise(t * 0.47, 5)) +
      ((mo.level - mo.energy) * 0.035 * p("mouth") - b * 0.006 * p("breath") + emo.head[1]!);
    const hr = sw * 0.35 * noise(t * 0.09, 6) + emo.head[2]!;
    head.y = ease(head.y, hy, 6, dt);
    head.p = ease(head.p, hp, 6, dt);
    head.r = ease(head.r, hr, 6, dt);
    const cy = Math.cos(head.y),
      sy = Math.sin(head.y),
      cx = Math.cos(head.p),
      sx = Math.sin(head.p),
      cz = Math.cos(head.r),
      sz = Math.sin(head.r);
    // Ry * Rx * Rz, column-major; positive yaw turns the face to +x, positive pitch nods down
    headM.set([
      cy * cz + sy * sx * sz,
      cx * sz,
      -sy * cz + cy * sx * sz,
      -cy * sz + sy * sx * cz,
      cx * cz,
      sy * sz + cy * sx * cz,
      sy * cx,
      -sx,
      cy * cx,
    ]);
  }

  /** Shape weights for this frame: mouth, brows, lids, nostrils, and the pose over them. */
  function weights(dt: number, b: number, eyePitch: number) {
    const { mth, vis, emo } = mo,
      t = mo.T;
    const ex = calm ? 0 : p("expr"),
      m = p("mouth");
    mth.wide = ease(mth.wide, vis.wide, 16, dt);
    mth.round = ease(mth.round, vis.round, 16, dt);
    mth.press = ease(mth.press, vis.press, 18, dt);
    mth.flash = ease(mth.flash, vis.flash, 12, dt);
    vis.flash *= Math.exp(-dt * 5);
    const lv = Math.pow(Math.min(1, mo.level), 0.8);
    const smile = p("smile") + ex * (0.05 + 0.05 * noise(t * 0.07, 7)) + 0.05 * mo.energy * m;
    for (const k in w) w[k] = 0;
    w.open = lv * (0.2 - 0.08 * mth.round) * m;
    w.part = lv * 0.9 * m;
    w.evert = lv * 0.25 * mth.round * m;
    w.retract = lv * 0.7 * mth.wide * m;
    w.purse = lv * 0.55 * mth.round * m;
    w.protrude = lv * 0.45 * mth.round * m;
    w.compress = mth.press * 0.5 * (1 - lv) * Math.min(1, mo.energy * 4) * m;
    w.smile = smile + lv * 0.25 * mth.wide * m;
    w.slit = smile * 0.8;
    const bl = noise(t * 0.17, 8),
      br = bl * 0.7 + 0.3 * noise(t * 0.17, 9),
      up = mth.flash * 0.7 * m;
    w.browUpL = (Math.max(0, bl) * 0.35 + up) * ex;
    w.browUpR = (Math.max(0, br) * 0.35 + up * 0.8) * ex;
    w.browDownL = Math.max(0, -bl) * 0.2 * ex;
    w.browDownR = Math.max(0, -br) * 0.2 * ex;
    w.browInL = w.browInR = Math.max(0, noise(t * 0.05, 10)) * 0.25 * ex;
    const lidDown = Math.max(0, -eyePitch) * 1.4,
      lidUp = Math.max(0, eyePitch) * 1.2;
    w.blinkL = w.blinkR = mo.blink.lid + lidDown;
    w.wide = lidUp + up * 0.4;
    w.nostril = b * 0.6 * p("breath");
    for (const k in emo.shapes) w[k] = (w[k] ?? 0) + emo.shapes[k]!;
    const W = (k: ShapeName) => w[k] ?? 0;
    w.blinkL = Math.min(1, W("blinkL"));
    w.blinkR = Math.min(1, W("blinkR"));
    w.wide = Math.min(1, W("wide"));
    const knit = emo.knit * 0.1;
    browAnim[0] = W("browUpL") * 0.095 - W("browDownL") * 0.12;
    browAnim[1] = W("browUpR") * 0.095 - W("browDownR") * 0.12;
    browAnim[2] = W("browInL") * 0.09 + knit;
    browAnim[3] = W("browInR") * 0.09 + knit;
  }

  /** The head posed: rest shape, then the shapes, then the eyeballs turned, then fresh normals. */
  function poseHead(eyeYaw: number, eyePitch: number) {
    const { pos, rest } = geo;
    pos.set(rest);
    for (const k in w) if (Math.abs(w[k]!) > 1e-4) addTarget(pos, EXPR[k], w[k]!);
    const cy = Math.cos(eyeYaw),
      sy = Math.sin(eyeYaw),
      cx = Math.cos(eyePitch),
      sx = Math.sin(eyePitch);
    for (let s = 0; s < 2; s++) {
      const c = geo.eyeC[s]!;
      for (const i of geo.eyeV[s]!) {
        const x = pos[i * 3]! - c[0]!,
          y = pos[i * 3 + 1]! - c[1]!,
          z = pos[i * 3 + 2]! - c[2]!,
          x1 = x * cy + z * sy,
          z1 = -x * sy + z * cy;
        pos[i * 3] = c[0]! + x1;
        pos[i * 3 + 1] = c[1]! + y * cx + z1 * sx;
        pos[i * 3 + 2] = c[2]! - y * sx + z1 * cx;
      }
    }
    headNormals(geo, geo.nor);
    gl.bindBuffer(gl.ARRAY_BUFFER, bPos);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, pos.subarray(0, N * 3));
    gl.bindBuffer(gl.ARRAY_BUFFER, bNor);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, geo.nor.subarray(0, N * 3));
  }

  /** Everything that moves, layered on the rest pose: it never changes the character itself. */
  function animate(dt: number) {
    holdPose(dt);
    mo.breathPh += dt * (1.4 + 0.5 * mo.energy + 0.12 * noise(mo.T * 0.1, 1));
    const b = calm ? 0 : 0.5 - 0.5 * Math.cos(mo.breathPh);
    mo.breathV = b * p("breath");
    eyes(dt);
    headTurn(dt, b);
    const glance = 1 - mo.emo.hold,
      g = p("gaze") * glance,
      turn = mo.head.y,
      contact = 1 - ss(0.45, 0.85, Math.abs(turn));
    const eyeYaw = mo.gz.yaw * g + mo.emo.gaze[0]! - turn * contact,
      eyePitch = mo.gz.pitch * g + mo.emo.gaze[1]! + mo.head.p * contact;
    weights(dt, b, eyePitch);
    poseHead(eyeYaw, eyePitch);
  }

  // ---------- a frame ----------
  function render() {
    const yaw = 0,
      pitch = 0;
    const ca = Math.cos(yaw),
      sa = Math.sin(yaw),
      cp = Math.cos(pitch),
      sp = Math.sin(pitch);
    const R = [ca, sp * sa, -cp * sa, 0, cp, sp, sa, -sp * ca, cp * ca];
    const fr = opts.framing,
      aspect = gw / gh,
      viewH = Math.max(fr.height, fr.minWidth / aspect),
      LOOK = [0, fr.lookY, fr.lookZ];
    const f = 1 / Math.tan((FOV * Math.PI) / 360),
      dist = (viewH / 2) * f,
      near = Math.max(0.5, dist - 12),
      far = dist + 12;
    const r = (i: number) => R[i]!,
      L = (i: number) => LOOK[i]!;
    const tx = -(r(0) * L(0) + r(3) * L(1) + r(6) * L(2)),
      ty = -(r(1) * L(0) + r(4) * L(1) + r(7) * L(2));
    const tz = -(r(2) * L(0) + r(5) * L(1) + r(8) * L(2)) - dist;
    const A_ = (far + near) / (near - far),
      B_ = (2 * far * near) / (near - far),
      fx = f / aspect;
    const M = [
      fx * r(0),
      f * r(1),
      A_ * r(2),
      -r(2),
      fx * r(3),
      f * r(4),
      A_ * r(5),
      -r(5),
      fx * r(6),
      f * r(7),
      A_ * r(8),
      -r(8),
      fx * tx,
      f * ty,
      A_ * tz + B_,
      -tz,
    ];
    const m = (i: number) => M[i]!;
    const projY = (x: number, y: number, z: number) =>
      ((m(1) * x + m(5) * y + m(9) * z + m(13)) / (m(3) * x + m(7) * y + m(11) * z + m(15))) *
        0.5 *
        gh +
      0.5 * gh;

    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.viewport(0, 0, gw, gh);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(scene);
    gl.uniformMatrix4fv(uS.uMVP, false, M);
    gl.uniformMatrix3fv(uS.uRot, false, R);
    gl.uniformMatrix3fv(uS.uHead, false, headM);
    gl.uniform3f(uS.uPivot, 0, -0.3, -0.25);
    gl.uniform1f(uS.uBreath, mo.breathV);
    gl.uniform4fv(uS.uBrowAnim, browAnim);
    const la = (p("lightAz") * Math.PI) / 180,
      le = (p("lightEl") * Math.PI) / 180;
    gl.uniform3f(uS.uLight, Math.sin(la) * Math.cos(le), Math.sin(le), Math.cos(la) * Math.cos(le));
    gl.uniform3fv(uS.uEye, geo.eye);
    gl.uniform1fv(uS.uHA, HA);
    gl.uniform1fv(uS.uHE, geo.HE);
    gl.uniform1fv(uS.uFA, FA);
    gl.uniform1fv(uS.uFE, geo.FE);
    gl.uniform1f(uS.uFade, p("fade"));
    gl.uniform1f(uS.uSpeckle, p("speckle"));
    gl.uniform1f(uS.uStubble, p("stubble"));
    gl.uniform1f(uS.uContrast, p("contrast"));
    gl.uniform1f(uS.uRim, p("rim"));
    gl.uniform1f(uS.uLipDark, p("lipDark"));
    gl.uniform1f(uS.uLipSoft, p("lipSoft"));
    gl.uniform1f(uS.uIris, (1 - p("iris") * 0.36) * 0.9999);
    gl.uniform1f(uS.uEyeWhite, p("eyeWhite"));
    gl.uniform1f(uS.uLash, p("lashes"));
    gl.uniform1f(uS.uHairLight, p("hairLight"));
    gl.uniform1f(uS.uStrand, p("strand"));
    gl.uniform4f(uS.uBrow, p("browThick"), p("browLength"), p("browHeight"), p("browArch"));
    gl.uniform2f(uS.uBrow2, p("browTilt"), p("browDark"));
    gl.bindBuffer(gl.ARRAY_BUFFER, bPos);
    gl.enableVertexAttribArray(aS.pos);
    gl.vertexAttribPointer(aS.pos, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, bNor);
    gl.enableVertexAttribArray(aS.nor);
    gl.vertexAttribPointer(aS.nor, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, bAtt);
    gl.enableVertexAttribArray(aS.att);
    gl.vertexAttribPointer(aS.att, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bIdx);
    gl.drawElements(gl.TRIANGLES, geo.indexCount, gl.UNSIGNED_INT, 0);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(post);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(uP.uScene, 0);
    gl.uniform2f(uP.uGrid, gw, gh);
    gl.uniform1f(uP.uCell, cell);
    gl.uniform1f(uP.uT, mo.T);
    gl.uniform1f(uP.uLevel, mo.level);
    gl.uniform1f(uP.uEnergy, mo.energy);
    gl.uniform1f(uP.uCollar, projY(0, -0.65 + p("collarHeight") + mo.breathV * 0.02, 0));
    gl.uniform1f(uP.uGain, p("gain"));
    gl.uniform1f(uP.uGrain, p("grain"));
    gl.uniform1f(uP.uFray, p("fray"));
    gl.uniform1f(uP.uSpeech, p("speech"));
    gl.uniform1f(uP.uTears, p("tears"));
    gl.uniform3fv(uP.uPaper, PAPER);
    gl.uniform3fv(uP.uInk, INK);
    gl.uniform1f(uP.uRound, opts.round ? 1 : 0);
    gl.uniform2f(uP.uSize, W, H);
    gl.bindBuffer(gl.ARRAY_BUFFER, bQuad);
    gl.enableVertexAttribArray(aQ);
    gl.vertexAttribPointer(aQ, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  let alive = true;
  return {
    setLook(values, paper, ink) {
      val = resolveValues(controls, values);
      PAPER = paper;
      INK = ink;
      dirty = true;
      sized = false;
    },
    setColours(paper, ink) {
      PAPER = paper;
      INK = ink;
    },
    pose(next, amount) {
      mo.emoDef = next;
      mo.emoAmt = Math.max(0, Math.min(1.5, amount));
    },
    setLevel(level) {
      // NaN (or not a number at all) is silence; anything else is clamped to 0..1
      mo.extLevel =
        typeof level === "number" && !Number.isNaN(level) ? Math.max(0, Math.min(1, level)) : 0;
    },
    setCalm(on) {
      if (on === calm) return;
      calm = on;
      // a still face: eyes open and on you
      if (on) {
        mo.blink.t = 0.5;
        mo.gz.ty = mo.gz.tp = 0;
      }
    },
    resize(width, height, dpr) {
      cssW = width;
      cssH = height;
      ratio = dpr;
      sized = false;
    },
    draw(dt) {
      if (!alive) return;
      mo.T += dt;
      speech(dt);
      if (!sized) {
        size();
        sized = true;
      }
      if (dirty) {
        upload();
        dirty = false;
      }
      animate(dt);
      render();
    },
    lost() {
      return gl.isContextLost();
    },
    destroy() {
      if (!alive) return;
      alive = false;
      for (const b of [bPos, bNor, bAtt, bIdx, bQuad]) gl.deleteBuffer(b);
      gl.deleteProgram(scene);
      gl.deleteProgram(post);
      gl.deleteTexture(tex);
      gl.deleteRenderbuffer(depth);
      gl.deleteFramebuffer(fbo);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    },
  };
}
