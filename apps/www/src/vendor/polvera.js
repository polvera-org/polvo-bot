// @ts-check
/*
 * polvera.js : 2D character animation engine for the polvera octopus mascot.
 * Single-file ES module. No imports, no DOM needed in the core: works with any
 * Canvas 2D context (browser, OffscreenCanvas, @napi-rs/canvas, a test stub).
 *
 *  1. TABLES      palette, themes, channels, expressions, emotes, idle acts, visemes
 *  2. UTILS       prng, math
 *  3. RIG         spring channels (every animatable value)
 *  4. SKELETON    arm chains: FK idle pose, FABRIK IK, follow-through
 *  5. SPEECH      text -> viseme timeline
 *  6. CHARACTER   fixed-step sim + layered state machines
 *  7. DRAWING     one-body renderer, face, accessories, props
 *  8. API         createPolvera, renderFrame
 *
 * Coordinates: logical units, origin = floor centre under the character,
 * +x right, +y DOWN (so "up" is negative y). LOGICAL describes the safe box.
 * Time: fixed 1/120 s sim ticks. All randomness is seeded. No Date, no Math.random.
 */

/* ======================================================================== */
/* 1. TABLES (designers: tune these)                                        */
/* ======================================================================== */

export const LOGICAL = {x0: -330, x1: 330, y0: -480, y1: 50}; // safe box, floor centre = (0,0)
export const DT = 1 / 120;
export const LINE = 2.1; // base line width in logical units

export const PALETTE = {cobalt: '#0B4A9E', cream: '#F5EBD3', night: '#0B1C3D', crayon: '#D6402F'};
const KNOCK = 'knock'; // role value: erase to transparent (screenprint knockouts)

/* Ink tables. Values: palette key, '#hex', KNOCK, or '@mid' (mix of line and fill). */
export const THEMES = {
  paper: {
    fill: 'cream', line: 'cobalt', detail: 'cobalt', eye: 'night', eyeHi: 'cream', cavity: 'night', teeth: 'cream', tongue: '@mid', glass: 'night',
    hatFill: 'cobalt', hatLine: 'cobalt', hatBand: 'night', hatDetail: 'cream',
    prop: 'cobalt', propFill: 'cream', paper: 'cream',
  },
  cobalt: {
    fill: 'cobalt', line: 'cream', detail: 'cream', eye: 'cream', eyeHi: 'cobalt', cavity: 'night', teeth: 'cream', tongue: '@mid', glass: 'cream',
    hatFill: 'cream', hatLine: 'night', hatBand: 'cobalt', hatDetail: 'cobalt',
    prop: 'cream', propFill: 'cobalt', paper: 'cobalt',
  },
  solid: {
    fill: 'cobalt', line: 'cobalt', detail: KNOCK, eye: KNOCK, eyeHi: 'cobalt', cavity: KNOCK, teeth: 'cobalt', tongue: 'cobalt', glass: 'night',
    hatFill: 'night', hatLine: 'night', hatBand: 'cobalt', hatDetail: KNOCK,
    prop: 'cobalt', propFill: KNOCK, paper: 'cream',
  },
};

/* Arms, left to right on screen. Numbered outside-in: L1/R1 are the "hands". */
export const ARM_IDS = ['L1', 'L2', 'L3', 'L4', 'R4', 'R3', 'R2', 'R1'];  // 1-2 in front of the body, 3-4 behind it
export const NJ = 24;      // segments per arm (25 joints)
export const NS = 19;      // stem segments solved by IK; the rest is the curl tail
/* right-side definitions, left side is mirrored:
   [rootX, rootY, heading0 deg (0=out, 90=down), bend rad, curl rad, length, phase, layer 0 back/1 front, rootWidth] */
const ARM_DEF = {
  R1: [56, -42, 24, -0.49, -3.85, 285, 0.0, 1, 17],     // front, the main hand: leaves the skirt low and sweeps out
  R2: [22, -52, 74, -1.55, -3.35, 215, 1.3, 1, 15],    // front, inner: comes toward the viewer, short and low
  R3: [8, -78, 36, -0.55, -3.5, 292, 2.4, 0, 18],   // back: leaves the waist, passes behind R1, its tip follows R1's loop a small gap outside
  R4: [0, -56, 46, -1.03, -2.5, 200, 3.5, 0, 15],   // back: shorter, its tip shows between R1 and R2
};

/* Mantle outline, right half from the top down; mirrored for the left. */
const MANTLE_HALF = [
  [0, -256], [27, -253], [49, -240], [64, -217], [71, -189], [69, -161], [61, -136], [55, -115],
  [57, -95], [64, -76], [76, -56], [82, -40], [71, -27], [46, -21], [20, -23], [0, -34],
];
/* Fine-tuning. A tune is a flat {key: number} over these defaults, so a saved correction is just its diff. engine/tuner.html builds its sliders from this table. */
const rowSchema = (id, label) => {
  const d = ARM_DEF[id];
  return {
    [id + '.x']: {min: 0, max: 110, step: 1, def: d[0], group: label, label: 'Closeness to body'},
    [id + '.y']: {min: -170, max: -10, step: 1, def: d[1], group: label, label: 'Height'},
    [id + '.heading']: {min: -70, max: 110, step: 1, def: d[2], group: label, label: 'Leaving angle'},
    [id + '.bend']: {min: -2, max: 1, step: 0.01, def: d[3], group: label, label: 'Bend'},
    [id + '.curl']: {min: -6, max: 3, step: 0.05, def: d[4], group: label, label: 'Tip curl'},
    [id + '.len']: {min: 100, max: 360, step: 1, def: d[5], group: label, label: 'Length'},
    [id + '.width']: {min: 8, max: 26, step: 0.5, def: d[8], group: label, label: 'Root width'},
    [id + '.layer']: {min: 0, max: 1, step: 1, def: d[7], group: label, label: 'In front of body', toggle: true},
  };
};
export const TUNE_SCHEMA = {
  ...rowSchema('R1', 'Row 1'), ...rowSchema('R2', 'Row 2'), ...rowSchema('R3', 'Row 3'), ...rowSchema('R4', 'Row 4'),
  'body.head': {min: 0.7, max: 1.4, step: 0.01, def: 1, group: 'Body', label: 'Head scale'},
  'body.lift': {min: 0, max: 85, step: 1, def: 23, group: 'Body', label: 'Shorten body'},
  'body.skirt': {min: 0.7, max: 1.5, step: 0.01, def: 1.08, group: 'Body', label: 'Skirt width'},
  'face.y': {min: -24, max: 24, step: 1, def: 3, group: 'Body', label: 'Face height'},
  'hat.scale': {min: 0.6, max: 1.5, step: 0.01, def: 1.05, group: 'Hat', label: 'Size'},
  'hat.brim': {min: 0.7, max: 1.6, step: 0.01, def: 1.13, group: 'Hat', label: 'Brim width'},
  'hat.rot': {min: -35, max: 35, step: 0.5, def: -3.5, group: 'Hat', label: 'Rotation'},
  'hat.x': {min: -50, max: 50, step: 1, def: -4, group: 'Hat', label: 'Left, right'},
  'hat.y': {min: -60, max: 60, step: 1, def: 6, group: 'Hat', label: 'Up, down'},
  'blend.backTone': {min: 0, max: 1, step: 0.01, def: 0.55, group: 'Blend', label: 'Back arm tone, ink to page'},
  'blend.backLine': {min: 0, max: 1, step: 1, def: 0, group: 'Blend', label: 'Back arms outlined', toggle: true},
  'blend.rootMerge': {min: 3, max: 12, step: 1, def: 7, group: 'Blend', label: 'Front arm melt into body'},
  'blend.line': {min: 0.5, max: 2.5, step: 0.01, def: 1.23, group: 'Blend', label: 'Line weight'},
  'blend.sway': {min: 0, max: 2, step: 0.01, def: 1.24, group: 'Blend', label: 'Arm sway'},
};
const snapToStep = (v, step) => Number((Math.round(v / step) * step).toFixed(String(step).split('.')[1]?.length || 0)); // toFixed drops float dust and -0, so on-grid values come back exact
export function sanitizeTune(t = {}) { // full tune from a partial one: unknown keys dropped, bad numbers defaulted, the rest clamped and snapped to the slider's step
  const out = {};
  for (const k of Object.keys(TUNE_SCHEMA)) {
    const S = TUNE_SCHEMA[k], v = t && t[k];
    out[k] = typeof v === 'number' && Number.isFinite(v) ? snapToStep(Math.min(S.max, Math.max(S.min, v)), S.step) : S.def;
  }
  return out;
}
const NECK_Y = -150, HEM_Y = -21; // "shorten body" and "skirt width" fade in between these

const FACE_Y = -178;   // eye line (rest space)
const PIVOT_Y = -40;   // body squash/lean pivot

/* Channels: name -> [rest, omega (rad/s), zeta]. Everything animatable lives here. */
export const CHANNELS = {
  // body
  bodyX: [0, 6, 0.8], bodyY: [0, 9, 0.42], squash: [0, 11, 0.4], lean: [0, 7, 0.7], tilt: [0, 7, 0.6], breathAmp: [1, 3, 1],
  // head
  headYaw: [0, 6, 0.85], headPitch: [0, 8, 0.7], headRoll: [0, 8, 0.7],
  // brows / lids / eyes
  browYL: [0, 16, 0.7], browYR: [0, 16, 0.7], browAL: [0, 16, 0.7], browAR: [0, 16, 0.7],
  lidUL: [0, 18, 0.9], lidUR: [0, 18, 0.9], lidLL: [0, 16, 0.85], lidLR: [0, 16, 0.85],
  gazeX: [0, 44, 0.9], gazeY: [0, 44, 0.9], pupil: [0, 20, 1],
  // mouth (expression part)
  mWidth: [1, 22, 0.8], mOpen: [0, 24, 0.75], mSmile: [0.12, 18, 0.7], mAsym: [0, 18, 0.8], mPucker: [0, 24, 0.8], mTongue: [0, 20, 0.7], blush: [0, 10, 1],
  // mouth (speech overlay)
  sOpen: [0, 40, 0.85], sW: [1, 40, 0.85], sPk: [0, 40, 0.85], sTg: [0, 40, 0.85], sSm: [0, 40, 0.85], sFv: [0, 40, 0.85], sPress: [0, 40, 0.85],
  // accessories
  hatTilt: [0, 9, 0.4], hatLift: [0, 15, 0.28], hatOffX: [0, 11, 0.75], hatOffY: [0, 11, 0.75], hatOffR: [0, 11, 0.75],
  glX: [0, 12, 0.5], glY: [0, 12, 0.5], glTilt: [0, 12, 0.5], glPush: [0, 10, 0.8],
  // props / marks
  pLantern: [0, 9, 1], pPage: [0, 9, 1], sparkle: [0, 8, 1],
};
for (const id of ARM_IDS) {
  const s = id[0] === 'L' ? -1 : 1;
  CHANNELS['aw' + id] = [0, 9, 1];            // IK weight
  CHANNELS['ax' + id] = [0, 14, 0.9];         // IK target
  CHANNELS['ay' + id] = [0, 14, 0.9];
  CHANNELS['ab' + id] = [1, 10, 1];           // preferred bend side
  CHANNELS['ac' + id] = [-2.2, 10, 1];        // tail curl (right-local radians)
  CHANNELS['curl' + id] = [0, 7, 0.7];        // FK extra curl
  CHANNELS['tap' + id] = [0, 26, 0.55];       // FK tip lift (floor taps)
  CHANNELS['lift' + id] = [0, 8, 0.8];
  void s;
}

/* Expressions: channel offsets (sum with rest). Faces are cartoon and minimal: eye shape and a simple mouth do the work.
   Shorthand keys expand to L and R: browY browA lidU lidL. browY +up, browA +inner end raised (worried),
   lidU 0 open..1 closed, <0 wide. lidL pushes the eye into a happy crescent. */
export const EXPRESSIONS = {
  neutral:   {hold: 0, mSmile: 0.22},
  smile:     {hold: 3, mSmile: 0.75, mWidth: 1.12, lidL: 0.22, browY: 0.15},
  grin:      {hold: 2.5, mSmile: 1, mOpen: 0.62, mWidth: 1.3, lidL: 0.5, browY: 0.25, mTongue: 0.2},
  smirk:     {hold: 2.5, mSmile: 0.55, mAsym: 0.9, mWidth: 0.9, browYR: 0.6, browYL: -0.1, browAR: -0.3, lidLR: 0.25, headRoll: 0.05},
  talk:      {hold: 0, mSmile: 0.3, mOpen: 0.05, browY: 0.12},
  surprised: {hold: 1.4, browY: 1, lidU: -0.45, mOpen: 0.72, mWidth: 0.55, mPucker: 1, headPitch: -0.1},
  worried:   {hold: 2.5, browY: 0.2, browA: 0.9, lidU: 0.12, mSmile: -0.45, mWidth: 0.8},
  skeptical: {hold: 2.5, browYL: 0.8, browYR: -0.35, browAR: -0.7, lidUR: 0.38, mSmile: -0.1, mAsym: 0.6, mWidth: 0.8, glY: 4, headRoll: -0.06},
  thinking:  {hold: 3, browYL: 0.55, browYR: 0.1, lidU: 0.14, mSmile: -0.05, mWidth: 0.55, mAsym: -0.6, gazeX: -0.45, gazeY: -0.5},
  sheepish:  {hold: 2.4, browA: 0.7, browY: 0.1, mSmile: 0.35, mAsym: -0.4, mWidth: 0.78, blush: 1, lidU: 0.2, lidL: 0.15, glY: 7, headRoll: 0.1, headPitch: 0.1, then: 'smile'},
  sad:       {hold: 3, browA: 1, browY: -0.2, lidU: 0.3, mSmile: -0.7, mWidth: 0.8, headPitch: 0.14},
  delighted: {hold: 2.5, browY: 0.85, lidL: 0.8, mSmile: 1, mOpen: 0.75, mWidth: 1.3, mTongue: 0.35, headPitch: -0.05, blush: 0.4},
  sleepy:    {hold: 4, lidU: 0.66, browY: -0.25, mSmile: 0.05, mWidth: 0.7, headPitch: 0.18, headRoll: 0.05},
};

/* Emotes. phase = {name, dur (s or [min,max]), body:{channel:offset}, arms:{id:armSpec}, kick:{channel:velocity},
   expr, gaze:[nx,ny] | {at:'target'}, props:{lantern:'R1', page:['L2','R2']}}.
   armSpec = {x,y} | {to:'target'|'hat'|'glasses', dx, dy}, plus bend (+-1), curl (right-local rad), osc:[amp,hz].
   loop:true holds after the last phase (or cycles from loopFrom). pri decides interruption. rest = phase held under reducedMotion. */
const POINT_ARM = {R1: {to: 'target', curl: -0.35, bend: -1}};
export const EMOTES = {
  idle: {loop: true, pri: 0, phases: [{name: 'rest', dur: 1e9}]},
  explain: {loop: true, pri: 1, expr: 'smile', loopFrom: 1, rest: 1, phases: [
    {name: 'anticipation', dur: 0.28, body: {squash: 0.18, lean: -0.03, headPitch: 0.05}},
    {name: 'action', dur: [1.0, 1.6], body: {lean: 0.04, headYaw: -0.15, headRoll: -0.05, hatTilt: 0.04}, kick: {hatLift: -240},
      arms: {R2: {x: 158, y: -86, curl: -0.55, bend: -1}}},
    {name: 'action', dur: [1.0, 1.5], body: {lean: -0.04, headYaw: 0.18, headRoll: 0.05, hatTilt: -0.04}, kick: {hatLift: -208},
      arms: {L2: {x: -158, y: -86, curl: 0.55, bend: -1}}},
    {name: 'action', dur: [0.9, 1.3], body: {squash: -0.08, headPitch: -0.04},
      arms: {R1: {x: 212, y: -86, curl: -0.55, bend: -1}, L1: {x: -212, y: -86, curl: 0.55, bend: -1}}},
  ]},
  point: {pri: 2, expr: 'smile', phases: [
    {name: 'anticipation', dur: 0.22, body: {squash: 0.15, lean: -0.05, headYaw: -0.1}},
    {name: 'action', dur: 0.45, body: {lean: 0.07, headYaw: 0.35, squash: -0.05}, arms: POINT_ARM, gaze: {at: 'target'}, kick: {hatLift: -160}},
    {name: 'hold', dur: 1.1, body: {lean: 0.07, headYaw: 0.35}, arms: POINT_ARM, gaze: {at: 'target'}},
    {name: 'settle', dur: 0.5, body: {squash: 0.05}},
  ]},
  lantern: {loop: true, pri: 1, expr: 'smile', rest: 1, phases: [
    {name: 'anticipation', dur: 0.3, body: {squash: 0.12, lean: 0.02}},
    {name: 'action', dur: 1e9, body: {lean: -0.03, headYaw: -0.2, tilt: -0.03, headRoll: -0.04},
      arms: {R1: {x: 152, y: -214, curl: -2.6, bend: -1}}, props: {lantern: 'R1'}},
  ]},
  shrug: {pri: 2, expr: 'sheepish', phases: [
    {name: 'anticipation', dur: 0.25, body: {squash: 0.22}},
    {name: 'action', dur: 0.95, body: {squash: -0.18, headRoll: 0.12, hatTilt: 0.08, bodyY: -4}, kick: {hatLift: -272},
      arms: {L1: {x: -208, y: -132, curl: 1.8, bend: -1}, R1: {x: 208, y: -132, curl: -1.8, bend: -1}}},
    {name: 'settle', dur: 0.55, body: {squash: 0.06}},
  ]},
  think: {loop: true, pri: 1, expr: 'thinking', rest: 1, phases: [
    {name: 'anticipation', dur: 0.3, body: {squash: 0.08, headRoll: 0.04}},
    {name: 'action', dur: 1e9, body: {headRoll: 0.08, headYaw: -0.2, lean: -0.02, hatTilt: 0.05},
      arms: {R2: {x: 42, y: -140, curl: -2.6, bend: 1}}, gaze: [-0.55, -0.5]},
  ]},
  wave: {pri: 2, expr: 'smile', phases: [
    {name: 'anticipation', dur: 0.3, body: {squash: 0.2, lean: -0.05}},
    {name: 'action', dur: 1.7, body: {lean: 0.04, headRoll: -0.06, hatTilt: 0.05}, kick: {hatLift: -176},
      arms: {R1: {x: 152, y: -222, curl: -1.4, bend: -1, osc: [30, 2.6]}}},
    {name: 'settle', dur: 0.5, body: {squash: 0.05}},
  ]},
  tipHat: {pri: 2, expr: 'smirk', phases: [
    {name: 'anticipation', dur: 0.3, body: {squash: 0.15, headPitch: 0.05}},
    {name: 'action', dur: 0.5, body: {headPitch: 0.16, squash: 0.08, lean: 0.03},
      arms: {R1: {to: 'hat', dx: 74, dy: 4, curl: -0.8, bend: -1}}, props: {}},
    {name: 'hold', dur: 0.8, body: {headPitch: 0.2, squash: 0.1}, hat: {x: 26, y: -22, r: 0.45},
      arms: {R1: {to: 'hat', dx: 74, dy: 4, curl: -0.8, bend: -1}}},
    {name: 'settle', dur: 0.55, body: {squash: 0.05}, kick: {hatLift: -96}},
  ]},
  startled: {pri: 9, expr: 'surprised', phases: [
    {name: 'anticipation', dur: 0.16, body: {squash: -0.5, bodyY: -26, headPitch: -0.12, lean: -0.05}, kick: {hatLift: -520, bodyY: -150},
      arms: {L1: {x: -190, y: -150, curl: 1.4, bend: 1}, R1: {x: 190, y: -150, curl: -1.4, bend: 1}}, gaze: [0, -0.1]},
    {name: 'action', dur: 0.14, body: {squash: -0.35, bodyY: -14}, arms: {L1: {x: -190, y: -150, curl: 1.4, bend: 1}, R1: {x: 190, y: -150, curl: -1.4, bend: 1}}},
    {name: 'settle', dur: 0.3, body: {squash: 0.4, bodyY: 0}, kick: {squash: 2}},
    {name: 'settle', dur: 0.5, body: {}},
  ]},
  celebrate: {pri: 3, expr: 'delighted', phases: [
    {name: 'anticipation', dur: 0.25, body: {squash: 0.4}},
    {name: 'action', dur: 0.34, body: {squash: -0.4, bodyY: -26}, kick: {hatLift: -450}, props: {}, sparkle: 1,
      arms: {R1: {x: 106, y: -272, curl: -1.2, bend: -1}, L1: {x: -106, y: -272, curl: 1.2, bend: -1}, R2: {x: 112, y: -150, curl: -1.5, bend: -1}, L2: {x: -112, y: -150, curl: 1.5, bend: -1}}},
    {name: 'action', dur: 0.3, body: {squash: 0.34, bodyY: 0}, sparkle: 1,
      arms: {R1: {x: 106, y: -272, curl: -1.2, bend: -1}, L1: {x: -106, y: -272, curl: 1.2, bend: -1}, R2: {x: 112, y: -150, curl: -1.5, bend: -1}, L2: {x: -112, y: -150, curl: 1.5, bend: -1}}},
    {name: 'action', dur: 0.34, body: {squash: -0.4, bodyY: -28}, kick: {hatLift: -450}, sparkle: 1,
      arms: {R1: {x: 120, y: -262, curl: -1.2, bend: -1}, L1: {x: -120, y: -262, curl: 1.2, bend: -1}, R2: {x: 122, y: -142, curl: -1.5, bend: -1}, L2: {x: -122, y: -142, curl: 1.5, bend: -1}}},
    {name: 'action', dur: 0.3, body: {squash: 0.34, bodyY: 0}, sparkle: 1,
      arms: {R1: {x: 120, y: -262, curl: -1.2, bend: -1}, L1: {x: -120, y: -262, curl: 1.2, bend: -1}, R2: {x: 122, y: -142, curl: -1.5, bend: -1}, L2: {x: -122, y: -142, curl: 1.5, bend: -1}}},
    {name: 'hold', dur: 0.8, body: {headRoll: 0.06}, sparkle: 0.5,
      arms: {R1: {x: 112, y: -268, curl: -1.2, bend: -1, osc: [14, 3]}, L1: {x: -112, y: -268, curl: 1.2, bend: -1, osc: [14, 3]}}},
    {name: 'settle', dur: 0.5, body: {squash: 0.08}},
  ]},
  read: {loop: true, pri: 1, expr: 'neutral', rest: 1, phases: [
    {name: 'anticipation', dur: 0.3, body: {squash: 0.1, headPitch: 0.08}},
    {name: 'action', dur: 1e9, body: {headPitch: 0.2, lidU: 0.14, headRoll: -0.03},
      arms: {R2: {x: 60, y: -84, curl: -1.0, bend: 1}, L2: {x: -60, y: -84, curl: 1.0, bend: 1}}, props: {page: ['L2', 'R2']}, gaze: [0, 0.7]},
  ]},
};
/* Which emotes may NOT interrupt a running one-shot (they get queued). Startled always wins. */
export const EMOTE_DENY = {
  startled: ['tipHat', 'wave', 'point', 'shrug', 'think', 'explain'],
  celebrate: ['tipHat', 'shrug', 'point', 'think', 'wave'],
  tipHat: ['wave', 'point', 'shrug', 'celebrate'],
};

/* Idle acts: tiny seeded things while idle. Same phase shape as emotes.
   Body keys ending with '$' are replaced by a picked arm id from `pick`. */
export const ACTS = {
  lookAround: {w: 3, phases: [
    {dur: 0.5, gaze: [-1, 0.05], body: {headYaw: -0.3}},
    {dur: 0.9, gaze: [1, 0], body: {headYaw: 0.3}},
    {dur: 0.5, gaze: [0, -0.35], body: {headYaw: 0, headPitch: -0.06}, expr: 'thinking'},
  ]},
  glanceUp: {w: 1.2, phases: [{dur: 1.1, gaze: [0.35, -0.8], body: {headPitch: -0.1, browYL: 0.4, browYR: 0.4}}]},
  curlTentacle: {w: 3, pick: ['R1', 'L1', 'R2', 'L2', 'R3', 'L3', 'R4', 'L4'], phases: [
    {dur: 0.35, body: {'curl$': 1.1}}, {dur: 1.2, body: {'curl$': 1.1}}, {dur: 0.5, body: {'curl$': -0.3}},
  ]},
  tapTentacle: {w: 2, pick: ['R2', 'L2', 'R1', 'L1'], phases: [
    {dur: 0.1, body: {'tap$': 1.2}}, {dur: 0.12, body: {'tap$': 0}}, {dur: 0.1, body: {'tap$': 1.2}}, {dur: 0.12, body: {'tap$': 0}},
    {dur: 0.1, body: {'tap$': 1.2}}, {dur: 0.12, body: {'tap$': 0}}, {dur: 0.3, body: {}},
  ]},
  deepBreath: {w: 2, phases: [{dur: 1.0, body: {breathAmp: 2.6, lidU: 0.1}}, {dur: 1.4, body: {breathAmp: 0.6, squash: 0.06}}]},
  sigh: {w: 1.5, phases: [
    {dur: 0.9, body: {breathAmp: 3, headPitch: -0.05, lidU: 0.05}},
    {dur: 1.3, body: {squash: 0.2, headPitch: 0.1, lidU: 0.32, mOpen: 0.3, mPucker: 0.5, mSmile: -0.1, bodyY: 2}},
    {dur: 0.4, body: {}},
  ]},
  pushGlasses: {w: 2, arm: 'R2', phases: [
    {dur: 0.35, body: {squash: 0.05}, arms: {R2: {to: 'glasses', dx: 22, dy: 36, curl: -1.2, bend: -1}}},
    {dur: 0.3, body: {glPush: 1}, arms: {R2: {to: 'glasses', dx: 20, dy: 6, curl: -1.0, bend: -1}}},
    {dur: 0.4, body: {glPush: 1, browYL: 0.2}, arms: {R2: {to: 'glasses', dx: 20, dy: 6, curl: -1.0, bend: -1}}},
    {dur: 0.4, body: {}},
  ]},
  hatAdjust: {w: 1.5, arm: 'R1', phases: [
    {dur: 0.45, body: {headPitch: 0.04}, arms: {R1: {to: 'hat', dx: 78, dy: 6, curl: -0.9, bend: -1}}},
    {dur: 0.35, body: {hatTilt: -0.16, hatOffR: -0.12}, kick: {hatLift: -208}, arms: {R1: {to: 'hat', dx: 78, dy: 6, curl: -0.9, bend: -1}}},
    {dur: 0.4, body: {}},
  ]},
  weightShift: {w: 3, phases: [{dur: 2.2, body: {bodyX: 9, lean: 0.03, hatTilt: -0.03}}, {dur: 0.6, body: {}}]},
  smileGlance: {w: 1, phases: [{dur: 1.3, expr: 'smile', gaze: [0, 0], body: {headRoll: -0.05, browYR: 0.2}}]},
};

/* Visemes: speech overlay on the mouth. */
export const VISEMES = {
  rest: {open: 0, w: 1, pk: 0, tg: 0, sm: 0, fv: 0, press: 0},
  MBP:  {open: 0, w: 0.94, pk: 0, tg: 0, sm: 0, fv: 0, press: 1},
  FV:   {open: 0.14, w: 1, pk: 0, tg: 0, sm: 0, fv: 1, press: 0},
  EE:   {open: 0.26, w: 1.25, pk: 0, tg: 0, sm: 0.3, fv: 0, press: 0},
  AH:   {open: 1, w: 0.92, pk: 0, tg: 0.2, sm: 0, fv: 0, press: 0},
  OH:   {open: 0.78, w: 0.62, pk: 0.55, tg: 0, sm: -0.1, fv: 0, press: 0},
  OO:   {open: 0.32, w: 0.46, pk: 1, tg: 0, sm: -0.1, fv: 0, press: 0},
  TH:   {open: 0.22, w: 1, pk: 0, tg: 1, sm: 0, fv: 0, press: 0},
  SH:   {open: 0.28, w: 0.62, pk: 0.6, tg: 0, sm: 0, fv: 0, press: 0},
  CONS: {open: 0.18, w: 1, pk: 0, tg: 0.1, sm: 0.05, fv: 0, press: 0},
};

/* Mouth shapes for audio-driven lip sync (`mouth({open, shape})`). `k` scales the track's open amount per shape;
   the rest are the same speech-overlay channels the visemes use. Order is the index used in compact tracks. */
export const MOUTH_SHAPES = {
  closed: {k: 0.3, w: 1, pk: 0, tg: 0, sm: 0, fv: 0, press: 0.25},
  open:   {k: 1, w: 0.92, pk: 0, tg: 0.2, sm: 0, fv: 0, press: 0},
  wide:   {k: 0.55, w: 1.25, pk: 0, tg: 0, sm: 0.3, fv: 0, press: 0},
  round:  {k: 0.8, w: 0.55, pk: 0.8, tg: 0, sm: -0.1, fv: 0, press: 0},
  fv:     {k: 0.4, w: 1, pk: 0, tg: 0, sm: 0, fv: 1, press: 0},
};
export const MOUTH_SHAPE_NAMES = Object.keys(MOUTH_SHAPES);
const MOUTH_HOLD = 0.12; // seconds of sim time a mouth() call stays in force without being refreshed

/* ======================================================================== */
/* 2. UTILS                                                                 */
/* ======================================================================== */

const TAU = Math.PI * 2;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const finite = (v, d = 0) => (Number.isFinite(v) ? v : d);

function mulberry(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
/* independent seeded stream per subsystem so one layer's draws never shift another's */
function makeRng(seed, stream) {
  const f = mulberry((Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(stream + 1, 0x85ebca6b)) >>> 0);
  const r = () => f();
  r.range = (a, b) => a + (b - a) * f();
  r.pick = (arr) => arr[Math.min(arr.length - 1, Math.floor(f() * arr.length))];
  r.chance = (p) => f() < p;
  return r;
}
const durOf = (d, rng) => (Array.isArray(d) ? rng.range(d[0], d[1]) : d);

function mixHex(a, b, t) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return '#' + pa.map((v, i) => Math.round(lerp(v, pb[i], t)).toString(16).padStart(2, '0')).join('');
}

/* Resolve an ink table to css strings. opts: {fill: override, hat:'night'|'cobalt', crayon:bool} */
export function resolveInk(theme, opts = {}) {
  const T = THEMES[theme] || THEMES.paper;
  const col = (v) => (v === KNOCK ? KNOCK : v[0] === '#' ? v : PALETTE[v]);
  const ink = {};
  for (const k of Object.keys(T)) if (T[k] !== '@mid') ink[k] = col(T[k]);
  if (opts.fill && theme === 'paper') { ink.fill = opts.fill; ink.teeth = opts.fill; ink.paper = opts.fill; }
  if (theme === 'solid' && opts.hat === 'cobalt') { ink.hatFill = PALETTE.cobalt; ink.hatLine = PALETTE.cobalt; ink.hatBand = PALETTE.night; }
  ink.tongue = T.tongue === '@mid' ? mixHex(ink.line, ink.fill[0] === '#' ? ink.fill : PALETTE.cream, 0.45) : ink.tongue;
  const bt = opts.backTone === undefined ? TUNE_SCHEMA['blend.backTone'].def : opts.backTone;
  ink.fillBack = theme === 'cobalt' ? mixHex(PALETTE.cream, PALETTE.cobalt, bt) : mixHex(PALETTE.cobalt, PALETTE.cream, bt); // back arms: one flat mid tone, quieter than the front
  ink.mark = opts.crayon ? PALETTE.crayon : ink.line;
  ink.accent = opts.crayon ? PALETTE.crayon : ink.detail;
  ink.crayon = !!opts.crayon;
  ink.knock = Object.values(ink).includes(KNOCK);
  ink.theme = theme;
  return ink;
}

/* ======================================================================== */
/* 3. RIG: spring channels                                                  */
/* ======================================================================== */

const SIDED = {browY: 1, browA: 1, lidU: 1, lidL: 1};

class Rig {
  constructor(defs) {
    this.names = Object.keys(defs);
    const n = this.names.length;
    this.idx = {};
    this.x = new Float64Array(n); this.v = new Float64Array(n); this.t = new Float64Array(n);
    this.rest = new Float64Array(n); this.w = new Float64Array(n); this.z = new Float64Array(n);
    this.names.forEach((k, i) => {
      this.idx[k] = i; this.rest[i] = this.x[i] = this.t[i] = defs[k][0]; this.w[i] = defs[k][1]; this.z[i] = defs[k][2];
    });
  }
  reset() { this.t.set(this.rest); }
  /* shorthand keys (browY browA lidU lidL) address both sides */
  add(k, val) { const i = this.idx[k]; if (i !== undefined) this.t[i] += val; else if (SIDED[k]) { this.add(k + 'L', val); this.add(k + 'R', val); } }
  set(k, val) { const i = this.idx[k]; if (i !== undefined) this.t[i] = val; else if (SIDED[k]) { this.set(k + 'L', val); this.set(k + 'R', val); } }
  kick(k, dv) { const i = this.idx[k]; if (i !== undefined) this.v[i] += dv; else if (SIDED[k]) { this.kick(k + 'L', dv); this.kick(k + 'R', dv); } }
  get(k) { return this.x[this.idx[k]]; }
  target(k) { return this.t[this.idx[k]]; }
  jump(k, val) { const i = this.idx[k]; this.x[i] = this.t[i] = val; this.v[i] = 0; }
  step(dt, snap) {
    for (let i = 0; i < this.x.length; i++) {
      if (snap) { this.x[i] = this.t[i]; this.v[i] = 0; continue; }
      const w = this.w[i];
      this.v[i] += (w * w * (this.t[i] - this.x[i]) - 2 * this.z[i] * w * this.v[i]) * dt;
      this.x[i] += this.v[i] * dt;
    }
  }
  dump() { const o = {}; this.names.forEach((k, i) => { o[k] = this.x[i]; }); return o; }
}

/* expand shorthand expression keys once */
const EXPR = {};
for (const [name, e] of Object.entries(EXPRESSIONS)) {
  const o = {};
  for (const [k, v] of Object.entries(e)) {
    if (k === 'hold' || k === 'then') continue;
    if (SIDED[k]) { o[k + 'L'] = v; o[k + 'R'] = v; } else o[k] = v;
  }
  EXPR[name] = o;
}
export {EXPR as _EXPR_RESOLVED};

/* ======================================================================== */
/* 4. SKELETON: arm chains, FK idle pose, FABRIK IK, follow-through         */
/* ======================================================================== */

const NT = NJ - NS; // tail segments (curl)
const IK_ITERS = 6;
const IK_VMAX = 1000;     // max speed of an IK target (units/s)
const REACH_SOFT = 0.8;   // soft reach limit starts at this fraction of max reach
const REACH_MAX = 0.985;  // never ask for more than this fraction of stem length
const FOLD_RATIO = 1.45;  // stem arc length / chord limit before the stem telescopes
const CURL_SWAY = 0.4;   // idle gestures may flex the saved curl, never double it
const JOINT_TURN_MAX = 0.65; // no sharp fold between neighbouring segments
const ARM_TURN_MIN = -5.2, ARM_TURN_MAX = Math.PI; // right-local bend from the first segment; no full revolution
const ARM_ANGLE_STEP = 0.04; // radians per fixed tick; projecting a fold must not create a snap
const ARM_ROOT_MIN = -Math.PI, ARM_ROOT_MAX = 110 * Math.PI / 180; // lift inward above the body, never rotate underneath it

/* half width of an arm at joint j (u = j/NJ): tapered, flared into the skirt at the root */
function armHalfWidth(w0, j) {
  const u = j / NJ;
  return 2.2 + (w0 - 2.2) * Math.pow(1 - u, 1.12) + 5.5 * Math.exp(-j / 2.3);
}

class Arm {
  constructor(id, idx) {
    this.id = id; this.idx = idx;
    const right = id[0] === 'R';
    this.s = right ? 1 : -1;
    const d = ARM_DEF['R' + id[1]];
    this.restX = this.s * d[0]; this.restY = d[1];
    this.a0 = d[2] * Math.PI / 180; this.bend = d[3]; this.curl = d[4]; this.len = d[5];
    this.phase = d[6] + (right ? 0 : 0.7); this.layer = d[7]; this.w0 = d[8];
    this.rootX = this.restX; this.rootY = this.restY;
    const n = NJ + 1;
    const mk = () => new Float64Array(n);
    this.px = mk(); this.py = mk();                                      // simulated joints
    this.tx = mk(); this.ty = mk();                                        // blended target pose
    this.fx = mk(); this.fy = mk();                                        // FK pose
    this.ix = mk(); this.iy = mk(); this.gx = mk(); this.gy = mk();        // IK pose + arc guess
    this.ax = mk(); this.ay = mk(); this.bx = mk(); this.by = mk();        // edges (side A = +normal)
    this.nx = mk(); this.ny = mk(); this.hw = mk();
    this.angles = mk(); this.nextAngles = mk();
    this.ikValid = false; this.engaged = false; this.front = this.layer === 1;
    this.ikTx = 0; this.ikTy = 0; this.ikClamped = false; this.ikErr = 0;
    for (let j = 0; j < n; j++) this.hw[j] = armHalfWidth(this.w0, j);
  }
}

/* FK idle pose: heading integration with a travelling sine, tip curl, floor contact. */
function fkPose(a, t, curlX, tap, lift, wave) {
  const seg = a.len / NJ;
  // Preserve the tune at rest. Saturation keeps even a spring overshoot from winding the tip upside down.
  const curl = a.curl + CURL_SWAY * Math.tanh(a.curl * curlX / CURL_SWAY);
  let x = a.rootX, y = a.rootY;
  a.fx[0] = x; a.fy[0] = y;
  for (let j = 1; j <= NJ; j++) {
    const u = j / NJ;
    const th = a.a0 + a.bend * sstep(u / 0.55) + curl * u * u * u +
      wave * 0.075 * Math.sin(TAU * u * 0.8 - t * 1.6 + a.phase) * (0.25 + u);
    x += a.s * Math.cos(th) * seg;
    y += Math.sin(th) * seg;
    const lim = -a.hw[j] * 0.8 + 2; // floor contact, resting on the line
    if (y > lim) y = lim;
    a.fx[j] = x;
    a.fy[j] = y - tap * 30 * sstep((u - 0.35) / 0.5) - lift * 40 * u * u;
  }
}

function arcAngle(r) { // central angle of an arc whose length/chord ratio is r
  if (r <= 1.0004) return 0;
  let lo = 1e-4, hi = TAU - 1e-3;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (m / (2 * Math.sin(m / 2)) < r) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}

/* FABRIK on the stem (joints 0..NS) toward (tx,ty) with a soft reach clamp and a pole
   bias so the arm arcs like a tentacle; then a curling tail is grown from the last heading. */
function solveIK(a, tx, ty, bend, curl) {
  const rx = a.rootX, ry = a.rootY, seg0 = a.len / NJ, Lstem = seg0 * NS;
  let dx = tx - rx, dy = ty - ry, d = Math.hypot(dx, dy);
  if (d < 1e-6) { dx = a.s * 1e-6; dy = 0; d = 1e-6; }
  const ex = dx / d, ey = dy / d;
  const Lmax = Lstem * REACH_MAX, soft = Lmax * REACH_SOFT;
  const dd = d <= soft ? d : soft + (Lmax - soft) * Math.tanh((d - soft) / (Lmax - soft));
  const gx = rx + ex * dd, gy = ry + ey * dd;
  a.ikTx = gx; a.ikTy = gy; a.ikClamped = d > soft;
  // A changing pole must pass through a straight arm, not a full-length collinear
  // singularity that FABRIK can fold onto either side unpredictably.
  bend = clamp(bend, -1, 1);
  const Seff = lerp(dd, Math.min(Lstem, Math.max(dd, 1) * FOLD_RATIO), Math.abs(bend)), seg = Seff / NS;
  const th = arcAngle(Seff / Math.max(dd, 1e-6));
  const side = bend < 0 ? -1 : 1;
  const nrx = ey * a.s * side, nry = -ex * a.s * side;
  const mx = rx + ex * dd / 2, my = ry + ey * dd / 2;
  const R = th > 1e-4 ? dd / (2 * Math.sin(th / 2)) : 0, ch = Math.cos(th / 2);
  for (let j = 0; j <= NS; j++) { // arc guess (the pole shape)
    if (R === 0) { a.gx[j] = rx + ex * dd * j / NS; a.gy[j] = ry + ey * dd * j / NS; continue; }
    const phi = -th / 2 + th * j / NS, along = R * Math.sin(phi), off = R * (Math.cos(phi) - ch);
    a.gx[j] = mx + ex * along + nrx * off; a.gy[j] = my + ey * along + nry * off;
  }
  const blendPrev = a.ikValid ? 0.65 : 0; // temporal coherence: start from last solution
  for (let j = 0; j <= NS; j++) { a.ix[j] = lerp(a.gx[j], a.ix[j], blendPrev); a.iy[j] = lerp(a.gy[j], a.iy[j], blendPrev); }
  const X = a.ix, Y = a.iy;
  for (let it = 0; it < IK_ITERS; it++) {
    if (it < IK_ITERS - 2) { // gentle pole pull on interior joints
      for (let j = 1; j < NS; j++) { const k = 0.14 * Math.sin(Math.PI * j / NS); X[j] += (a.gx[j] - X[j]) * k; Y[j] += (a.gy[j] - Y[j]) * k; }
    }
    X[NS] = gx; Y[NS] = gy;                       // backward: tip to target
    for (let j = NS - 1; j >= 0; j--) {
      let ux = X[j] - X[j + 1], uy = Y[j] - Y[j + 1]; const l = Math.hypot(ux, uy) || 1e-9;
      X[j] = X[j + 1] + ux / l * seg; Y[j] = Y[j + 1] + uy / l * seg;
    }
    X[0] = rx; Y[0] = ry;                         // forward: root pinned
    for (let j = 1; j <= NS; j++) {
      let ux = X[j] - X[j - 1], uy = Y[j] - Y[j - 1]; const l = Math.hypot(ux, uy) || 1e-9;
      X[j] = X[j - 1] + ux / l * seg; Y[j] = Y[j - 1] + uy / l * seg;
    }
    if (it >= 1 && Math.hypot(X[NS] - gx, Y[NS] - gy) < 0.02) break;
  }
  a.ikErr = Math.hypot(X[NS] - gx, Y[NS] - gy);
  const hd = Math.atan2(Y[NS] - Y[NS - 1], X[NS] - X[NS - 1]), turn = curl;
  for (let k = 1; k <= NT; k++) { // curl tail: curvature grows toward the tip
    const ang = hd + turn * Math.pow(k / NT, 1.5);
    X[NS + k] = X[NS + k - 1] + Math.cos(ang) * seg0 * 0.9; Y[NS + k] = Y[NS + k - 1] + Math.sin(ang) * seg0 * 0.9;
  }
  a.ikValid = true;
}

/* Blend FK/IK targets, limit their bend, then follow in angle space without overshoot.
   Keep segment lengths and rebuild edge polylines. */
function followArm(a, w, snap, kBoost) {
  const n = NJ + 1;
  // Blend local rotations and scalar bone lengths, never Cartesian joints.
  // Opposing FK/IK segments otherwise cancel into zero-length bones mid-gesture.
  const angleDelta = (to, from) => Math.atan2(Math.sin(to - from), Math.cos(to - from));
  a.tx[0] = a.fx[0]; a.ty[0] = a.fy[0];
  const instant = snap || !a.simInit;
  a.px[0] = a.tx[0]; a.py[0] = a.ty[0];
  // Cartesian blending and loose tip springs can fold a safe target into a loop during
  // reach/release. Mirror into right-local angles so both hands have the same limits.
  let heading = 0, turn = 0, maxChange = 0, prevFK = 0, prevIK = 0;
  for (let j = 1; j < n; j++) {
    const fx = a.fx[j] - a.fx[j - 1], fy = a.fy[j] - a.fy[j - 1];
    const ix = a.ix[j] - a.ix[j - 1], iy = a.iy[j] - a.iy[j - 1];
    const fk = Math.atan2(fy, a.s * fx), ik = w > 0 ? Math.atan2(iy, a.s * ix) : fk;
    const sl = lerp(Math.hypot(fx, fy), Math.hypot(ix, iy), w);
    let next;
    if (j === 1) next = lerp(clamp(fk, ARM_ROOT_MIN, ARM_ROOT_MAX), clamp(ik, ARM_ROOT_MIN, ARM_ROOT_MAX), w);
    if (j > 1) {
      const delta = lerp(angleDelta(fk, prevFK), angleDelta(ik, prevIK), w);
      const bounded = clamp(turn + clamp(delta, -JOINT_TURN_MAX, JOINT_TURN_MAX), ARM_TURN_MIN, ARM_TURN_MAX);
      next = heading + bounded - turn;
      turn = bounded;
    }
    a.nextAngles[j] = next;
    maxChange = Math.max(maxChange, Math.abs(next - a.angles[j]));
    heading = next;
    prevFK = fk; prevIK = ik;
    a.tx[j] = a.tx[j - 1] + a.s * Math.cos(next) * sl;
    a.ty[j] = a.ty[j - 1] + Math.sin(next) * sl;
  }
  // Both old and projected angles satisfy the same linear bend limits. Interpolating
  // the entire angle chain keeps those limits while bounding every segment's rotation.
  const mix = instant ? 1 : Math.min(1 - Math.exp(-18 * (1 + kBoost * w) * DT), ARM_ANGLE_STEP / Math.max(maxChange, 1e-9));
  for (let j = 1; j < n; j++) {
    const angle = a.angles[j] = lerp(a.angles[j], a.nextAngles[j], mix);
    const sl = Math.hypot(a.tx[j] - a.tx[j - 1], a.ty[j] - a.ty[j - 1]);
    a.px[j] = a.px[j - 1] + a.s * Math.cos(angle) * sl;
    a.py[j] = a.py[j - 1] + Math.sin(angle) * sl;
  }
  a.simInit = true;
  for (let j = 0; j < n; j++) { // edges
    const p = Math.max(0, j - 1), q = Math.min(NJ, j + 1);
    let tx = a.px[q] - a.px[p], ty = a.py[q] - a.py[p]; const l = Math.hypot(tx, ty) || 1;
    tx /= l; ty /= l;
    const nx = -ty, ny = tx, h = a.hw[j];
    a.nx[j] = nx; a.ny[j] = ny;
    a.ax[j] = a.px[j] + nx * h; a.ay[j] = a.py[j] + ny * h;
    a.bx[j] = a.px[j] - nx * h; a.by[j] = a.py[j] - ny * h;
  }
}

/* ======================================================================== */
/* 5. SPEECH: text -> viseme timeline (deterministic, silent)               */
/* ======================================================================== */

const VOWELS = {a: 'AH', e: 'EE', i: 'EE', o: 'OH', u: 'OO', y: 'EE'};
const DIGRAPHS = {th: 'TH', sh: 'SH', ch: 'SH', zh: 'SH', ph: 'FV', oo: 'OO', ee: 'EE', ea: 'EE', ou: 'OH', ow: 'OH', oa: 'OH', ai: 'AH', ay: 'AH'};
const PAUSE = {',': 0.22, ';': 0.28, ':': 0.28, '.': 0.42, '?': 0.46, '!': 0.46, '-': 0.1, '…': 0.5};

/* Pure function. Returns {text, duration, items:[{t0,t1,v,ch,word}], words:[{word,t0,t1,stress}]} */
export function visemeTimeline(text, {wpm = 150} = {}) {
  const base = 60 / (clamp(wpm, 40, 400) * 5);
  const items = [], words = [];
  let t = 0;
  const tokens = String(text).match(/[A-Za-z0-9']+|[,.;:?!\-…]/g) || [];
  for (const tok of tokens) {
    if (PAUSE[tok] !== undefined) { // punctuation: rest + pause
      t += PAUSE[tok] * (150 / clamp(wpm, 40, 400)) + 0.02;
      if (words.length && /[.?!]/.test(tok)) words[words.length - 1].end = true;
      continue;
    }
    const w = tok.toLowerCase().replace(/[^a-z]/g, '');
    if (!w) { t += base * 3; continue; }
    const wi = words.length, w0 = t;
    let last = null;
    for (let i = 0; i < w.length;) {
      const di = DIGRAPHS[w.slice(i, i + 2)];
      let v, adv, mult;
      if (di) { v = di; adv = 2; mult = 1.15; }
      else {
        const c = w[i]; adv = 1;
        if (VOWELS[c]) { v = VOWELS[c]; mult = 1.45; if (c === 'y' && i === 0) { v = 'CONS'; mult = 0.8; } }
        else if ('mbp'.includes(c)) { v = 'MBP'; mult = 0.85; }
        else if ('fv'.includes(c)) { v = 'FV'; mult = 0.85; }
        else if ('wq'.includes(c)) { v = 'OO'; mult = 0.9; }
        else if (c === 'j') { v = 'SH'; mult = 0.9; }
        else { v = 'CONS'; mult = 0.75; }
      }
      const ch = w.slice(i, i + adv); i += adv;
      if (last && last.v === v) { last.t1 += base * mult * 0.6; t = last.t1; continue; }
      const it = {t0: t, t1: t + base * mult, v, ch, word: wi};
      items.push(it); last = it; t = it.t1;
    }
    const stress = w.length >= 6 || /^[A-Z]{2,}$/.test(tok);
    words.push({word: tok, t0: w0, t1: t, stress, end: false});
    t += base * 0.5; // word gap
  }
  return {text: String(text), wpm, duration: t + 0.1, items, words};
}

/* Compact mouth track (tools: packages/voice/src/lipsync.ts) -> {open 0..1, shape name} at time t seconds.
   Track: {fps, shapes: [names], open: [0..100 ints], shape: 'digits, one per frame'}. Outside the track the mouth is closed. */
export function mouthAt(track, t) {
  const closed = {open: 0, shape: 'closed'};
  if (!track || !Array.isArray(track.open) || !(track.fps > 0) || !Number.isFinite(t) || t < 0) return closed;
  const f = t * track.fps, i = Math.floor(f), n = track.open.length;
  if (i >= n) return closed;
  const a = track.open[i] / 100, b = (i + 1 < n ? track.open[i + 1] : 0) / 100;
  const names = track.shapes || MOUTH_SHAPE_NAMES;
  const name = names[+track.shape[Math.round(f) < n ? Math.round(f) : i]] || 'closed';
  return {open: clamp(lerp(a, b, f - i), 0, 1), shape: name};
}

/* ======================================================================== */
/* 6. CHARACTER: fixed-step sim + layered state machines                    */
/* ======================================================================== */

const HAT_L = [58, 52, 46];                 // cone segment lengths
const HAT_REST = [-0.12, 0.16, 1.05];       // crooked cone, bent tip (relative angles)
const HAT_W = [16, 13, 10], HAT_Z = [0.3, 0.26, 0.22];
const HAT_GX = [0.012, 0.025, 0.04], HAT_GY = [0.004, 0.01, 0.02], HAT_GA = [0.01, 0.02, 0.03];
const HAT_SUB = 6;                          // curve samples per cone segment
export const HAT_N = HAT_L.length * HAT_SUB + 1;
const HAT_BASE = [0, -247];                 // brim centre in rest space

class Character {
  constructor(opts = {}) {
    this.opts = opts;
    this.tn = sanitizeTune(opts.tune);
    this.seed = opts.seed === undefined ? 1 : opts.seed | 0;
    this.reduced = !!opts.reducedMotion;
    this.pointerOn = !!opts.pointer;
    this.setTheme(opts.theme || 'paper', true);
    this.rng = {};
    ['gaze', 'blink', 'idle', 'phase', 'misc', 'dots'].forEach((k, i) => { this.rng[k] = makeRng(this.seed, i); });
    this.rig = new Rig(CHANNELS);
    this.arms = ARM_IDS.map((id, i) => new Arm(id, i));
    this.t = 0; this.ticks = 0; this.acc = 0; this.bph = 0;
    this.B = {sx: 1, sy: 1, tilt: 0, lean: 0, bx: 0, by: 0, br: 0};
    this.anch = {eye: {x: 0, y: FACE_Y}, hat: {x: 0, y: HAT_BASE[1], th: 0}, glasses: {x: 0, y: FACE_Y}, mouth: {x: 0, y: FACE_Y + 37}};
    this.em = null; this.queue = null; this.act = null; this.sp = null; this.mo = null; this.pokeFollow = false;
    this.explicit = null; this.exName = 'neutral'; this.exSrc = 'default';
    this.user = {}; this.cmds = {}; this.timeline = []; this.tlIdx = 0;
    this.listeners = {};
    this.gz = {sx: 0, sy: 0, next: 0.8, away: null, nextAway: this.rng.gaze.range(5, 10), lookAt: null, nx: 0, ny: 0, src: 'ambient'};
    this.pointer = null; this.pr = {active: false, arm: null, cool: 0, t0: 0};
    this.bl = {on: false, t0: 0, next: this.rng.blink.range(1.2, 3.2), again: 0, v: 0, last: -9};
    this.idle = {next: this.rng.idle.range(2, 4)};
    this.propArm = {lantern: 'R1', page: ['L2', 'R2']};
    this.lantern = {a: 0, v: 0, px: 0, py: 0, pvx: 0, pvy: 0};
    this.hat = {a: HAT_REST.slice(), av: [0, 0, 0], bx: 0, by: 0, bvx: 0, bvy: 0, accx: 0, accy: 0, th: 0, pth: 0, pw: 0, ax: new Float64Array(HAT_N), ay: new Float64Array(HAT_N), off: false};
    this.gl = {x: 0, y: 0, r: 0, vx: 0, vy: 0, vr: 0, px: 0, py: 0, pvx: 0, pvy: 0};
    this.armCount = 0;
    /** @type {any} */ (this)._buildBody(); // defined by the prototype mixin below
    this._applyTune();
    this._enter('idle', {}, true);
    this._tickBody(); this._tickAnchors();
    for (const a of this.arms) { fkPose(a, 0, 0, 0, 0, 0); followArm(a, 0, true, 0); }
    this._updateHat(true);
  }

  /* ---- events ---- */
  on(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); return () => this.off(type, fn); }
  off(type, fn) { const l = this.listeners[type]; if (l) this.listeners[type] = l.filter((f) => f !== fn); }
  _emit(type, data) {
    data.t = this.t;
    for (const fn of this.listeners[type] || []) fn(data);
    if (type !== 'state') for (const fn of this.listeners['*'] || []) fn({type, ...data});
  }

  /* Replace the tune live; a partial tune falls back to defaults. Arms ease over through the simulation. */
  setTune(t) { this.tn = sanitizeTune(t); this.setTheme(this.theme, true); this._applyTune(); return this.tn; }
  _restMap(x, y, o) { // tune's body proportions, in rest space
    const n = this.tn, w = sstep((y - NECK_Y) / (HEM_Y - NECK_Y)), h = 1 - sstep((y - NECK_Y) / 41);
    const hs = 1 + (n['body.head'] - 1) * h;
    o.x = x * hs * (1 + (n['body.skirt'] - 1) * w);
    o.y = y + (y - FACE_Y) * (hs - 1) - n['body.lift'] * w;
    return o;
  }
  _applyTune() {
    const n = this.tn, o = {x: 0, y: 0};
    for (const a of this.arms) {
      const r = 'R' + a.id[1], right = a.s;
      this._restMap(n[r + '.x'], n[r + '.y'], o);
      a.restX = right * o.x; a.restY = o.y;
      a.a0 = n[r + '.heading'] * Math.PI / 180; a.bend = n[r + '.bend']; a.curl = n[r + '.curl']; a.len = n[r + '.len'];
      a.layer = n[r + '.layer']; a.front = a.layer === 1;
      a.w0 = n[r + '.width'];
      for (let j = 0; j <= NJ; j++) a.hw[j] = armHalfWidth(a.w0, j);
    }
    const me = /** @type {any} */ (this); // mbase/mrest are created by the prototype mixin below
    for (let i = 0; i < MANTLE_N; i++) { this._restMap(me.mbase[2 * i], me.mbase[2 * i + 1], o); me.mrest[2 * i] = o.x; me.mrest[2 * i + 1] = o.y; }
  }

  setTheme(theme, quiet) {
    this.theme = THEMES[theme] ? theme : 'paper';
    this.ink = resolveInk(this.theme, {fill: this.opts.fill, hat: this.opts.hat, crayon: this.opts.crayon, backTone: this.tn['blend.backTone']});
    if (!quiet) this._emit('state', {layer: 'theme', from: null, to: this.theme});
  }

  /* ---- public control ---- */
  emote(name, o = {}) {
    const def = EMOTES[name];
    if (!def) return false;
    if (name === this.em.name && def.loop) { if (o.target) this.em.target = o.target; return true; }
    if (!this._canEnter(name)) { this.queue = {name, o}; return false; }
    this._enter(name, o);
    return true;
  }
  express(name, o = {}) {
    if (!EXPR[name]) return false;
    const hold = o.hold !== undefined ? o.hold : (EXPRESSIONS[name].hold || 2);
    this.explicit = {name, until: this.t + hold};
    return true;
  }
  say(text, o = {}) {
    const tl = o.timeline || visemeTimeline(text, o);
    this.sp = {tl, t0: this.t, i: -1, word: -1};
    this._emit('say', {text: tl.text, duration: tl.duration, timeline: tl, done: false});
    return tl;
  }
  /* Audio-driven mouth. Overrides the say() visemes for `hold` seconds (default 0.12 s), so call it every frame;
     call mouth(null) to hand the mouth back at once. shape: a MOUTH_SHAPES name or its index. */
  mouth(m, o = {}) {
    if (m === null || m === undefined) { this.mo = null; return; }
    let shape = typeof m.shape === 'number' ? MOUTH_SHAPE_NAMES[m.shape | 0] : m.shape;
    if (!MOUTH_SHAPES[shape]) shape = 'open';
    this.mo = {open: clamp(finite(m.open), 0, 1), shape, until: this.t + (o.hold === undefined ? MOUTH_HOLD : Math.max(0, finite(o.hold, MOUTH_HOLD)))};
  }
  lookAt(x, y, o = {}) { this.gz.lookAt = x === null || x === undefined ? null : {x, y, until: this.t + (o.hold === undefined ? 3 : o.hold)}; }
  pointerAt(x, y) { this.pointer = x === null ? null : {x, y, t: this.t}; }
  reach(id, o) {
    if (!ARM_IDS.includes(id)) return false;
    this.user[id] = {spec: {x: o.x, y: o.y, bend: o.bend, curl: o.curl}, pri: 3, until: o.hold === undefined ? Infinity : this.t + o.hold, pt: 0};
    return true;
  }
  release(id) { delete this.user[id]; }
  poke() { this.pokeFollow = true; this.emote('startled'); }

  applyEvent(ev) {
    if (ev.theme) this.setTheme(ev.theme);
    if (ev.emote) this.emote(ev.emote, ev);
    if (ev.express) this.express(ev.express, ev);
    if (ev.say) this.say(ev.say, ev);
    if (ev.lookAt) this.lookAt(ev.lookAt[0], ev.lookAt[1], ev);
    if (ev.reach) this.reach(ev.reach, ev);
    if (ev.release) this.release(ev.release);
    if (ev.poke) this.poke();
  }
  schedule(list) { this.timeline = list.slice().sort((a, b) => a.t - b.t); this.tlIdx = 0; while (this.tlIdx < this.timeline.length && this.timeline[this.tlIdx].t < this.t - 1e-9) this.tlIdx++; }

  state() {
    const ph = this.em.def.phases[this.em.pi];
    return {
      emote: this.em.name, phase: ph ? ph.name : null, expression: this.exName, expressionSource: this.exSrc,
      speaking: !!this.sp, idleAct: this.act ? this.act.name : null, gaze: {x: this.rig.get('gazeX'), y: this.rig.get('gazeY')},
      ik: this.arms.filter((a) => this.rig.get('aw' + a.id) > 0.02).map((a) => a.id), t: this.t, theme: this.theme, reducedMotion: this.reduced,
    };
  }
  params() { return this.rig.dump(); }
  skeleton() { return this.arms.map((a) => ({id: a.id, x: Array.from(a.px), y: Array.from(a.py), ik: this.rig.get('aw' + a.id), tipX: a.px[NS], tipY: a.py[NS], target: [a.ikTx, a.ikTy], err: a.ikErr, clamped: a.ikClamped})); }

  /* ---- stepping ---- */
  step(dt) {
    this.acc += clamp(finite(dt), 0, 0.25);
    while (this.acc >= DT) { this.acc -= DT; this.tick(); }
  }
  stepTicks(n) { for (let i = 0; i < n; i++) this.tick(); }

  tick() {
    this.ticks++; this.t = this.ticks * DT;
    while (this.tlIdx < this.timeline.length && this.timeline[this.tlIdx].t <= this.t + 1e-9) this.applyEvent(this.timeline[this.tlIdx++]);
    const R = this.rig;
    R.reset(); this.cmds = {};
    this.bph += DT * TAU / 4.4;
    this._tickGaze(); this._tickBlink();
    this._tickEmote(); this._tickIdle(); this._tickExpression(); this._tickSpeech(); this._tickPointer(); this._tickUser();
    this._ambient();
    this._resolveArms();
    R.step(DT, this.reduced);
    this._tickBody(); this._tickAnchors(); this._updateHat(false); this._updateGlasses(); this._tickArms();
  }

  /* ---- emote FSM ---- */
  _canEnter(name) {
    const cur = this.em.def;
    if (cur.loop) return true;
    const deny = EMOTE_DENY[this.em.name];
    if (deny && deny.includes(name)) return false;
    const nxt = EMOTES[name];
    if (nxt.pri >= cur.pri) return !(this.em.name === name && this.em.pt < 0.4);
    return this.em.pi === cur.phases.length - 1; // lower priority waits for the settle
  }
  _phaseDur(st, i) {
    const ph = st.def.phases[i];
    let d = durOf(ph.dur, this.rng.phase);
    if (ph.name === 'hold' && st.holdDur !== undefined) d = st.holdDur;
    if (this.reduced && d < 1e8) d = (ph.name === 'action' || ph.name === 'hold') ? Math.min(d, 0.9) : 0.04;
    return d;
  }
  _enter(name, o, quiet) {
    const prev = this.em, def = EMOTES[name];
    let ret = prev ? prev.ret : 'idle';
    if (def.loop) ret = name; else if (prev && prev.def.loop) ret = prev.name;
    const em = {name, def, pi: 0, pt: 0, pd: 1, ret, target: o.target || (prev && prev.target) || [180, -205], holdDur: o.hold, seen: false};
    this.em = em;
    em.pd = this._phaseDur(em, 0);
    if (!quiet) this._emit('state', {layer: 'emote', from: prev ? prev.name : null, to: name, phase: def.phases[0].name});
    this._enterPhase(em, 'emote');
  }
  _enterPhase(st, layer) {
    const ph = st.def.phases[st.pi];
    if (ph.name === 'action') st.seen = true;
    if (ph.kick && !this.reduced) for (const k in ph.kick) this.rig.kick(k, ph.kick[k]);
    this._emit('phase', {layer, name: st.name, phase: ph.name, index: st.pi});
  }
  _advance(st, layer) {
    const def = st.def, n = def.phases.length;
    let ni = st.pi + 1;
    if (this.reduced && def.loop && layer === 'emote') { ni = def.rest !== undefined ? def.rest : n - 1; if (ni === st.pi) { st.pd = 1e9; return false; } }
    else if (this.reduced) while (ni < n && def.phases[ni].name === 'action' && st.seen) ni++;
    if (ni >= n) {
      if (def.loop && layer === 'emote') { if (def.loopFrom !== undefined) ni = def.loopFrom; else { st.pd = 1e9; return false; } }
      else return true; // finished
    }
    st.pi = ni; st.pt = 0; st.pd = this._phaseDur(st, ni);
    this._enterPhase(st, layer);
    return false;
  }
  _tickEmote() {
    const em = this.em;
    em.pt += DT;
    let guard = 0;
    while (em.pt >= em.pd && guard++ < 8) {
      em.pt -= em.pd;
      if (this._advance(em, 'emote')) { this._finishEmote(); break; }
    }
    this._applyPhase(this.em, 2, 'emote');
  }
  _finishEmote() {
    const done = this.em.name;
    this._emit('done', {layer: 'emote', name: done});
    const q = this.queue; this.queue = null;
    if (done === 'startled' && this.pokeFollow) { this.pokeFollow = false; this.express(this.rng.misc.pick(['sheepish', 'skeptical']), {hold: 2}); }
    const next = q ? q.name : this.em.ret;
    this._enter(next, q ? q.o : {});
  }
  _applyPhase(st, pri, layer) {
    const R = this.rig, ph = st.def.phases[st.pi];
    if (!ph) return;
    const pick = st.pick;
    if (ph.body) for (const k in ph.body) R.add(pick ? k.replace('$', pick) : k, ph.body[k]);
    if (ph.hat) { R.add('hatOffX', ph.hat.x); R.add('hatOffY', ph.hat.y); R.add('hatOffR', ph.hat.r); }
    if (ph.sparkle) R.add('sparkle', ph.sparkle);
    if (ph.props) {
      if (ph.props.lantern) { R.add('pLantern', 1); this.propArm.lantern = ph.props.lantern; }
      if (ph.props.page) { R.add('pPage', 1); this.propArm.page = ph.props.page; }
    }
    if (ph.arms) for (const id in ph.arms) this._cmd(id, ph.arms[id], pri, st.pt);
  }
  _cmd(id, spec, pri, pt) { const c = this.cmds[id]; if (!c || c.pri < pri) this.cmds[id] = {spec, pri, pt}; }

  /* ---- expression FSM ---- */
  _tickExpression() {
    let name = null, src = 'default';
    const ex = this.explicit;
    if (ex && this.t >= ex.until) {
      const then = EXPRESSIONS[ex.name].then;
      this.explicit = then ? {name: then, until: this.t + 1.6} : null;
    }
    if (this.explicit) { name = this.explicit.name; src = 'explicit'; }
    else {
      const ap = this.act && this.act.def.phases[this.act.pi];
      const ep = this.em.def.phases[this.em.pi];
      const sug = (ap && ap.expr) || (ep && ep.expr) || this.em.def.expr;
      if (sug) { name = sug; src = 'emote'; }
    }
    if (this.sp && (!name || name === 'neutral' || name === 'smile')) { if (!name) { name = 'talk'; src = 'speech'; } }
    if (!name) name = 'neutral';
    if (name !== this.exName) { this._emit('state', {layer: 'expression', from: this.exName, to: name, source: src}); this.exName = name; }
    this.exSrc = src;
    const e = EXPR[name];
    for (const k in e) this.rig.add(k, e[k]);
    if (this.sp && name !== 'talk' && name !== 'surprised') { this.rig.add('mSmile', 0.05); }
  }

  /* ---- gaze + blink ---- */
  _worldToGaze(x, y) {
    const e = this.anch.eye;
    return [clamp((x - e.x) / 150, -1, 1), clamp((y - e.y) / 110, -1, 1)];
  }
  _tickGaze() {
    const g = this.gz, R = this.rig, rg = this.rng.gaze;
    let nx = 0, ny = 0, src = 'ambient';
    const ap = this.act && this.act.def.phases[this.act.pi], ep = this.em.def.phases[this.em.pi];
    const pg = (ap && ap.gaze) || (ep && ep.gaze);
    if (pg) {
      src = 'phase';
      if (Array.isArray(pg)) { nx = pg[0]; ny = pg[1]; } else { const t = this.em.target; [nx, ny] = this._worldToGaze(t[0], t[1]); }
    } else if (g.lookAt && this.t < g.lookAt.until) { src = 'lookAt'; [nx, ny] = this._worldToGaze(g.lookAt.x, g.lookAt.y); }
    else if (this.pointerOn && this.pointer && this.t - this.pointer.t < 4) { src = 'pointer'; [nx, ny] = this._worldToGaze(this.pointer.x, this.pointer.y); }
    else if (!this.reduced) {
      if (g.away && this.t < g.away.until) { nx = g.away.x; ny = g.away.y; src = 'away'; }
      else {
        if (g.away) { g.away = null; this._blinkNow(); }
        if (this.t >= g.nextAway && this.em.name === 'idle' && !this.sp && !this.act) {
          const d = rg.pick([[-0.85, -0.15], [0.85, -0.1], [0.3, -0.8], [-0.5, 0.5], [0.7, 0.35]]);
          g.away = {x: d[0], y: d[1], until: this.t + rg.range(0.8, 1.7)};
          g.nextAway = this.t + rg.range(7, 15);
          this._blinkNow();
        }
      }
    }
    if (!this.reduced && src !== 'phase' && this.t >= g.next) { // saccades
      const px = g.sx, py = g.sy;
      g.sx = rg.range(-0.15, 0.15); g.sy = rg.range(-0.09, 0.09);
      g.next = this.t + rg.range(0.5, 2.6);
      if (Math.hypot(g.sx - px, g.sy - py) > 0.2 && rg.chance(0.35)) this._blinkNow();
    }
    const sacc = src === 'phase' ? 0.3 : 1;
    const gx = clamp(nx + (this.reduced ? 0 : g.sx * sacc), -1, 1), gy = clamp(ny + (this.reduced ? 0 : g.sy * sacc), -1, 1);
    g.nx = nx; g.ny = ny; g.src = src;
    R.set('gazeX', gx); R.set('gazeY', gy);
    if (src === 'pointer' || src === 'lookAt' || src === 'away') { // eyes lead, head follows
      const k = src === 'away' ? 0.3 : 0.5;
      R.add('headYaw', nx * k); R.add('headPitch', ny * 0.2);
    }
  }
  _blinkNow() { if (!this.reduced && !this.bl.on && this.t - this.bl.last > 0.6) this._blinkStart(false); }
  _blinkStart(double) {
    const b = this.bl;
    b.on = true; b.t0 = this.t; b.last = this.t; b.again = double ? this.t + 0.34 : 0;
    b.next = this.t + this.rng.blink.range(2.2, 5.5);
  }
  _tickBlink() {
    const b = this.bl;
    if (this.reduced) { b.v = 0; return; }
    if (!b.on && this.t >= b.next) this._blinkStart(this.rng.blink.chance(0.15));
    if (b.on) {
      const slow = this.exName === 'sleepy' ? 2.2 : 1, dur = 0.2 * slow, el = this.t - b.t0, k = 0.35 * dur;
      b.v = el < k ? el / k : 1 - (el - k) / (dur - k);
      if (el >= dur) {
        b.on = false; b.v = 0;
        if (b.again && this.t >= b.again - 0.2) this._blinkStart(false);
      }
    } else b.v = 0;
    b.v = clamp(b.v, 0, 1);
  }

  /* ---- idle behaviour scheduler ---- */
  _canIdle() {
    return this.em.name === 'idle' && !this.sp && Object.keys(this.user).length === 0 && !this.pr.active &&
      (!this.explicit || this.exName === 'neutral' || this.exName === 'smile');
  }
  _tickIdle() {
    if (this.reduced) return;
    const rg = this.rng.idle;
    if (this.act) {
      if (!this._canIdle() && this.act.name.indexOf('beat') !== 0) { this.act = null; return; }
      const a = this.act;
      a.pt += DT;
      while (a.pt >= a.pd) {
        a.pt -= a.pd;
        if (this._advance(a, 'act')) { this._emit('done', {layer: 'idle', name: a.name}); this.act = null; this.idle.next = this.t + rg.range(2.8, 6.5); return; }
      }
      this._applyPhase(a, 1, 'act');
      return;
    }
    if (this.t < this.idle.next || !this._canIdle()) return;
    const ik = this.arms.filter((x) => this.rig.get('aw' + x.id) > 0.05).length;
    let total = 0;
    const list = [];
    for (const name in ACTS) {
      const d = ACTS[name];
      if (!d.w) continue;
      if (d.arm && ik > 2) continue;
      list.push([name, d.w]); total += d.w;
    }
    let r = rg() * total, name = list[0][0];
    for (const [n, w] of list) { r -= w; if (r <= 0) { name = n; break; } }
    this._startAct(name);
  }
  _startAct(name) {
    const def = ACTS[name];
    const a = {name, def, pi: 0, pt: 0, pd: 1, pick: def.pick ? this.rng.idle.pick(def.pick) : null, seen: false};
    a.pd = durOf(def.phases[0].dur, this.rng.idle);
    this.act = a;
    this._emit('idle', {name, pick: a.pick});
    this._enterPhase(a, 'act');
  }
  _beat() { // small gesture on speech stress
    if (this.reduced || this.act || (this.em.name !== 'idle' && this.em.name !== 'explain')) return;
    const left = (this.rng.misc() < 0.5);
    this._startAct(left ? 'beatL' : 'beatR');
  }

  /* ---- speech ---- */
  _tickSpeech() {
    const R = this.rig, sp = this.sp;
    if (this.mo && this.t > this.mo.until) this.mo = null;
    if (this.mo) { // track-driven mouth: write the channels directly (no spring lag, the track is already smoothed)
      const v = MOUTH_SHAPES[this.mo.shape];
      R.jump('sOpen', this.mo.open * v.k); R.jump('sW', v.w); R.jump('sPk', v.pk); R.jump('sTg', v.tg); R.jump('sSm', v.sm); R.jump('sFv', v.fv);
      R.jump('sPress', this.mo.open < 0.05 ? v.press : v.press * 0.4);
    }
    if (!sp) return;
    const el = this.t - sp.t0, items = sp.tl.items;
    while (sp.i + 1 < items.length && items[sp.i + 1].t0 <= el) {
      sp.i++;
      const it = items[sp.i];
      this._emit('viseme', {viseme: it.v, ch: it.ch, index: sp.i});
      if (!this.reduced && (it.v === 'AH' || it.v === 'OH') ) R.kick('headPitch', 0.35);
      if (it.word !== sp.word) {
        sp.word = it.word;
        const w = sp.tl.words[it.word];
        if (w && w.stress && !this.reduced) { R.kick('headPitch', 1.3); this._beat(); }
      }
    }
    const it = sp.i >= 0 && el < items[sp.i].t1 ? items[sp.i] : null;
    const v = VISEMES[it ? it.v : 'rest'];
    if (!this.mo) { R.set('sOpen', v.open); R.set('sW', v.w); R.set('sPk', v.pk); R.set('sTg', v.tg); R.set('sSm', v.sm); R.set('sFv', v.fv); R.set('sPress', v.press); }
    if (el >= sp.tl.duration) { this._emit('say', {text: sp.tl.text, done: true}); this.sp = null; }
  }

  /* ---- pointer reactivity + explicit reach ---- */
  _tickPointer() {
    const pr = this.pr;
    if (!this.pointerOn || this.reduced) { pr.active = false; return; }
    const p = this.pointer, fresh = p && this.t - p.t < 2;
    if (!fresh || this.em.name !== 'idle' || this.sp || Object.keys(this.user).length) { if (pr.active && (this.t - pr.t0 > 0.7)) pr.active = false; if (!fresh) pr.active = false; if (!pr.active) return; }
    if (!pr.active) {
      if (this.t < pr.cool) return;
      const id = p.x >= 0 ? 'R1' : 'L1', a = this.arms[ARM_IDS.indexOf(id)];
      const d = Math.hypot(p.x - a.rootX, p.y - a.rootY);
      if (d > 170 || d < 40 || p.y < -260) return;
      pr.active = true; pr.arm = id; pr.t0 = this.t; pr.cool = this.t + 5;
    }
    const a = this.arms[ARM_IDS.indexOf(pr.arm)], p2 = this.pointer;
    if (!p2) { pr.active = false; return; }
    const d = Math.hypot(p2.x - a.rootX, p2.y - a.rootY);
    if (d > 230) { pr.active = false; return; }
    this._cmd(pr.arm, {x: p2.x, y: p2.y, curl: -1.2 * a.s, bend: 1}, 0, 0);
  }
  _tickUser() {
    for (const id in this.user) {
      const u = this.user[id];
      if (this.t >= u.until) { delete this.user[id]; continue; }
      u.pt += DT; this._cmd(id, u.spec, u.pri, u.pt);
    }
  }

  /* ---- ambient life: breathing, brow drift ---- */
  _ambient() {
    if (this.reduced) return;
    const R = this.rig, t = this.t, s = this.seed * 0.37;
    const n1 = Math.sin(t * 0.31 + s) + Math.sin(t * 0.77 + s * 2.1) * 0.5;
    const n2 = Math.sin(t * 0.27 + s * 1.7) + Math.sin(t * 0.83 + s * 0.6) * 0.5;
    R.add('browYL', 0.05 * n1); R.add('browYR', 0.05 * n2);
    R.add('headRoll', 0.012 * n2); R.add('headYaw', 0.02 * n1);
    R.add('bodyX', 0.8 * Math.sin(t * 0.21 + s));
  }

  /* ---- arm commands -> IK channels ---- */
  _target(spec, pt) {
    let x, y;
    if (spec.to === 'target') { const t = this.em.target; x = t[0] + (spec.dx || 0); y = t[1] + (spec.dy || 0); }
    else if (spec.to === 'hat') {
      const h = this.anch.hat, c = Math.cos(h.th), s = Math.sin(h.th), dx = spec.dx || 0, dy = spec.dy || 0;
      x = h.x + dx * c - dy * s; y = h.y + dx * s + dy * c;
    } else if (spec.to === 'glasses') { const g = this.anch.glasses; x = g.x + (spec.dx || 0); y = g.y + (spec.dy || 0); }
    else { x = spec.x; y = spec.y; }
    if (spec.osc && !this.reduced) x += spec.osc[0] * Math.sin(TAU * spec.osc[1] * pt);
    return [finite(x), finite(y)];
  }
  _resolveArms() {
    const R = this.rig, cmds = this.cmds;
    const ids = Object.keys(cmds).sort((a, b) => cmds[b].pri - cmds[a].pri || ARM_IDS.indexOf(a) - ARM_IDS.indexOf(b)).slice(0, 4);
    this.armCount = ids.length;
    for (const a of this.arms) {
      const id = a.id, c = ids.includes(id) ? cmds[id] : null;
      if (c) {
        const [x, y] = this._target(c.spec, c.pt);
        if (!a.engaged) {
          R.jump('ax' + id, a.px[NS]); R.jump('ay' + id, a.py[NS]);
          R.jump('ab' + id, c.spec.bend === undefined ? 1 : c.spec.bend);
          // Begin with this hand's current wrist curvature, not the right-hand
          // default curl. Otherwise a newly engaged left wrist first rolls backwards.
          R.jump('ac' + id, a.s * (a.angles[NJ] - a.angles[NS]));
          a.engaged = true;
        }
        R.set('aw' + id, 1); R.set('ax' + id, x); R.set('ay' + id, y);
        R.set('ab' + id, c.spec.bend === undefined ? 1 : c.spec.bend);
        R.set('ac' + id, c.spec.curl === undefined ? -2.2 * a.s : c.spec.curl);
      } else {
        for (const k of ['ax', 'ay', 'ab', 'ac']) R.set(k + id, R.get(k + id)); // hold last target while releasing
        if (R.get('aw' + id) < 0.01) a.engaged = false;
      }
    }
  }

  /* ---- body / anchors / accessories ---- */
  warp(x, y, o) {
    const B = this.B, dy = y - PIVOT_Y;
    let X = x * B.sx; const Y = dy * B.sy;
    const h = clamp(-dy / 220, 0, 1.3);
    X += B.lean * 70 * h * h;
    const c = Math.cos(B.tilt), s = Math.sin(B.tilt);
    o.x = X * c - Y * s + B.bx; o.y = PIVOT_Y + X * s + Y * c + B.by;
    return o;
  }
  _tickBody() {
    const R = this.rig, B = this.B, sq = R.get('squash');
    const br = this.reduced ? 0 : Math.sin(this.bph) * R.get('breathAmp');
    B.br = br;
    B.sx = 1 + 0.10 * sq + 0.014 * br; B.sy = 1 - 0.15 * sq + 0.011 * br;
    B.tilt = R.get('tilt'); B.lean = R.get('lean');
    B.bx = R.get('bodyX'); B.by = R.get('bodyY') - 1.4 * br;
  }
  _tickAnchors() {
    const R = this.rig, A = this.anch, o = {x: 0, y: 0};
    const roll = R.get('headRoll');
    this.warp(0, FACE_Y, o); A.eye.x = o.x; A.eye.y = o.y; A.eye.roll = this.B.tilt + roll;
    this.warp(0, FACE_Y + 37, o); A.mouth.x = o.x; A.mouth.y = o.y;
    this.warp(HAT_BASE[0], HAT_BASE[1], o);
    A.hat.x = o.x + R.get('hatOffX') + R.get('headYaw') * 5; A.hat.y = o.y + R.get('hatLift') + R.get('hatOffY');
    A.hat.th = this.B.tilt + roll * 0.7 + R.get('hatTilt') + R.get('hatOffR') + R.get('headYaw') * 0.05;
    A.glasses.x = A.eye.x + R.get('headYaw') * 20; A.glasses.y = A.eye.y + R.get('headPitch') * 8;
  }
  _updateHat(init) {
    const R = this.rig, h = this.hat, A = this.anch.hat;
    const vx = (A.x - h.bx) / DT, vy = (A.y - h.by) / DT;
    if (init) { h.bvx = h.bvy = 0; h.pth = A.th; h.pw = 0; } else {
      const ax = clamp((vx - h.bvx) / DT, -3000, 3000), ay = clamp((vy - h.bvy) / DT, -3000, 3000);
      h.accx = lerp(h.accx, ax, 0.5); h.accy = lerp(h.accy, ay, 0.5);
    }
    const w = (A.th - h.pth) / DT, aa = init ? 0 : clamp((w - h.pw) / DT, -4000, 4000);
    h.bx = A.x; h.by = A.y; h.bvx = vx; h.bvy = vy; h.pth = A.th; h.pw = w; h.th = A.th;
    const c = Math.cos(A.th), s = Math.sin(A.th);
    const axl = h.accx * c + h.accy * s;
    for (let k = 0; k < 3; k++) {
      const om = HAT_W[k];
      let acc = -om * om * (h.a[k] - HAT_REST[k]) - 2 * HAT_Z[k] * om * h.av[k];
      acc += -HAT_GX[k] * axl - HAT_GY[k] * h.accy * (k === 2 ? 1 : 0.5) - HAT_GA[k] * aa * 0.2;
      if (this.reduced) { h.a[k] = HAT_REST[k]; h.av[k] = 0; continue; }
      h.av[k] += acc * DT; h.a[k] = clamp(h.a[k] + h.av[k] * DT, -1.7, 2.0);
    }
    // integrate the cone curve (cumulative angle, smooth within segments)
    let x = A.x, y = A.y, prev = A.th - Math.PI / 2, cum = prev, i = 0;
    h.ax[0] = x; h.ay[0] = y;
    for (let k = 0; k < 3; k++) {
      const next = cum + h.a[k];
      for (let m = 0; m < HAT_SUB; m++) {
        const ang = lerp(cum, next, (m + 0.5) / HAT_SUB);
        x += Math.cos(ang) * HAT_L[k] / HAT_SUB; y += Math.sin(ang) * HAT_L[k] / HAT_SUB;
        i++; h.ax[i] = x; h.ay[i] = y;
      }
      cum = next;
    }
  }
  _updateGlasses() {
    const R = this.rig, g = this.gl, A = this.anch.glasses, dt = DT;
    const vx = (A.x - g.px) / dt, vy = (A.y - g.py) / dt;
    const ax = clamp((vx - g.pvx) / dt, -2500, 2500), ay = clamp((vy - g.pvy) / dt, -2500, 2500);
    g.px = A.x; g.py = A.y; g.pvx = vx; g.pvy = vy;
    if (this.reduced) { g.x = g.y = g.r = g.vx = g.vy = g.vr = 0; return; }
    const w = 15, z = 0.32;
    g.vx += (-w * w * g.x - 2 * z * w * g.vx - 0.9 * ax) * dt; g.x = clamp(g.x + g.vx * dt, -6, 6);
    g.vy += (-w * w * g.y - 2 * z * w * g.vy - 0.9 * ay) * dt; g.y = clamp(g.y + g.vy * dt, -6, 6);
    g.vr += (-w * w * g.r - 2 * z * w * g.vr - 0.0009 * ax) * dt; g.r = clamp(g.r + g.vr * dt, -0.2, 0.2);
    void R;
  }
  _tickArms() {
    const R = this.rig, o = {x: 0, y: 0}, L = this.lantern;
    for (const id of ARM_IDS) for (const k of ['ax', 'ay']) { const i = R.idx[k + id]; R.v[i] = clamp(R.v[i], -IK_VMAX, IK_VMAX); } // slew-limit IK targets
    for (const a of this.arms) {
      const id = a.id;
      this.warp(a.restX, a.restY, o);
      a.rootX = o.x; a.rootY = o.y;
      fkPose(a, this.t, R.get('curl' + id), R.get('tap' + id), R.get('lift' + id), this.reduced ? 0 : this.tn['blend.sway']);
      const weight = clamp(R.get('aw' + id), 0, 1), w = weight > 1e-6 ? weight : 0;
      if (w > 0) solveIK(a, R.get('ax' + id), R.get('ay' + id), R.get('ab' + id), R.get('ac' + id)); else a.ikValid = false;
      followArm(a, w, this.reduced, 2.5);
      a.front = a.layer === 1; /** @type {any} */ (a).engagedW = w;
    }
    // lantern pendulum, driven by the grip's acceleration
    const ga = this.arms[ARM_IDS.indexOf(this.propArm.lantern)], gx = ga.px[NS + 2];
    const vx = (gx - L.px) / DT, ax = clamp((vx - L.pvx) / DT, -3000, 3000);
    L.px = gx; L.pvx = vx;
    if (this.reduced) { L.a = 0; L.v = 0; } else {
      L.v += (-49 * L.a - 2 * 0.14 * 7 * L.v - 0.003 * ax) * DT; L.a = clamp(L.a + L.v * DT, -0.9, 0.9);
    }
  }

  /* ---- measurements ---- */
  extent() {
    let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
    const add = (x, y, r) => { x0 = Math.min(x0, x - r); x1 = Math.max(x1, x + r); y0 = Math.min(y0, y - r); y1 = Math.max(y1, y + r); };
    for (const a of this.arms) for (let j = 0; j <= NJ; j++) add(a.px[j], a.py[j], a.hw[j] + LINE);
    const h = this.hat;
    for (let i = 0; i < HAT_N; i++) add(h.ax[i], h.ay[i], 30 * (1 - i / HAT_N) + 4);
    add(h.ax[0], h.ay[0], 96);
    const lam = this.rig.get('pLantern') > 0.05 ? this.arms[ARM_IDS.indexOf(this.propArm.lantern)] : null;
    if (lam) add(lam.px[NS + 2], lam.py[NS + 2] + 40, 34);
    add(this.anch.eye.x, this.anch.eye.y, 75);
    if (this.rig.get('sparkle') > 0.05) add(h.ax[0], h.ay[0] - 90, 80);
    return {x0, x1, y0, y1};
  }
}
ACTS.beatR = {w: 0, phases: [{dur: 0.18, body: {}, arms: {R2: {x: 120, y: -130, curl: -1.4, bend: 1}}}, {dur: 0.3, body: {}, arms: {R2: {x: 105, y: -118, curl: -1.2, bend: 1}}}, {dur: 0.2, body: {}}]};
ACTS.beatL = {w: 0, phases: [{dur: 0.18, body: {}, arms: {L2: {x: -120, y: -130, curl: 1.4, bend: 1}}}, {dur: 0.3, body: {}, arms: {L2: {x: -105, y: -118, curl: 1.2, bend: 1}}}, {dur: 0.2, body: {}}]};

/* ======================================================================== */
/* 7. DRAWING                                                               */
/* ======================================================================== */

const MANTLE_N = MANTLE_HALF.length * 2 - 2;

function pip(poly, n, x, y) { // point in polygon, poly = flat [x0,y0,...]
  let inside = false;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[2 * i], yi = poly[2 * i + 1], xj = poly[2 * j], yj = poly[2 * j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/* smooth closed curve through flat points (quadratic through midpoints) */
function traceClosed(ctx, p, n) {
  ctx.moveTo((p[2 * n - 2] + p[0]) / 2, (p[2 * n - 1] + p[1]) / 2);
  for (let k = 0; k < n; k++) {
    const k2 = (k + 1) % n;
    ctx.quadraticCurveTo(p[2 * k], p[2 * k + 1], (p[2 * k] + p[2 * k2]) / 2, (p[2 * k + 1] + p[2 * k2 + 1]) / 2);
  }
  ctx.closePath();
}

Object.assign(Character.prototype, /** @type {ThisType<any>} */ ({
  _buildBody() {
    const r = this.rng.dots;
    // mantle rest outline with a little seeded asymmetry
    this.mbase = new Float64Array(MANTLE_N * 2);
    this.mrest = new Float64Array(MANTLE_N * 2);
    const R = [], L = [];
    for (let i = 0; i < MANTLE_HALF.length; i++) {
      const end = i === 0 || i === MANTLE_HALF.length - 1, j = () => (end ? 0 : r.range(-1.6, 1.6));
      R.push([MANTLE_HALF[i][0] + j(), MANTLE_HALF[i][1] + j()]);
      L.push([-MANTLE_HALF[i][0] + j(), MANTLE_HALF[i][1] + j()]);
    }
    let k = 0;
    for (let i = 0; i < R.length; i++) { this.mbase[k++] = R[i][0]; this.mbase[k++] = R[i][1]; }
    for (let i = L.length - 2; i >= 1; i--) { this.mbase[k++] = L[i][0]; this.mbase[k++] = L[i][1]; }
    // suckers: seeded and irregular per arm, so no two arms repeat. [u along arm, size]
    for (const a of this.arms) {
      a.suckers = [];
      for (let u = r.range(0.34, 0.42); u < 0.93; u += r.range(0.055, 0.095)) {
        if (r() > 0.18) a.suckers.push([u, r.range(0.8, 1.15)]);
      }
      a.poly = new Float64Array(2 * (2 * (NJ + 1) + 1));
      a.polyN = 0;
    }
    this.G = {mp: new Float64Array(MANTLE_N * 2), mf: new Float64Array(MANTLE_N * 8), tmp: new Float64Array(2 * (2 * (NJ + 1) + 1)), line: new Float64Array(2 * (2 * (NJ + 1) + 3))};
  },

  /* ---- ink helpers ---- */
  _ink(ctx, role) {
    const v = this.ink[role];
    let col;
    if (v === KNOCK) {
      if (this._knockOK) { ctx.globalCompositeOperation = 'destination-out'; col = '#000'; } else { ctx.globalCompositeOperation = 'source-over'; col = this.ink.paper; }
    } else { ctx.globalCompositeOperation = 'source-over'; col = v; }
    ctx.fillStyle = col; ctx.strokeStyle = col;
  },
  _inkReset(ctx) { ctx.globalCompositeOperation = 'source-over'; },

  /* ---- body geometry ---- */
  _geom() {
    const G = this.G, o = {x: 0, y: 0};
    for (let i = 0; i < MANTLE_N; i++) { this.warp(this.mrest[2 * i], this.mrest[2 * i + 1], o); G.mp[2 * i] = o.x; G.mp[2 * i + 1] = o.y; }
    // the outline as actually drawn (same midpoint quadratics as traceClosed), so hit tests match what's on the page
    const p = G.mp, F = G.mf, N = MANTLE_N, S = 4; let m = 0;
    for (let i = 0; i < N; i++) {
      const i2 = (i + 1) % N, i0 = (i - 1 + N) % N;
      const sx = (p[2 * i0] + p[2 * i]) / 2, sy = (p[2 * i0 + 1] + p[2 * i + 1]) / 2, ex = (p[2 * i] + p[2 * i2]) / 2, ey = (p[2 * i + 1] + p[2 * i2 + 1]) / 2;
      for (let q = 0; q < S; q++) { const t = q / S, u = 1 - t; F[m++] = u * u * sx + 2 * u * t * p[2 * i] + t * t * ex; F[m++] = u * u * sy + 2 * u * t * p[2 * i + 1] + t * t * ey; }
    }
    for (const a of this.arms) a.polyN = this._armPoly(a, a.poly, 0);
  },
  _armPoly(a, out, j0) { // closed outline of one arm from joint j0: edge A out, round cap, edge B back
    let k = 0;
    for (let j = j0; j <= NJ; j++) { out[k++] = a.ax[j]; out[k++] = a.ay[j]; }
    let dx = a.px[NJ] - a.px[NJ - 1], dy = a.py[NJ] - a.py[NJ - 1]; const l = Math.hypot(dx, dy) || 1;
    out[k++] = a.px[NJ] + dx / l * a.hw[NJ] * 1.25; out[k++] = a.py[NJ] + dy / l * a.hw[NJ] * 1.25;
    for (let j = NJ; j >= j0; j--) { out[k++] = a.bx[j]; out[k++] = a.by[j]; }
    return k / 2;
  },
  _traceArm(ctx, a, j0) { const n = this._armPoly(a, this.G.tmp, j0); traceClosed(ctx, this.G.tmp, n); },
  _traceMantle(ctx) { traceClosed(ctx, this.G.mp, MANTLE_N); },
  /* ---- main paint (in logical units; ctx already transformed) ---- */
  _paint(ctx) {
    const lw = LINE * (this.opts.line || 1) * this.tn['blend.line'];
    this._geom();
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    // Painter's order, 2.5D: far back arms, near back arms, body, face, accessories, front arms.
    // Back roots sit deep inside the mantle, so the body hides them and they can't look detached.
    // A front arm's fill erases the body outline where it crosses, so it merges into the skirt.
    const byDepth = (p, q) => q.restY - p.restY;
    for (const a of this.arms.filter((x) => !x.front).sort((p, q) => -byDepth(p, q))) this._arm(ctx, a, lw);
    this._ink(ctx, 'fill');
    ctx.beginPath(); this._traceMantle(ctx); ctx.fill();
    this._ink(ctx, 'detail'); ctx.lineWidth = lw;
    ctx.beginPath(); this._traceMantle(ctx); ctx.stroke();
    this._inkReset(ctx);
    this._face(ctx, lw);
    this._glasses(ctx, lw);
    { // tune: the hat turns and scales about its own base, and rides up with a bigger head
      const n = this.tn, bx = this.hat.ax[0], by = this.hat.ay[0];
      ctx.save();
      ctx.translate(bx + n['hat.x'], by + n['hat.y'] + (n['body.head'] - 1) * (HAT_BASE[1] - FACE_Y));
      ctx.rotate(n['hat.rot'] * Math.PI / 180); ctx.scale(n['hat.scale'], n['hat.scale']);
      ctx.translate(-bx, -by);
      this._hat(ctx, lw);
      ctx.restore();
    }
    // Keep the tuned depth order: outer arms behind the nearer inner row.
    // Raising an IK weight must not promote a gesturing arm through its neighbour.
    const front = this.arms.filter((x) => x.front).sort((p, q) => Math.abs(q.restX) - Math.abs(p.restX) || p.idx - q.idx);
    for (const a of front) this._arm(ctx, a, lw);
    this._props(ctx, lw);
    this._inkReset(ctx);
  },

  /* first point of one edge that has left the body, so the line meets the body outline exactly */
  _edgeStart(a, ex, ey, out) {
    const M = this.G.mf, K = MANTLE_N * 4, ROOT_MAX = this.tn['blend.rootMerge']; // a front arm's line starts where it leaves the body, or at this joint if it stays over the body
    let j = 0;
    while (j < ROOT_MAX && pip(M, K, ex[j + 1], ey[j + 1])) j++;
    if (j >= ROOT_MAX) { out.j = ROOT_MAX; out.x = ex[ROOT_MAX]; out.y = ey[ROOT_MAX]; return; }
    let lo = 0, hi = 1;
    if (pip(M, K, ex[j], ey[j])) { for (let i = 0; i < 6; i++) { const m = (lo + hi) / 2; if (pip(M, K, lerp(ex[j], ex[j + 1], m), lerp(ey[j], ey[j + 1], m))) lo = m; else hi = m; } }
    else hi = 0;
    // overshoot a little into the body so the join with the outline always closes
    const dx = ex[j + 1] - ex[j], dy = ey[j + 1] - ey[j], l = Math.hypot(dx, dy) || 1, back = 3 / l;
    const t = hi - back;
    out.j = j + 1; out.x = ex[j] + dx * t; out.y = ey[j] + dy * t;
  },

  /* one complete arm: flat fill, one continuous line, suckers. No fragments, no fades. */
  _arm(ctx, a, lw) {
    const A = {j: 0, x: a.ax[0], y: a.ay[0]}, B = {j: 0, x: a.bx[0], y: a.by[0]};
    if (a.front) { this._edgeStart(a, a.ax, a.ay, A); this._edgeStart(a, a.bx, a.by, B); }
    // Fill from the attached root, even when the two edges leave the body at
    // different joints. Cutting across that run exposed triangular hem gaps.
    const n0 = this._armPoly(a, this.G.tmp, 0);
    if (!a.front && !this.tn['blend.backLine']) { // back arm: monotone silhouette, no line or suckers
      this._ink(ctx, 'fillBack'); ctx.lineWidth = lw;
      ctx.beginPath(); traceClosed(ctx, this.G.tmp, n0); ctx.fill(); ctx.stroke();
      this._inkReset(ctx);
      return;
    }
    this._ink(ctx, 'fill');
    ctx.beginPath(); traceClosed(ctx, this.G.tmp, n0); ctx.fill();
    // suckers: soft scallops biting in from the underside edge, part of the arm rather than stuck on it
    this._ink(ctx, 'detail'); ctx.lineWidth = lw * 0.45; ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [u, size] of this.ink.detail === KNOCK ? [] : a.suckers) { // knocked out they'd chew the solid silhouette
      const f = u * NJ, j = Math.min(NJ - 1, Math.floor(f)), fr = f - j;
      const hw = lerp(a.hw[j], a.hw[j + 1], fr), nx = lerp(a.nx[j], a.nx[j + 1], fr) * a.s, ny = lerp(a.ny[j], a.ny[j + 1], fr) * a.s;
      const x = lerp(a.px[j], a.px[j + 1], fr) + nx * hw * 0.98, y = lerp(a.py[j], a.py[j + 1], fr) + ny * hw * 0.98;
      const rad = (0.42 * hw + 0.3) * size, th = Math.atan2(-ny, -nx);
      ctx.moveTo(x + Math.cos(th - 1.15) * rad, y + Math.sin(th - 1.15) * rad);
      ctx.arc(x, y, rad, th - 1.15, th + 1.15);
    }
    ctx.stroke();
    // the line: edge A out, round the tip, edge B back
    const P = this.G.line; let n = 0;
    const put = (x, y) => { P[n++] = x; P[n++] = y; };
    put(A.x, A.y);
    for (let j = A.j; j <= NJ; j++) put(a.ax[j], a.ay[j]);
    const dx = a.px[NJ] - a.px[NJ - 1], dy = a.py[NJ] - a.py[NJ - 1], l = Math.hypot(dx, dy) || 1;
    put(a.px[NJ] + dx / l * a.hw[NJ] * 1.25, a.py[NJ] + dy / l * a.hw[NJ] * 1.25);
    for (let j = NJ; j >= B.j; j--) put(a.bx[j], a.by[j]);
    put(B.x, B.y);
    this._ink(ctx, 'detail'); ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(P[0], P[1]);
    for (let i = 2; i < n - 2; i += 2) ctx.quadraticCurveTo(P[i], P[i + 1], (P[i] + P[i + 2]) / 2, (P[i + 1] + P[i + 3]) / 2);
    ctx.lineTo(P[n - 2], P[n - 1]);
    ctx.stroke();
    this._inkReset(ctx);
  },

  /* ---- face: cartoon and minimal. Solid eyes change shape, brows are short dashes, the mouth is a simple shape ---- */
  _face(ctx, lw) {
    const R = this.rig, A = this.anch.eye, yaw = R.get('headYaw'), pit = R.get('headPitch');
    const xs = 1 - 0.1 * yaw * yaw, bl = this.bl.v;
    const px = (d) => yaw * 18 * d, py = (d) => pit * 10 * d;
    ctx.save();
    ctx.translate(A.x, A.y); ctx.rotate(A.roll); ctx.translate(0, this.tn['face.y']); ctx.scale(this.tn['body.head'], this.tn['body.head']); ctx.scale(xs, 1);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let e = 0; e < 2; e++) {
      const sg = e === 0 ? -1 : 1, S = e === 0 ? 'L' : 'R', inner = -sg;
      const ex = sg * 27 + px(1), ey = py(1), A_ = R.get('browA' + S);
      this._eye(ctx, lw, ex + R.get('gazeX') * 5.5 + yaw * 2.2, ey + R.get('gazeY') * 5, R.get('lidU' + S), R.get('lidL' + S), bl, A_, inner);
      // brow: a short dash above the rim
      const by = -36 + py(1) - R.get('browY' + S) * 8, mx = ex + inner * 1;
      this._ink(ctx, 'detail'); ctx.lineWidth = lw * 2;
      ctx.beginPath(); ctx.moveTo(mx + inner * 9, by - A_ * 5); ctx.lineTo(mx - inner * 9, by + A_ * 2.5); ctx.stroke();
    }
    this._cheeks(ctx, lw, px(0.9), py(0.9));
    this._mouth(ctx, lw, px(0.85), 37 + py(0.85));
    ctx.restore(); this._inkReset(ctx);
  },

  /* one solid eye. Lids carve the shape directly, so there is no sclera, iris or lid skin. */
  _eye(ctx, lw, ix, iy, lidU, lidL, bl, slant, inner) {
    const size = (1 + 0.28 * this.rig.get('pupil')) * (1 + 0.32 * Math.max(0, -lidU));
    const rx = 11.5 * size, ry = 13 * size, c = clamp(lidU + (1 - lidU) * bl, 0, 1), lo = clamp(lidL, 0, 1);
    const topY = (x) => iy - ry * 1.02 + c * ry * 2.04 - slant * 4 * (x / rx) * inner;
    const botY = (x) => iy + ry * (1.02 - lo * 0.85) - lo * ry * 0.85 * (1 - (x / rx) * (x / rx));
    const N = 24, pts = [];
    let open = 0;
    for (let i = 0; i < N; i++) {
      const a = (i / N) * TAU, x = Math.cos(a) * rx, y = iy + Math.sin(a) * ry;
      pts.push(ix + x, clamp(y, topY(x), Math.max(topY(x), botY(x))));
    }
    for (let i = -4; i <= 4; i++) { const x = (i / 4) * rx * 0.8; open = Math.max(open, botY(x) - topY(x)); }
    if (open < 3 || c > 0.9) { // closed: one curved line, arched when happy
      const bow = lo > 0.2 ? -4 : 3, y = iy + (lo > 0.2 ? 1 : 2);
      this._ink(ctx, 'eye'); ctx.lineWidth = lw * 1.7;
      ctx.beginPath(); ctx.moveTo(ix - rx * 0.9, y); ctx.quadraticCurveTo(ix, y + bow * 2, ix + rx * 0.9, y); ctx.stroke();
      return;
    }
    this._ink(ctx, 'eye');
    ctx.beginPath();
    for (let i = 0; i < N; i++) i ? ctx.lineTo(pts[2 * i], pts[2 * i + 1]) : ctx.moveTo(pts[0], pts[1]);
    ctx.closePath(); ctx.fill();
    if (open > ry) { // one small highlight keeps the eye friendly
      this._ink(ctx, 'eyeHi'); ctx.beginPath(); ctx.arc(ix - rx * 0.3, Math.max(iy - ry * 0.34, topY(0) + 4), 3 * size, 0, TAU); ctx.fill();
    }
  },

  _cheeks(ctx, lw, ox, oy) {
    const bl = clamp(this.rig.get('blush'), 0, 1.2);
    if (this.ink.crayon && bl > 0.3) { // flat: blush is three ticks, never a tint
      this._ink(ctx, 'mark'); ctx.lineWidth = lw * 0.8; ctx.lineCap = 'round'; ctx.beginPath();
      for (const sg of [-1, 1]) for (let k = -1; k <= 1; k++) {
        const x = sg * 43 + ox + k * 5.5, y = 27 + oy;
        ctx.moveTo(x + 2, y - 3.5); ctx.lineTo(x - 2, y + 3.5);
      }
      ctx.stroke();
    }
  },

  /* a line when closed, one rounded shape when open. Plain teeth band and tongue only in a wide-open mouth. */
  _mouth(ctx, lw, ox, oy) {
    const R = this.rig;
    const press = clamp(R.get('sPress'), 0, 1), fv = clamp(R.get('sFv'), 0, 1);
    const smile = R.get('mSmile') + R.get('sSm') - 0.45 * press;
    const open = clamp(R.get('mOpen') + R.get('sOpen'), 0, 1.25);
    const pk = clamp(R.get('mPucker') + R.get('sPk'), 0, 1);
    const w = 21 * clamp(R.get('mWidth') * R.get('sW'), 0.25, 1.8) * (1 - 0.42 * pk);
    const asym = R.get('mAsym'), tongue = clamp(R.get('mTongue') + R.get('sTg'), 0, 1.2);
    const H = open * 22, uy = -H * 0.36, ly = uy + H, mid = (uy + ly) / 2;
    const base = -smile * 8 * (1 - pk), cyL = base + asym * 4.5, cyR = base - asym * 4.5;
    const N = 16, cy = (s) => lerp(cyL, cyR, (s + 1) / 2);
    const ell = (s) => Math.sqrt(Math.max(0, 1 - s * s));
    const Yu = (s) => lerp(uy + (cy(s) - uy) * s * s, mid - (H / 2) * ell(s), pk);
    const Yl = (s) => lerp(ly + (cy(s) - ly) * s * s, mid + (H / 2) * ell(s), pk);
    ctx.save(); ctx.translate(ox, oy);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    if (open > 0.06 || fv > 0.4) {
      const shape = () => { ctx.beginPath(); for (let i = 0; i <= N; i++) { const s = i / N * 2 - 1; i ? ctx.lineTo(s * w, Yu(s)) : ctx.moveTo(s * w, Yu(s)); } for (let i = N; i >= 0; i--) { const s = i / N * 2 - 1; ctx.lineTo(s * w, Yl(s)); } ctx.closePath(); };
      ctx.save(); shape(); ctx.clip();
      this._ink(ctx, 'cavity'); ctx.fillRect(-w - 2, -24, w * 2 + 4, 60);
      if (open > 0.42 && pk < 0.5) { // one plain teeth band
        const th = Math.min(open * 7, H * 0.32);
        this._ink(ctx, 'teeth'); ctx.beginPath();
        for (let i = 0; i <= N; i++) { const s = i / N * 2 - 1; i ? ctx.lineTo(s * w, Yu(s) - 1) : ctx.moveTo(s * w, Yu(s) - 1); }
        for (let i = N; i >= 0; i--) { const s = i / N * 2 - 1; ctx.lineTo(s * w, Yu(s) + th); }
        ctx.closePath(); ctx.fill();
      }
      if (open > 0.3 && pk < 0.5 || tongue > 0.6) {
        this._ink(ctx, 'tongue'); ctx.beginPath(); ctx.ellipse(asym * 2, ly - 1 - tongue * 2, w * 0.46, Math.max(2, H * 0.28), 0, 0, TAU); ctx.fill();
      }
      ctx.restore();
      this._ink(ctx, 'detail'); ctx.lineWidth = lw * 1.1; shape(); ctx.stroke();
    } else {
      this._ink(ctx, 'detail'); ctx.lineWidth = lw * (1.4 + 0.4 * press);
      ctx.beginPath(); for (let i = 0; i <= N; i++) { const s = i / N * 2 - 1, y = cy(s) + (0 - cy(s)) * (1 - s * s); i ? ctx.lineTo(s * w, y) : ctx.moveTo(s * w, y); } ctx.stroke();
    }
    ctx.restore();
  },

  /* ---- accessories ---- */
  _glasses(ctx, lw) {
    const R = this.rig, A = this.anch.eye, g = this.gl, yaw = R.get('headYaw'), pit = R.get('headPitch');
    const push = clamp(R.get('glPush'), 0, 1.2);
    const gx = yaw * 20 + g.x + R.get('glX'), gy = pit * 11 + g.y + R.get('glY') - push * 5;
    const rot = g.r + R.get('glTilt') - push * 0.07, xs = 1 - 0.1 * yaw * yaw;
    ctx.save();
    ctx.translate(A.x, A.y); ctx.rotate(A.roll); ctx.translate(0, this.tn['face.y']); ctx.scale(this.tn['body.head'], this.tn['body.head']); ctx.scale(xs, 1); ctx.translate(gx, gy); ctx.rotate(rot);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const rim = (kn) => {
      ctx.lineWidth = lw * 1.5 + kn;
      ctx.beginPath(); ctx.arc(-28, 0, 23, 0, TAU); ctx.moveTo(51, 0); ctx.arc(28, 0, 23, 0, TAU); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-4.6, -3); ctx.quadraticCurveTo(0, -8.5, 4.6, -3); ctx.stroke();
      const lL = 12 + yaw * 7, lR = 12 - yaw * 7;
      ctx.beginPath(); ctx.moveTo(-51, -2); ctx.lineTo(-51 - lL, -0.5); ctx.moveTo(51, -2); ctx.lineTo(51 + lR, -0.5); ctx.stroke();
    };
    if (this.ink.glass !== this.ink.fill && this.ink.theme === 'solid') { this._ink(ctx, 'detail'); rim(2.6); } // knockout halo on solid
    this._ink(ctx, 'glass'); rim(0);
    ctx.restore(); this._inkReset(ctx);
  },

  _hat(ctx, lw) {
    const h = this.hat, th = this.anch.hat.th, pit = this.rig.get('headPitch'), c = Math.cos(th), s = Math.sin(th);
    const bx = h.ax[0], by = h.ay[0], N = HAT_N;
    const hwAt = (i) => 1.4 + 49 * Math.pow(1 - i / (N - 1), 0.95);
    // brim
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.save(); ctx.translate(bx, by); ctx.rotate(th);
    ctx.beginPath(); ctx.ellipse(0, 1, 93 * this.tn['hat.brim'], 15.5 - pit * 4, 0, 0, TAU);
    this._ink(ctx, 'hatLine'); ctx.lineWidth = lw * 1.6; ctx.stroke(); this._ink(ctx, 'hatFill'); ctx.fill();
    this._ink(ctx, 'hatDetail'); ctx.lineWidth = lw * 0.5; ctx.beginPath(); ctx.ellipse(0, 2.6, 86 * this.tn['hat.brim'], 11.5 - pit * 3, 0, 0.18, Math.PI - 0.18); ctx.stroke(); // underside edge
    ctx.restore();
    // cone: tapered strip along the soft chain
    const L = new Float64Array(2 * N), Rr = new Float64Array(2 * N);
    for (let i = 0; i < N; i++) {
      const p = Math.max(0, i - 1), q = Math.min(N - 1, i + 1);
      let tx = h.ax[q] - h.ax[p], ty = h.ay[q] - h.ay[p]; const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const w = hwAt(i);
      L[2 * i] = h.ax[i] - ty * w; L[2 * i + 1] = h.ay[i] + tx * w; Rr[2 * i] = h.ax[i] + ty * w; Rr[2 * i + 1] = h.ay[i] - tx * w;
    }
    const cone = (i0, i1, grow) => {
      ctx.beginPath();
      ctx.moveTo(L[2 * i0] - 0, L[2 * i0 + 1]);
      for (let i = i0 + 1; i <= i1; i++) ctx.lineTo(L[2 * i], L[2 * i + 1]);
      if (i1 === N - 1) ctx.lineTo(h.ax[N - 1], h.ay[N - 1]);
      for (let i = i1; i >= i0; i--) ctx.lineTo(Rr[2 * i], Rr[2 * i + 1]);
      ctx.closePath(); void grow;
    };
    // smooth the full cone edge with quadratic curves
    ctx.beginPath(); ctx.moveTo(L[0], L[1]);
    for (let i = 1; i < N - 1; i++) ctx.quadraticCurveTo(L[2 * i], L[2 * i + 1], (L[2 * i] + L[2 * i + 2]) / 2, (L[2 * i + 1] + L[2 * i + 3]) / 2);
    ctx.lineTo(h.ax[N - 1], h.ay[N - 1]);
    for (let i = N - 2; i >= 1; i--) ctx.quadraticCurveTo(Rr[2 * i], Rr[2 * i + 1], (Rr[2 * i] + Rr[2 * i - 2]) / 2, (Rr[2 * i + 1] + Rr[2 * i - 1]) / 2);
    ctx.lineTo(Rr[0], Rr[1]); ctx.closePath();
    this._ink(ctx, 'hatLine'); ctx.lineWidth = lw * 1.6; ctx.stroke(); this._ink(ctx, 'hatFill'); ctx.fill();
    // band
    const bi = 3;
    this._ink(ctx, 'hatBand'); cone(0, bi); ctx.fill();
    this._ink(ctx, 'hatLine'); ctx.lineWidth = lw * 0.6; cone(0, bi); ctx.stroke();
    // front lip of the brim wraps the forehead
    ctx.save(); ctx.translate(bx, by); ctx.rotate(th);
    this._ink(ctx, 'hatLine'); ctx.lineWidth = lw * 1.6;
    ctx.beginPath(); ctx.ellipse(0, 1, 93 * this.tn['hat.brim'], 15.5 - pit * 4, 0, 0.12, Math.PI - 0.12); ctx.stroke();
    ctx.restore();
    void c; void s;
    // celebration marks
    const sp = this.rig.get('sparkle');
    if (sp > 0.05) {
      const t = this.t; this._ink(ctx, 'mark'); ctx.lineWidth = lw * 1.1; ctx.beginPath();
      const tipx = h.ax[N - 1], tipy = h.ay[N - 1];
      for (let k = 0; k < 9; k++) {
        const a = -Math.PI / 2 + (k - 4) * 0.42 + Math.sin(t * 5 + k) * 0.05, r0 = 96 + (k % 2) * 16 + Math.sin(t * 9 + k * 2) * 5, r1 = r0 + (10 + (k % 3) * 4) * clamp(sp, 0, 1); // rays grow in, flat ink
        ctx.moveTo(bx + Math.cos(a) * r0 * 1.15, by - 40 + Math.sin(a) * r0 * 1.1); ctx.lineTo(bx + Math.cos(a) * r1 * 1.15, by - 40 + Math.sin(a) * r1 * 1.1);
      }
      ctx.stroke(); void tipx; void tipy;
    }
    this._inkReset(ctx);
  },

  /* ---- props held at arm tips ---- */
  _props(ctx, lw) {
    const R = this.rig, pl = clamp(R.get('pLantern'), 0, 1.1), pp = clamp(R.get('pPage'), 0, 1.1);
    if (pp > 0.02) {
      const [i1, i2] = this.propArm.page, a1 = this.arms[ARM_IDS.indexOf(i1)], a2 = this.arms[ARM_IDS.indexOf(i2)];
      const x1 = a1.px[NS], y1 = a1.py[NS], x2 = a2.px[NS], y2 = a2.py[NS];
      const d = Math.hypot(x2 - x1, y2 - y1), ang = Math.atan2(y2 - y1, x2 - x1), hw = Math.max(d / 2 + 3, 50), hh = hw * 1.15;
      ctx.save(); ctx.translate((x1 + x2) / 2, (y1 + y2) / 2 - 2); ctx.rotate(ang); ctx.scale(pp, pp);
      ctx.beginPath(); ctx.moveTo(-hw, -hh * 0.55); ctx.quadraticCurveTo(0, -hh * 0.55 - 5, hw, -hh * 0.55); ctx.lineTo(hw - 2, hh * 0.45); ctx.quadraticCurveTo(0, hh * 0.45 + 4, -hw + 2, hh * 0.45); ctx.closePath();
      this._ink(ctx, 'prop'); ctx.lineWidth = lw * 1.5; ctx.lineJoin = 'round'; ctx.stroke(); this._ink(ctx, 'propFill'); ctx.fill();
      this._ink(ctx, 'prop'); ctx.lineWidth = lw * 0.5; ctx.beginPath();
      for (let i = 0; i < 5; i++) { const y = -hh * 0.55 + 38 + i * 9, x0 = -hw + 11, x1_ = hw - 12 - ((i * 37) % 22); ctx.moveTo(x0, y); ctx.lineTo(x1_, y); }
      ctx.stroke();
      this._ink(ctx, 'prop'); ctx.lineWidth = lw; ctx.beginPath(); // tiny hat-and-glasses doodle
      ctx.moveTo(-14, -hh * 0.55 + 26); ctx.lineTo(-6, -hh * 0.55 + 8); ctx.lineTo(2, -hh * 0.55 + 26); ctx.moveTo(-18, -hh * 0.55 + 26); ctx.lineTo(6, -hh * 0.55 + 26);
      ctx.moveTo(17, -hh * 0.55 + 21); ctx.arc(13, -hh * 0.55 + 21, 4, 0, TAU); ctx.moveTo(29, -hh * 0.55 + 21); ctx.arc(25, -hh * 0.55 + 21, 4, 0, TAU); ctx.stroke();
      ctx.restore();
      // fingers curl over the page edge: redraw the tails in front
      for (const a of [a1, a2]) {
        this._ink(ctx, 'line'); ctx.lineWidth = lw * 2; ctx.beginPath(); this._traceArm(ctx, a, NS - 1); ctx.stroke();
        this._ink(ctx, 'fill'); ctx.beginPath(); this._traceArm(ctx, a, NS - 1); ctx.fill();
      }
    }
    if (pl > 0.02) {
      const a = this.arms[ARM_IDS.indexOf(this.propArm.lantern)], gx = a.px[NS + 2], gy = a.py[NS + 2], t = this.t, fl = this.reduced ? 1 : 1 + 0.07 * Math.sin(t * 23) + 0.04 * Math.sin(t * 37);
      ctx.save(); ctx.translate(gx, gy); ctx.rotate(this.lantern.a); ctx.scale(pl, pl);
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      this._ink(ctx, 'prop'); ctx.lineWidth = lw * 1.1;
      ctx.beginPath(); ctx.arc(0, 4, 3.6, 0, TAU); ctx.moveTo(0, 7.6); ctx.lineTo(0, 14); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-12, 21); ctx.lineTo(-5, 14); ctx.lineTo(5, 14); ctx.lineTo(12, 21); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.rect(-10, 21, 20, 26); this._ink(ctx, 'propFill'); ctx.fill();
      this._ink(ctx, 'prop'); ctx.lineWidth = lw * 1.2; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-3.4, 21); ctx.lineTo(-3.4, 47); ctx.moveTo(3.4, 21); ctx.lineTo(3.4, 47); ctx.lineWidth = lw * 0.6; ctx.stroke();
      ctx.fillRect(-13, 47, 26, 4);
      this._ink(ctx, 'mark'); ctx.beginPath(); ctx.moveTo(0, 41 - 17 * fl); ctx.quadraticCurveTo(7, 36, 0, 44.5); ctx.quadraticCurveTo(-7, 36, 0, 41 - 17 * fl); ctx.fill();
      this._ink(ctx, 'mark'); ctx.lineWidth = lw * 0.8; ctx.beginPath();
      for (let k = 0; k < 8; k++) { const an = -Math.PI * 0.95 + k * (Math.PI * 1.9 / 7); ctx.moveTo(Math.cos(an) * 30, 33 + Math.sin(an) * 30); ctx.lineTo(Math.cos(an) * (31 + 9 * fl), 33 + Math.sin(an) * (31 + 9 * fl)); }
      ctx.stroke();
      ctx.restore();
    }
    this._inkReset(ctx);
  },

  /* ---- top-level draw, layer handling, debug ---- */
  _layer(w, h) {
    const mk = this.opts.createCanvas || ((ww, hh) => (typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(ww, hh) : typeof document !== 'undefined' ? Object.assign(document.createElement('canvas'), {width: ww, height: hh}) : null));
    if (!this._lay || this._lay.width !== w || this._lay.height !== h) { try { this._lay = mk(w, h); } catch (e) { this._lay = null; } }
    return this._lay;
  },
  draw(ctx, v = {}) {
    const sc = v.scale === undefined ? 1 : v.scale, ox = v.x || 0, oy = v.y || 0, dpr = v.dpr || 1;
    const wantLayer = this.opts.layer === true || (this.opts.layer !== false && this.ink.knock);
    let drawn = false;
    if (wantLayer) {
      const W = Math.max(2, Math.ceil((LOGICAL.x1 - LOGICAL.x0) * sc * dpr)), Hh = Math.max(2, Math.ceil((LOGICAL.y1 - LOGICAL.y0) * sc * dpr));
      const L = this._layer(W, Hh), lc = L && L.getContext && L.getContext('2d');
      if (lc) {
        lc.setTransform(1, 0, 0, 1, 0, 0); lc.clearRect(0, 0, W, Hh);
        lc.setTransform(sc * dpr, 0, 0, sc * dpr, -LOGICAL.x0 * sc * dpr, -LOGICAL.y0 * sc * dpr);
        this._knockOK = true; this._paint(lc);
        ctx.save(); ctx.drawImage(L, ox + LOGICAL.x0 * sc, oy + LOGICAL.y0 * sc, (LOGICAL.x1 - LOGICAL.x0) * sc, (LOGICAL.y1 - LOGICAL.y0) * sc); ctx.restore();
        drawn = true;
      }
    }
    if (!drawn) { this._knockOK = false; ctx.save(); ctx.translate(ox, oy); ctx.scale(sc, sc); this._paint(ctx); ctx.restore(); }
    if (v.debug) { ctx.save(); ctx.translate(ox, oy); ctx.scale(sc, sc); this._debug(ctx); ctx.restore(); }
  },
  _debug(ctx) {
    const R = this.rig;
    ctx.save(); ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1; ctx.lineWidth = 0.8;
    ctx.strokeStyle = '#D6402F'; ctx.setLineDash && ctx.setLineDash([4, 4]); ctx.beginPath(); ctx.rect(LOGICAL.x0, LOGICAL.y0, LOGICAL.x1 - LOGICAL.x0, LOGICAL.y1 - LOGICAL.y0); ctx.stroke(); ctx.setLineDash && ctx.setLineDash([]);
    for (const a of this.arms) {
      const w = R.get('aw' + a.id);
      ctx.strokeStyle = w > 0.05 ? '#D6402F' : '#0B4A9E'; ctx.fillStyle = ctx.strokeStyle; ctx.lineWidth = 0.9;
      ctx.beginPath(); for (let j = 0; j <= NJ; j++) j ? ctx.lineTo(a.px[j], a.py[j]) : ctx.moveTo(a.px[j], a.py[j]); ctx.stroke();
      for (let j = 0; j <= NJ; j++) { ctx.beginPath(); ctx.arc(a.px[j], a.py[j], j === NS ? 2.6 : 1.1, 0, TAU); ctx.fill(); }
      if (w > 0.05) { ctx.beginPath(); ctx.moveTo(a.ikTx - 6, a.ikTy); ctx.lineTo(a.ikTx + 6, a.ikTy); ctx.moveTo(a.ikTx, a.ikTy - 6); ctx.lineTo(a.ikTx, a.ikTy + 6); ctx.stroke(); }
    }
    const h = this.hat; ctx.strokeStyle = '#0B1C3D'; ctx.beginPath(); for (let i = 0; i < HAT_N; i++) i ? ctx.lineTo(h.ax[i], h.ay[i]) : ctx.moveTo(h.ax[i], h.ay[i]); ctx.stroke();
    const e = this.anch.eye; ctx.beginPath(); ctx.arc(e.x, e.y, 3, 0, TAU); ctx.stroke();
    ctx.restore();
  },
}));

/* ======================================================================== */
/* 8. API                                                                   */
/* ======================================================================== */

export {Character};

/* Where to put logical (0,0) so the safe box fits a w*h area with a margin. */
export function fitBox(w, h, pad = 0.02) {
  const bw = LOGICAL.x1 - LOGICAL.x0, bh = LOGICAL.y1 - LOGICAL.y0;
  const scale = Math.min(w * (1 - 2 * pad) / bw, h * (1 - 2 * pad) / bh);
  return {scale, x: w / 2 - (LOGICAL.x0 + LOGICAL.x1) / 2 * scale, y: h / 2 - (LOGICAL.y0 + LOGICAL.y1) / 2 * scale};
}

/*
 * createPolvera({canvas, theme, seed, pointer, reducedMotion, fill, hat, crayon, createCanvas})
 * Everything works without a canvas: call step(dt) and draw(ctx, {x, y, scale}) yourself.
 */
export function createPolvera(opts = {}) {
  const ch = new Character(opts);
  const g = globalThis;
  const canvas = opts.canvas || null;
  let running = false, raf = 0, last = null, visible = true, pageHidden = false;
  let view = {x: 0, y: 0, scale: 1, dpr: 1, w: 0, h: 0};
  const cleanup = [];

  const measure = () => {
    if (!canvas) return;
    const dpr = Math.min(g.devicePixelRatio || 1, 3);
    const r = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : {width: canvas.width, height: canvas.height};
    const w = Math.max(1, r.width || canvas.clientWidth || canvas.width), h = Math.max(1, r.height || canvas.clientHeight || canvas.height);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const f = fitBox(w, h);
    view = {x: f.x, y: f.y, scale: f.scale, dpr, w, h};
  };
  const render = () => {
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height); // transparent: the page shows through
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    /** @type {any} */ (ch).draw(ctx, {x: view.x, y: view.y, scale: view.scale, dpr: view.dpr, debug: api.debug});
  };
  const frame = (ts) => {
    if (!running) return;
    raf = g.requestAnimationFrame(frame);
    const now = ts / 1000;
    const dt = last === null ? 0 : now - last;
    last = now;
    if (!visible || pageHidden) return;
    ch.step(dt);
    render();
  };
  const toLogical = (e) => {
    const r = canvas.getBoundingClientRect();
    return [(e.clientX - r.left - view.x) / view.scale, (e.clientY - r.top - view.y) / view.scale];
  };
  const listen = (target, type, fn) => { target.addEventListener(type, fn); cleanup.push(() => target.removeEventListener(type, fn)); };

  const api = {
    debug: false,
    character: ch,
    start() {
      if (running) return api;
      running = true; last = null;
      if (canvas) {
        measure();
        if (g.ResizeObserver) { const ro = new g.ResizeObserver(() => { measure(); render(); }); ro.observe(canvas); cleanup.push(() => ro.disconnect()); }
        if (g.IntersectionObserver) { const io = new g.IntersectionObserver((es) => { visible = es[es.length - 1].isIntersecting; last = null; }); io.observe(canvas); cleanup.push(() => io.disconnect()); }
        if (g.document && g.document.addEventListener) { const vc = () => { pageHidden = g.document.hidden; last = null; }; listen(g.document, 'visibilitychange', vc); }
        if (opts.pointer && canvas.addEventListener) {
          listen(canvas, 'pointermove', (e) => { const p = toLogical(e); ch.pointerAt(p[0], p[1]); });
          listen(canvas, 'pointerleave', () => ch.pointerAt(null));
          listen(canvas, 'click', () => ch.poke());
        }
      }
      if (g.requestAnimationFrame) raf = g.requestAnimationFrame(frame);
      return api;
    },
    stop() {
      running = false;
      if (raf && g.cancelAnimationFrame) g.cancelAnimationFrame(raf);
      raf = 0;
      while (cleanup.length) cleanup.pop()();
      return api;
    },
    step(dt) { ch.step(dt); return api; },
    draw(ctx, v) { /** @type {any} */ (ch).draw(ctx, v); return api; },
    render() { measure(); render(); return api; },
    emote: (n, o) => ch.emote(n, o),
    express: (n, o) => ch.express(n, o),
    say: (t, o) => ch.say(t, o),
    mouth: (m, o) => ch.mouth(m, o),
    lookAt: (x, y, o) => ch.lookAt(x, y, o),
    reach: (id, o) => ch.reach(id, o),
    release: (id) => ch.release(id),
    poke: () => ch.poke(),
    pointerAt: (x, y) => ch.pointerAt(x, y),
    schedule: (list) => ch.schedule(list),
    setTheme: (t) => ch.setTheme(t),
    setTune: (t) => ch.setTune(t),
    tune: () => ({...ch.tn}),
    on: (type, fn) => ch.on(type, fn),
    state: () => ch.state(),
    params: () => ch.params(),
    skeleton: () => ch.skeleton(),
    extent: () => ch.extent(),
    setReducedMotion(v) { ch.reduced = !!v; },
    EMOTES, EXPRESSIONS,
  };
  return api;
}

/*
 * Deterministic frame for video (Remotion etc). Same arguments, same pixels.
 * Keeps a cached simulation and steps it forward only; if `t` goes backwards it
 * rebuilds from zero and re-simulates. Time is quantised to the 1/120 s sim tick.
 *   timeline: [{t, emote, express, say, lookAt:[x,y], reach, release, poke, theme}]
 */
let _cache = null;
/**
 * @param {any} ctx
 * @param {Record<string, any>} [opts] see the option list above
 */
export function renderFrame(ctx, {t = 0, fps = 30, width = 1280, height = 720, seed = 1, theme = 'paper', timeline = [], reducedMotion = false, fill, hat, crayon, tune, createCanvas, pad = 0.02, clear = true, debug = false} = {}) {
  const key = `${seed}|${theme}|${reducedMotion}|${fill || ''}|${hat || ''}|${crayon ? 1 : 0}|${tune ? JSON.stringify(tune) : ''}`;
  const tlRef = timeline;
  let rebuild = !_cache || _cache.key !== key;
  if (!rebuild && _cache.tlRef !== tlRef) {
    const json = JSON.stringify(tlRef);
    if (json !== _cache.tlJson) rebuild = true; else _cache.tlRef = tlRef;
  }
  const frameT = fps ? Math.round(t * fps) / fps : t;
  const target = Math.max(0, Math.round(frameT / DT));
  if (!rebuild && _cache.ch.ticks > target) rebuild = true;
  if (rebuild) {
    const ch = new Character({seed, theme, reducedMotion, fill, hat, crayon, tune, createCanvas});
    ch.schedule(tlRef);
    _cache = {key, tlRef, tlJson: JSON.stringify(tlRef), ch};
  }
  const ch = _cache.ch;
  ch.stepTicks(target - ch.ticks);
  if (clear) { ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, ctx.canvas ? ctx.canvas.width : width, ctx.canvas ? ctx.canvas.height : height); ctx.restore(); }
  const f = fitBox(width, height, pad);
  ch.draw(ctx, {x: f.x, y: f.y, scale: f.scale, debug});
  return ch;
}
export function resetRenderCache() { _cache = null; }
