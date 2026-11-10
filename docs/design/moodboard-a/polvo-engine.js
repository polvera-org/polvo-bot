/*
 * polvo-engine.js : moodboard A prototype of the unified Polvo character engine.
 *
 * ONE grammar draws Polvo and every agent avatar:
 *   body      one flat head shape (superellipse), one solid colour
 *   tentacles thick round-capped strokes in the SAME colour, so the silhouette reads as one thing
 *   face      dot eyes + line mouth, always ink, always on the body
 *   accessory at most one, in the page's text colour
 *
 * No gradients, no outlines, no shadows, no opacity, no grain.
 *
 * Classic script (no ES module): attaches to window.PolvoEngine. Also loadable from node
 * (module.exports) so the geometry can be checked without a browser.
 *
 * Coordinates: 100 x 100 user space, y down. Angles in degrees, 0 = right, 90 = down.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PolvoEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var INK = '#252422';
  var SKY = '#48cae4';
  var DEG = Math.PI / 180;
  var TAU = Math.PI * 2;
  var NS = 'http://www.w3.org/2000/svg';

  /* ------------------------------------------------------------------ */
  /* 1. Tables (designers: tune these)                                   */
  /* ------------------------------------------------------------------ */

  /* Team crayons. Sky is Polvo's alone and is not in this list. */
  var COLORS = [
    { id: 'coral', hex: '#ff8a5c' },
    { id: 'sun', hex: '#ffc247' },
    { id: 'moss', hex: '#b5d44c' },
    { id: 'leaf', hex: '#6fcf7f' },
    { id: 'lilac', hex: '#a99cf5' },
    { id: 'rose', hex: '#ff8fb0' },
    { id: 'sand', hex: '#cdbb9f' },
    { id: 'stone', hex: '#b3bcb0' }
  ];

  /* Head shapes: radius multipliers, taper (>0 wider at the bottom), squareness. */
  var HEADS = {
    polvo: { rx: 0.98, ry: 1.05, taper: -0.035, n: 2.3 },
    round: { rx: 1.0, ry: 1.0, taper: 0.0, n: 2.35 },
    tall: { rx: 0.9, ry: 1.07, taper: 0.05, n: 2.3 },
    wide: { rx: 1.08, ry: 0.92, taper: 0.0, n: 2.5 },
    bulb: { rx: 1.0, ry: 1.02, taper: -0.1, n: 2.3 },
    bell: { rx: 0.96, ry: 1.0, taper: 0.11, n: 2.4 }
  };

  var ACCESSORIES = ['none', 'glasses', 'cap', 'beret', 'visor', 'headset', 'pencil', 'sprout'];

  var ROLES = [
    { id: 'content', title: 'Content lead', acc: 'pencil', job: 'Drafts posts, newsletters and pages in your voice.' },
    { id: 'engineering', title: 'Engineering lead', acc: 'cap', job: 'Plans the build, writes the code, tests it before saying done.' },
    { id: 'finance', title: 'Finance', acc: 'visor', job: 'Tracks invoices and subscriptions. Never moves money without you.' },
    { id: 'research', title: 'Scout', acc: 'glasses', job: 'Finds sources, checks facts, shows where each one came from.' },
    { id: 'support', title: 'Ops & support', acc: 'headset', job: 'Sorts the inbox, drafts replies, keeps routines running.' },
    { id: 'design', title: 'Design', acc: 'beret', job: 'Makes pages, images and layouts. You approve every one.' }
  ];

  var NAMES = ['Bia', 'Rui', 'Teo', 'Lia', 'Davi', 'Ines', 'Caju', 'Pipa', 'Sol', 'Mar', 'Otto', 'Juno',
    'Nina', 'Hugo', 'Cora', 'Luca', 'Iris', 'Rafa', 'Dora', 'Kai', 'Lola', 'Beto', 'Tina', 'Vito',
    'Remo', 'Olga', 'Zeca', 'Mila', 'Duda', 'Gil'];

  /*
   * Detail tiers. Each one is designed at its smallest pixel size so the face keeps its budget:
   * the smaller the avatar, the bigger the head and the fewer, thicker tentacles.
   *   full  >= 80px   8 tentacles (2 hands + 6 legs)
   *   mid   45-79px   6 tentacles (2 hands + 4 legs)
   *   small 29-44px   4 tentacles (the outer pair doubles as hands)
   *   tiny  <= 28px   4 nubs; this is also the app icon drawing
   * Arms are written for the right side and mirrored. pose = what the "hand" arm does.
   */
  var TIERS = {
    full: {
      head: { cx: 50, cy: 36, rx: 22.5, ry: 23.5 },
      sw: 7.6, eyeR: 2.8, gap: 8.8, line: 2.4, mouthW: 5.4, depth: 2.3, eyeY: 0.14, mouthY: 0.5,
      swayLeg: 7, swayHand: 5, glyphs: 'all', glyphU: 1.2, glyphDx: 9, glyphY: 9.6,
      hand: { root: [63, 48] },
      legs: [
        { root: [61, 53], a0: 38, bend: 22, curl: -50, len: 40 },
        { root: [57.5, 55], a0: 62, bend: 10, curl: -40, len: 37 },
        { root: [53.2, 56], a0: 83, bend: -4, curl: -30, len: 34 }
      ],
      poses: {
        rest: { a0: 5, bend: -70, curl: -140, len: 40 },
        up: { a0: -38, bend: -48, curl: 14, len: 42 },
        temple: { a0: -8, bend: -75, curl: -70, len: 40 },
        type: { a0: 24, bend: 30, curl: -70, len: 31 },
        vee: { a0: -26, bend: -30, curl: -55, len: 40 },
        droop: { a0: 46, bend: 40, curl: 20, len: 34 },
        gesture: { a0: -12, bend: -55, curl: -80, len: 40 },
        hold: { a0: 14, bend: -40, curl: 0, len: 21 }
      },
      pencil: { len: 32, thick: 6 }
    },
    mid: {
      head: { cx: 50, cy: 37, rx: 25.5, ry: 26 },
      sw: 9.6, eyeR: 3.5, gap: 10.6, line: 3.4, mouthW: 6.8, depth: 2.8, eyeY: 0.12, mouthY: 0.5,
      swayLeg: 6, swayHand: 5, glyphs: 'all', glyphU: 1.25, glyphDx: 8, glyphY: 10,
      hand: { root: [69, 51] },
      legs: [
        { root: [61, 57], a0: 48, bend: 15, curl: -45, len: 33 },
        { root: [54.5, 59], a0: 80, bend: -3, curl: -30, len: 29 }
      ],
      poses: {
        rest: { a0: 8, bend: -60, curl: -95, len: 28 },
        up: { a0: -42, bend: -42, curl: 12, len: 34 },
        temple: { a0: -10, bend: -72, curl: -60, len: 30 },
        type: { a0: 22, bend: 28, curl: -65, len: 24 },
        vee: { a0: -28, bend: -30, curl: -50, len: 30 },
        droop: { a0: 50, bend: 36, curl: 16, len: 28 },
        gesture: { a0: -10, bend: -50, curl: -60, len: 29 },
        hold: { a0: 10, bend: -30, curl: 0, len: 16 }
      },
      pencil: { len: 32, thick: 6.6 }
    },
    small: {
      head: { cx: 50, cy: 38, rx: 32, ry: 30 },
      sw: 12, eyeR: 4.8, gap: 13, line: 5, mouthW: 9, depth: 3.6, eyeY: 0.08, mouthY: 0.5,
      swayLeg: 5, swayHand: 5, glyphs: 'key', glyphU: 1.45, glyphDx: 8, glyphY: 10.6,
      hand: { root: [64, 60] },
      legs: [
        { root: [56, 62], a0: 78, bend: 0, curl: -25, len: 26 }
      ],
      poses: {
        rest: { a0: 40, bend: 10, curl: -50, len: 28 },
        up: { a0: -36, bend: -44, curl: 0, len: 44 },
        temple: { a0: -20, bend: -50, curl: -30, len: 38 },
        type: { a0: 40, bend: 10, curl: -50, len: 28 },
        vee: { a0: -22, bend: -32, curl: -20, len: 38 },
        droop: { a0: 66, bend: 12, curl: 0, len: 26 },
        gesture: { a0: 28, bend: 0, curl: -60, len: 28 },
        hold: { a0: 12, bend: -14, curl: 0, len: 25 }
      },
      pencil: { len: 36, thick: 8 }
    },
    tiny: {
      head: { cx: 50, cy: 40, rx: 37, ry: 34 },
      sw: 14, eyeR: 6.2, gap: 15, line: 6.6, mouthW: 10.5, depth: 4.2, eyeY: 0.04, mouthY: 0.5,
      swayLeg: 4, swayHand: 4,
      hand: { root: [68, 64] },
      legs: [
        { root: [57, 66], a0: 82, bend: 0, curl: -15, len: 20 }
      ],
      poses: {
        rest: { a0: 50, bend: 0, curl: -40, len: 20 },
        up: { a0: -55, bend: -32, curl: 0, len: 50 },
        temple: { a0: -30, bend: -40, curl: -20, len: 40 },
        type: { a0: 50, bend: 0, curl: -40, len: 20 },
        vee: { a0: -42, bend: -24, curl: -10, len: 36 },
        droop: { a0: 70, bend: 6, curl: 0, len: 19 },
        gesture: { a0: 40, bend: 0, curl: -50, len: 20 }
      }
    }
  };

  /* Eye shapes. w/h/dx/dy in eye-radius units. thick 1 = dot, 0 = line. rot in degrees. */
  var EYES = {
    dot: { w: 0, h: 0, t: 1, s: 1, x: 0, y: 0, r: 0 },
    wide: { w: 0, h: 0, t: 1, s: 1.24, x: 0, y: 0, r: 0 },
    up: { w: 0, h: 0, t: 1, s: 1, x: 0.9, y: -0.9, r: 0 },
    arc: { w: 1.45, h: 1.15, t: 0, s: 1, x: 0, y: 0.2, r: 0 },
    closed: { w: 1.45, h: -0.75, t: 0, s: 1, x: 0, y: 0.3, r: 0 },
    focus: { w: 1.0, h: 0, t: 0.3, s: 1, x: 0, y: 0.25, r: 0 },
    worry: { w: 1.15, h: 0, t: 0, s: 1, x: 0, y: 0.1, r: 20 }
  };

  /* Mouth shapes. w in mouth-width units; top/bot in depth units (top = bot draws a plain line). */
  var MOUTHS = {
    smile: { w: 1, t: 1, b: 1, x: 0, y: 0 },
    grin: { w: 1.12, t: 0.15, b: 2.5, x: 0, y: -0.3 },
    wide: { w: 1.2, t: 1.25, b: 1.25, x: 0, y: 0 },
    flat: { w: 0.62, t: 0, b: 0, x: 0.25, y: 0 },
    tight: { w: 0.42, t: 0, b: 0, x: 0, y: 0 },
    o: { w: 0.34, t: -0.85, b: 0.85, x: 0, y: 0.2 },
    snooze: { w: 0.26, t: -0.5, b: 0.5, x: 0, y: 0.2 },
    frown: { w: 0.8, t: -0.95, b: -0.95, x: 0, y: 0.5 }
  };

  /*
   * Expressions. Every state changes the face AND the silhouette, never only the colour.
   * eyes: [screen-left, screen-right]. hands: [screen-left, screen-right].
   */
  var EXPRESSIONS = {
    idle: { label: 'Idle', eyes: ['dot', 'dot'], mouth: 'smile', hands: ['rest', 'rest'], droop: 0, sway: 1, speed: 1, breath: 1, tilt: 0 },
    happy: { label: 'Happy', eyes: ['arc', 'arc'], mouth: 'grin', hands: ['rest', 'rest'], droop: 0, sway: 1.5, speed: 2, breath: 1, tilt: 0 },
    thinking: { label: 'Thinking', eyes: ['up', 'up'], mouth: 'flat', hands: ['rest', 'temple'], droop: 0, sway: 0.6, speed: 0.7, breath: 1, tilt: 3, glyph: 'dots' },
    working: { label: 'Working', eyes: ['focus', 'focus'], mouth: 'tight', hands: ['type', 'type'], droop: 0, sway: 0.8, speed: 1.6, breath: 0.6, tilt: 0, glyph: 'spin' },
    needs: { label: 'Needs you', eyes: ['wide', 'wide'], mouth: 'o', hands: ['rest', 'up'], droop: 0, sway: 0.4, speed: 1, breath: 0.8, tilt: 0, glyph: 'alert' },
    done: { label: 'Done', eyes: ['dot', 'arc'], mouth: 'wide', hands: ['vee', 'vee'], droop: 0, sway: 0.7, speed: 1, breath: 1, tilt: 0, glyph: 'check' },
    sleeping: { label: 'Sleeping', eyes: ['closed', 'closed'], mouth: 'snooze', hands: ['droop', 'droop'], droop: 0.8, sway: 0.12, speed: 0.5, breath: 2.6, tilt: 0, glyph: 'zz' },
    talking: { label: 'Talking', eyes: ['dot', 'dot'], mouth: 'smile', hands: ['rest', 'gesture'], droop: 0, sway: 1, speed: 1.2, breath: 1, tilt: 0, glyph: 'say' },
    failed: { label: 'Failed', eyes: ['worry', 'worry'], mouth: 'frown', hands: ['droop', 'droop'], droop: 0.55, sway: 0.25, speed: 0.6, breath: 0.8, tilt: -6, glyph: 'cross' },
    hello: { label: 'Hello', eyes: ['dot', 'dot'], mouth: 'smile', hands: ['rest', 'up'], droop: 0, sway: 1, speed: 1.2, breath: 1, tilt: 0 }
  };
  var EXPRESSION_ORDER = ['idle', 'happy', 'thinking', 'working', 'needs', 'done', 'sleeping', 'talking', 'failed'];

  /* ------------------------------------------------------------------ */
  /* 2. Utils                                                            */
  /* ------------------------------------------------------------------ */

  function xmur3(str) {
    var h = 1779033703 ^ str.length;
    for (var i = 0; i < str.length; i++) {
      h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    h = Math.imul(h ^ (h >>> 16), 2246822507);
    h = Math.imul(h ^ (h >>> 13), 3266489909);
    return (h ^ (h >>> 16)) >>> 0;
  }
  function mulberry32(a) {
    return function () {
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function rngFor(seed) { return mulberry32(xmur3(String(seed) + '|polvo-a')); }
  function f(n) { return String(Math.round(n * 100) / 100); }
  function lerp(a, b, k) { return a + (b - a) * k; }
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

  function tierFor(px) {
    if (px <= 28) return 'tiny';
    if (px <= 44) return 'small';
    if (px <= 79) return 'mid';
    return 'full';
  }

  /* ------------------------------------------------------------------ */
  /* 3. Specs and the seeded generator                                   */
  /* ------------------------------------------------------------------ */

  /* Polvo: the bare form. Sky body, no accessory. Everything else is Polvo plus one colour and one prop. */
  var POLVO = {
    seed: 'polvo', name: 'Polvo', role: 'orchestrator', title: 'Orchestrator',
    job: 'The one you talk to. Hands work to the team and reports back.',
    color: SKY, head: 'polvo', accessory: 'none',
    gapK: 1, eyeYK: 0, mouthK: 1, spread: 1, curlK: 1, phase: 0.13
  };

  function normalize(spec) {
    var s = {};
    var k;
    for (k in POLVO) if (Object.prototype.hasOwnProperty.call(POLVO, k)) s[k] = POLVO[k];
    for (k in spec) if (Object.prototype.hasOwnProperty.call(spec, k)) s[k] = spec[k];
    if (!HEADS[s.head]) s.head = 'round';
    if (ACCESSORIES.indexOf(s.accessory) < 0) s.accessory = 'none';
    return s;
  }

  /* One agent from a seed. `taken` lets a team avoid repeating a colour or a name. */
  function generate(seed, role, taken) {
    var r = rngFor(seed);
    taken = taken || { colors: {}, names: {} };
    var headIds = Object.keys(HEADS).filter(function (h) { return h !== 'polvo'; });
    var color = COLORS[Math.floor(r() * COLORS.length)];
    var guard = 0;
    while (taken.colors[color.id] && guard++ < 40) color = COLORS[Math.floor(r() * COLORS.length)];
    var name = NAMES[Math.floor(r() * NAMES.length)];
    guard = 0;
    while (taken.names[name] && guard++ < 80) name = NAMES[Math.floor(r() * NAMES.length)];
    taken.colors[color.id] = true;
    taken.names[name] = true;
    var roleDef = role || null;
    var head = headIds[Math.floor(r() * headIds.length)];
    var freeAcc = ACCESSORIES[Math.floor(r() * ACCESSORIES.length)];
    return normalize({
      seed: String(seed), name: name,
      role: roleDef ? roleDef.id : 'agent',
      title: roleDef ? roleDef.title : 'Agent',
      job: roleDef ? roleDef.job : 'Owns one recurring theme of your work.',
      color: color.hex, colorId: color.id, head: head,
      accessory: roleDef ? roleDef.acc : freeAcc,
      gapK: 0.9 + r() * 0.26,
      eyeYK: -0.05 + r() * 0.12,
      mouthK: 0.82 + r() * 0.36,
      spread: 0.9 + r() * 0.22,
      curlK: 0.75 + r() * 0.45,
      phase: r()
    });
  }

  /* Polvo plus one agent per role, all from one seed. */
  function team(seed) {
    var taken = { colors: {}, names: {} };
    var out = [normalize(POLVO)];
    for (var i = 0; i < ROLES.length; i++) out.push(generate(seed + ':' + ROLES[i].id, ROLES[i], taken));
    return out;
  }

  /* ------------------------------------------------------------------ */
  /* 4. Geometry                                                         */
  /* ------------------------------------------------------------------ */

  function headBox(spec, T, breath) {
    var h = HEADS[spec.head];
    var ry = T.head.ry * h.ry * (1 + breath);
    var bottom = T.head.cy + T.head.ry * h.ry;
    return { cx: T.head.cx, cy: bottom - ry, rx: T.head.rx * h.rx, ry: ry, taper: h.taper, n: h.n };
  }

  function superPoint(hb, th, grow) {
    var c = Math.cos(th), s = Math.sin(th);
    var e = 2 / hb.n;
    var ux = (c < 0 ? -1 : 1) * Math.pow(Math.abs(c), e);
    var uy = (s < 0 ? -1 : 1) * Math.pow(Math.abs(s), e);
    var rx = (hb.rx + (grow || 0)) * (1 + hb.taper * uy);
    return [hb.cx + rx * ux, hb.cy + (hb.ry + (grow || 0)) * uy];
  }

  function closedPath(p) {
    var n = p.length;
    var d = 'M' + f((p[n - 1][0] + p[0][0]) / 2) + ' ' + f((p[n - 1][1] + p[0][1]) / 2);
    for (var i = 0; i < n; i++) {
      var q = p[(i + 1) % n];
      d += 'Q' + f(p[i][0]) + ' ' + f(p[i][1]) + ' ' + f((p[i][0] + q[0]) / 2) + ' ' + f((p[i][1] + q[1]) / 2);
    }
    return d + 'Z';
  }

  function openPath(p) {
    var n = p.length;
    var d = 'M' + f(p[0][0]) + ' ' + f(p[0][1]);
    for (var i = 1; i < n - 1; i++) {
      d += 'Q' + f(p[i][0]) + ' ' + f(p[i][1]) + ' ' + f((p[i][0] + p[i + 1][0]) / 2) + ' ' + f((p[i][1] + p[i + 1][1]) / 2);
    }
    return d + 'L' + f(p[n - 1][0]) + ' ' + f(p[n - 1][1]);
  }

  function headPath(hb) {
    var pts = [];
    for (var i = 0; i < 28; i++) pts.push(superPoint(hb, (i / 28) * TAU));
    return closedPath(pts);
  }

  /* One tentacle: a forward-kinematic chain. The curl lives in the last 55% of the arm. */
  var ARM_N = 14;
  var CURL0 = 0.45;
  function armPoints(rootPt, a0, bend, curl, len, swayAmp, swayPh, mirror) {
    var x = rootPt[0], y = rootPt[1];
    var pts = [[mirror ? 100 - x : x, y]];
    var step = len / ARM_N;
    for (var i = 1; i <= ARM_N; i++) {
      var s = (i - 0.5) / ARM_N;
      var c = s > CURL0 ? (s - CURL0) / (1 - CURL0) : 0;
      var ang = a0 + bend * s + curl * c * c + swayAmp * s * Math.sin(swayPh - s * 1.8);
      x += Math.cos(ang * DEG) * step;
      y += Math.sin(ang * DEG) * step;
      pts.push([mirror ? 100 - x : x, y]);
    }
    return pts;
  }

  function eyePath(cx, cy, w, h, rot) {
    if (w < 0.02) return 'M' + f(cx) + ' ' + f(cy) + 'h0.01';
    var c = Math.cos(rot * DEG), s = Math.sin(rot * DEG);
    var x0 = cx - w * c, y0 = cy - w * s;
    var x1 = cx + w * c, y1 = cy + w * s;
    var qx = cx + 2 * h * s, qy = cy - 2 * h * c;
    return 'M' + f(x0) + ' ' + f(y0) + 'Q' + f(qx) + ' ' + f(qy) + ' ' + f(x1) + ' ' + f(y1);
  }

  /* Two cubic edges (top and bottom). Equal depths trace one line; unequal depths open a mouth. */
  function mouthPath(cx, cy, w, top, bot) {
    var k = w * 0.58, a = 4 / 3;
    return 'M' + f(cx - w) + ' ' + f(cy) +
      'C' + f(cx - k) + ' ' + f(cy + a * top) + ' ' + f(cx + k) + ' ' + f(cy + a * top) + ' ' + f(cx + w) + ' ' + f(cy) +
      'C' + f(cx + k) + ' ' + f(cy + a * bot) + ' ' + f(cx - k) + ' ' + f(cy + a * bot) + ' ' + f(cx - w) + ' ' + f(cy) + 'Z';
  }

  /* Accessories. Returns { fill, thick, thin, ink } path data; fg parts take the page's text colour. */
  function accessory(spec, T, tier, hb, eyeY, fit) {
    var out = { fill: '', thick: '', thin: '', ink: '', thickW: T.line * 2, thinW: T.line * 1.15 };
    var a = spec.accessory;
    var cx = hb.cx, top = hb.cy - hb.ry;
    var i, pts, th;
    if (a === 'none') return out;

    if (a === 'glasses') {
      if (tier === 'tiny' || !fit) return out;
      var r = fit.r;
      var gx = fit.gx;
      out.inkW = T.line * 0.95;
      out.ink = ring(cx - gx, eyeY, r) + ring(cx + gx, eyeY, r) +
        'M' + f(cx - gx + r) + ' ' + f(eyeY - r * 0.25) + 'Q' + f(cx) + ' ' + f(eyeY - r * 0.75) + ' ' + f(cx + gx - r) + ' ' + f(eyeY - r * 0.25);
      return out;
    }

    if (a === 'cap') {
      var m = 0.52; /* how far down the dome the cap sits */
      var a0 = Math.PI + Math.asin(Math.pow(m, hb.n / 2));
      var a1 = TAU - Math.asin(Math.pow(m, hb.n / 2));
      pts = [];
      for (i = 0; i <= 14; i++) { th = lerp(a0, a1, i / 14); pts.push(superPoint(hb, th, T.sw * 0.14)); }
      var yb = pts[0][1];
      out.fill = openPath(pts) + 'Z';
      out.thickW = T.line * 2.1;
      /* the brim never leaves the box, so a big-headed small avatar gets a shorter brim */
      var brimEnd = Math.min(pts[14][0] + hb.rx * 0.42, 98 - out.thickW / 2);
      out.thick = 'M' + f(pts[0][0] + T.line) + ' ' + f(yb) + 'L' + f(brimEnd) + ' ' + f(yb);
      return out;
    }

    if (a === 'beret') {
      var bx = cx - hb.rx * 0.12, by = top + hb.ry * 0.13;
      var brx = hb.rx * 0.98, bry = hb.ry * 0.27, rot = -11 * DEG;
      /* keep the raised side of the beret inside the box on tall heads */
      var rise = Math.sqrt(Math.pow(brx * Math.sin(rot), 2) + Math.pow(bry * Math.cos(rot), 2));
      by = Math.max(by, 1.5 + rise);
      pts = [];
      for (i = 0; i < 20; i++) {
        th = (i / 20) * TAU;
        var ex = Math.cos(th) * brx, ey = Math.sin(th) * bry * (Math.sin(th) > 0 ? 0.7 : 1);
        pts.push([bx + ex * Math.cos(rot) - ey * Math.sin(rot), by + ex * Math.sin(rot) + ey * Math.cos(rot)]);
      }
      out.fill = closedPath(pts);
      if (tier !== 'tiny') {
        out.thinW = T.line * 1.2;
        var stemY = by - bry * 0.9;
        var stem = Math.min(T.line * 1.9, stemY - 1.5 - out.thinW / 2);
        if (stem > 1) out.thin = 'M' + f(bx + 1.2) + ' ' + f(stemY) + 'l' + f(1.2) + ' ' + f(-stem);
      }
      return out;
    }

    if (a === 'visor') {
      var vy = hb.cy - hb.ry * 0.36;
      var edge = widthAt(hb, vy);
      out.thickW = T.line * 1.7;
      out.thick = 'M' + f(cx - edge) + ' ' + f(vy) + 'Q' + f(cx) + ' ' + f(vy - hb.ry * 0.16) + ' ' + f(cx + edge) + ' ' + f(vy);
      var bw = edge * 0.86, drop = hb.ry * 0.3;
      out.fill = 'M' + f(cx - bw) + ' ' + f(vy - hb.ry * 0.02) + 'Q' + f(cx) + ' ' + f(vy - hb.ry * 0.14) + ' ' + f(cx + bw) + ' ' + f(vy - hb.ry * 0.02) +
        'Q' + f(cx) + ' ' + f(vy + drop * 2 - hb.ry * 0.14) + ' ' + f(cx - bw) + ' ' + f(vy - hb.ry * 0.02) + 'Z';
      return out;
    }

    if (a === 'headset') {
      pts = [];
      out.thinW = T.line * 1.35;
      /* the band hugs the head; on a tall head it flattens rather than leave the box */
      for (i = 0; i <= 14; i++) {
        th = lerp(Math.PI * 1.04, Math.PI * 1.96, i / 14);
        var bp = superPoint(hb, th, T.line * 0.9);
        pts.push([bp[0], Math.max(bp[1], out.thinW / 2 + 1)]);
      }
      out.thin = openPath(pts);
      var earY = hb.cy + hb.ry * 0.02, earX = widthAt(hb, earY) + T.line * 0.6, cup = hb.ry * 0.2;
      out.thickW = T.line * 2.5;
      out.thick = 'M' + f(cx - earX) + ' ' + f(earY - cup) + 'v' + f(cup * 2) + 'M' + f(cx + earX) + ' ' + f(earY - cup) + 'v' + f(cup * 2);
      if (tier !== 'tiny') {
        var my = hb.cy + hb.ry * 0.62;
        out.thin += 'M' + f(cx + earX) + ' ' + f(earY + cup) + 'Q' + f(cx + earX) + ' ' + f(my) + ' ' + f(cx + hb.rx * 0.5) + ' ' + f(my);
      }
      return out;
    }

    /* 'pencil' is not worn: it is held in a tentacle. See heldPencil(), called from frame(). */

    if (a === 'sprout') {
      if (tier === 'tiny') return out;
      /* smaller at small sizes, and rooted lower on a tall head so the leaves stay in the box */
      var sk = tier === 'small' ? 0.62 : tier === 'mid' ? 0.82 : 1;
      var sh = T.line * 3.2 * sk, lw = T.line * 2.6 * sk;
      var sy = Math.max(top + T.line * 0.4, 1.5 + sh + lw * 0.75);
      out.thinW = T.line * 1.1;
      out.thin = 'M' + f(cx) + ' ' + f(sy) + 'v' + f(-sh);
      out.fill = leaf(cx, sy - sh, -lw, -lw * 0.7) + leaf(cx, sy - sh, lw, -lw * 0.7);
      return out;
    }
    return out;
  }

  function ring(x, y, r) {
    return 'M' + f(x - r) + ' ' + f(y) + 'a' + f(r) + ' ' + f(r) + ' 0 1 0 ' + f(r * 2) + ' 0a' + f(r) + ' ' + f(r) + ' 0 1 0 ' + f(-r * 2) + ' 0';
  }
  function leaf(x, y, dx, dy) {
    return 'M' + f(x) + ' ' + f(y) + 'Q' + f(x + dx * 0.15) + ' ' + f(y + dy * 1.3) + ' ' + f(x + dx) + ' ' + f(y + dy) +
      'Q' + f(x + dx * 0.75) + ' ' + f(y + dy * -0.15) + ' ' + f(x) + ' ' + f(y) + 'Z';
  }
  /*
   * Glasses must stay on the face. The rings shrink until both sit inside the head at eye height,
   * and the eyes move to the ring centres, so a narrow head never gets lenses hanging off its sides.
   */
  function glassesFit(T, hb, eyeY, gap) {
    var half = widthAt(hb, eyeY);
    var sw = T.line * 0.95, bridge = T.line * 0.9, margin = T.line * 0.5;
    var r = Math.min(T.eyeR * 2.75, (half - sw / 2 - margin - bridge) / 2);
    r = Math.max(r, T.eyeR * 1.6);
    var gx = Math.max(gap, r + bridge);
    var most = half - margin - sw / 2 - r;
    if (gx > most) gx = Math.max(r + bridge * 0.5, most);
    return { r: r, gx: gx };
  }

  /*
   * The pencil is held, not worn. `grip` is the tip of the holding tentacle and `heading` the
   * direction that tip points. The tentacle tip sits on the pencil's lower third, like a hand on
   * a torch, so it stays in the tentacle in every pose and every frame. It is painted over the
   * tentacles and under the head. Its point always faces up and leans outward, more so when the
   * tentacle itself is vertical, so the two never lie on top of each other.
   * One fill in the page's text colour: eraser, a gap for the ferrule, body, sharpened point.
   */
  function heldPencil(T, grip, heading) {
    var P = T.pencil;
    var ax = (-90 + 24 * Math.abs(Math.sin(heading * DEG))) * DEG;
    var ux = Math.cos(ax), uy = Math.sin(ax);
    var nx = -uy, ny = ux;
    var half = P.len / 2, h = P.thick / 2;
    /* the grip is 30% up from the eraser end, so the centre is 20% of the length past the tip */
    var cx = grip[0] + ux * P.len * 0.2, cy = grip[1] + uy * P.len * 0.2;
    /* keep the whole pencil inside the 100 x 100 box */
    var lo = 2 + h, hi = 98 - h;
    var ex = Math.abs(ux) * half, ey = Math.abs(uy) * half;
    cx = clamp(cx, lo + ex, hi - ex);
    cy = clamp(cy, lo + ey, hi - ey);
    function pt(t, s) { return f(cx + ux * t + nx * s) + ' ' + f(cy + uy * t + ny * s); }
    var t0 = -half, er = P.thick * 0.85, gapW = Math.max(1.5, P.thick * 0.3);
    var t1 = t0 + er + gapW, t2 = half - P.thick * 1.35, ch = h * 0.55, blunt = h * 0.16;
    return 'M' + pt(t0 + ch, h) + 'L' + pt(t0 + er, h) + 'L' + pt(t0 + er, -h) + 'L' + pt(t0 + ch, -h) +
      'L' + pt(t0, -h + ch) + 'L' + pt(t0, h - ch) + 'Z' +
      'M' + pt(t1, h) + 'L' + pt(t2, h) + 'L' + pt(half, blunt) + 'L' + pt(half, -blunt) + 'L' + pt(t2, -h) + 'L' + pt(t1, -h) + 'Z';
  }

  /*
   * State glyphs: one small mark beside the head that names the state at a glance.
   * Two kinds. Marks say what the agent is doing and are drawn in the page text colour:
   *   thinking  three rising dots    working  two turning arcs    talking  a speech bubble    sleeping  two Zs
   * Badges ask you to react and are a flat disc with a mark on it:
   *   needs you  ink ! on lime    done  check on a text-colour disc    failed  ink x on flame
   * idle, happy and hello have none.
   * Always at the upper screen-left corner: the raised arm, the cap brim and the held pencil are
   * all on the right, and the resting left curl stays below it. Tiers: full and mid draw all of
   * them; small (29 to 44 px) keeps only the three badges, which may sit on the corner of a wide
   * hat like any avatar badge; tiny draws none, the face and pose carry it and the UI adds the words.
   * Returns two layers: a = flat fill under, b = the mark. Colours are keys, resolved by the painter.
   */
  var KEY_GLYPHS = { alert: true, check: true, cross: true };
  function glyphFor(name, T, hb, pop, t, talk, wideHat) {
    var u = T.glyphU * pop;
    var lw = T.line * 0.95 * pop;
    var gx = Math.max(hb.cx - hb.rx - T.glyphDx - (wideHat ? 3.5 : 0), 1.5 + 6.7 * T.glyphU);
    var gy = T.glyphY;
    var live = t !== null;
    var bob = live ? Math.sin(t * 2.1) * 0.7 : 0;
    var out = { a: null, b: null };
    function P(x, y) { return f(gx + x * u) + ' ' + f(gy + y * u); }
    var i;

    if (name === 'alert') {
      var hop = live ? -Math.abs(Math.sin(t * 3.2)) * 1.3 : 0;
      gy += hop;
      /* lime on paper is nearly invisible when the badge is 6 px wide, so it gets a darker lime rim */
      out.a = { d: disc(gx, gy, 6.1 * u), fill: 'lime', stroke: 'limeRim', sw: 1 * u };
      out.b = { d: 'M' + P(0, -3.5) + 'L' + P(0, 0.7) + 'M' + P(0, 3.7) + 'h0.01', fill: 'none', stroke: 'ink', sw: 2.3 * u };
    } else if (name === 'check') {
      gy += bob * 0.6;
      out.a = { d: disc(gx, gy, 6.6 * u), fill: 'fg' };
      out.b = { d: 'M' + P(-3.1, 0.3) + 'L' + P(-0.9, 2.5) + 'L' + P(3.2, -2.4), fill: 'none', stroke: 'bg', sw: 2.2 * u };
    } else if (name === 'cross') {
      /* no bob: a failure sits still once it has landed */
      out.a = { d: disc(gx, gy, 6.6 * u), fill: 'flame' };
      out.b = { d: 'M' + P(-2.5, -2.5) + 'L' + P(2.5, 2.5) + 'M' + P(2.5, -2.5) + 'L' + P(-2.5, 2.5), fill: 'none', stroke: 'ink', sw: 2.2 * u };
    } else if (name === 'dots') {
      var dots = [[4.2, 4.4, 1.15], [0.6, -0.2, 1.75], [-3.8, -4.4, 2.45]];
      var dd = '';
      for (i = 0; i < 3; i++) {
        var up = live ? -Math.max(0, Math.sin(t * 3 - i * 0.9)) * 1.5 : 0;
        dd += disc(gx + dots[i][0] * u, gy + dots[i][1] * u + up, dots[i][2] * u);
      }
      out.b = { d: dd, fill: 'fg', stroke: 'none', sw: 0 };
    } else if (name === 'spin') {
      /* a thin ring with one heavy arc travelling round it: reads as "in progress" even when still */
      var a0 = live ? t * TAU / 1.3 : -1.9;
      var r = 5.2 * u, sweep = TAU * 0.3, rw = 0.55 * u;
      out.a = { d: disc(gx, gy, r + rw) + disc(gx, gy, r - rw, true), fill: 'fg' };
      out.b = { d: 'M' + f(gx + Math.cos(a0) * r) + ' ' + f(gy + Math.sin(a0) * r) + 'A' + f(r) + ' ' + f(r) + ' 0 0 1 ' +
        f(gx + Math.cos(a0 + sweep) * r) + ' ' + f(gy + Math.sin(a0 + sweep) * r), fill: 'none', stroke: 'fg', sw: lw * 1.25 };
    } else if (name === 'zz') {
      var zs = [[2.6, 3.2, 4.2], [-2.6, -3.0, 6.2]];
      var zd = '';
      for (i = 0; i < 2; i++) {
        var s = zs[i][2] * u;
        var zx = gx + zs[i][0] * u + (live ? Math.sin(t * 0.9 + i * 1.6) * 0.6 : 0);
        var zy = gy + zs[i][1] * u + (live ? Math.sin(t * 1.2 + i * 1.4) * 1.1 : 0);
        zd += 'M' + f(zx - s / 2) + ' ' + f(zy - s / 2) + 'h' + f(s) + 'l' + f(-s) + ' ' + f(s) + 'h' + f(s);
      }
      out.b = { d: zd, fill: 'none', stroke: 'fg', sw: lw * 0.85 };
    } else if (name === 'say') {
      u *= 1 + (talk > 0 ? talk * 0.1 : 0);
      gy += bob * 0.5;
      var rr = 2.6;
      out.b = {
        d: 'M' + P(-5.6 + rr, -5) + 'L' + P(5.6 - rr, -5) + 'Q' + P(5.6, -5) + ' ' + P(5.6, -5 + rr) +
          'L' + P(5.6, 2.6 - rr) + 'Q' + P(5.6, 2.6) + ' ' + P(5.6 - rr, 2.6) + 'L' + P(4, 2.6) + 'L' + P(5.2, 6.2) + 'L' + P(0.4, 2.6) +
          'L' + P(-5.6 + rr, 2.6) + 'Q' + P(-5.6, 2.6) + ' ' + P(-5.6, 2.6 - rr) + 'L' + P(-5.6, -5 + rr) + 'Q' + P(-5.6, -5) + ' ' + P(-5.6 + rr, -5) + 'Z',
        fill: 'fg', stroke: 'none', sw: 0
      };
    }
    return out.b ? out : null;
  }
  /* rev winds the other way, so a second disc cuts a hole in the first */
  function disc(x, y, r, rev) {
    var s = rev ? ' 0 1 1 ' : ' 0 1 0 ';
    return 'M' + f(x - r) + ' ' + f(y) + 'a' + f(r) + ' ' + f(r) + s + f(r * 2) + ' 0a' + f(r) + ' ' + f(r) + s + f(-r * 2) + ' 0Z';
  }
  /* lime, flame and ink are the same in both themes; fg and bg follow the page. */
  function glyphColor(key, opts) {
    if (key === 'none') return 'none';
    if (key === 'lime') return '#d9ed92';
    if (key === 'limeRim') return '#a9c24a';
    if (key === 'flame') return '#eb5e28';
    if (key === 'ink') return INK;
    var fg = opts && opts.fg;
    if (key === 'bg') return fg ? (opts.bg || (fg === INK ? '#f1faee' : INK)) : 'var(--pv-bg, #f1faee)';
    return fg || 'var(--pv-fg, ' + INK + ')';
  }
  /* Pop-in: 0..1 with a small overshoot. */
  function easeBack(x) {
    if (x >= 1) return 1;
    var c1 = 1.70158, c3 = c1 + 1, k = x - 1;
    return 1 + c3 * k * k * k + c1 * k * k;
  }

  /* Half-width of the head at height y. */
  function widthAt(hb, y) {
    var uy = clamp((y - hb.cy) / hb.ry, -1, 1);
    var s = (uy < 0 ? -1 : 1) * Math.pow(Math.abs(uy), hb.n / 2);
    var c = Math.sqrt(Math.max(0, 1 - s * s));
    return hb.rx * (1 + hb.taper * uy) * Math.pow(c, 2 / hb.n);
  }

  /* ------------------------------------------------------------------ */
  /* 5. Pose vector: every animatable number, so states blend            */
  /* ------------------------------------------------------------------ */

  function target(spec, T, exprName) {
    var e = EXPRESSIONS[exprName] || EXPRESSIONS.idle;
    var v = {};
    var i, k;
    for (i = 0; i < 2; i++) {
      var ey = EYES[e.eyes[i]];
      var side = i === 0 ? -1 : 1;
      v['e' + i + 'w'] = ey.w; v['e' + i + 'h'] = ey.h; v['e' + i + 't'] = ey.t; v['e' + i + 's'] = ey.s;
      v['e' + i + 'x'] = ey.x; v['e' + i + 'y'] = ey.y; v['e' + i + 'r'] = ey.r * side;
      var poseName = e.hands[i];
      /* the screen-right tentacle holds the pencil up instead of curling, typing or gesturing */
      if (i === 1 && spec.accessory === 'pencil' && T.poses.hold &&
        (poseName === 'rest' || poseName === 'gesture' || poseName === 'type')) poseName = 'hold';
      var p = T.poses[poseName] || T.poses.rest;
      var curlK = (poseName === 'rest' || poseName === 'gesture') ? spec.curlK : 1;
      v['h' + i + 'a'] = p.a0; v['h' + i + 'b'] = p.bend; v['h' + i + 'c'] = p.curl * curlK; v['h' + i + 'l'] = p.len;
    }
    var m = MOUTHS[e.mouth];
    v.mw = m.w * (e.mouth === 'smile' || e.mouth === 'wide' ? spec.mouthK : 1);
    v.mt = m.t; v.mb = m.b; v.mx = m.x; v.my = m.y;
    v.droop = e.droop; v.sway = e.sway; v.breath = e.breath; v.tilt = e.tilt;
    for (k in v) if (isNaN(v[k])) v[k] = 0;
    return v;
  }

  /*
   * clock: { t, swayPh, blink 0..1, talk 0..1 or -1, breathPh, motion }
   * Returns the parts to paint. All arms are one path, so the body is two elements.
   */
  function frame(spec, tier, exprName, v, clock, opts) {
    var T = TIERS[tier];
    var motion = clock.motion;
    var t = clock.t;
    var breath = motion ? 0.012 * v.breath * Math.sin(clock.breathPh) : 0;
    var hb = headBox(spec, T, breath);
    var quiet = opts && opts.quiet;
    var parts = { arms: '', back: '', head: headPath(hb), color: spec.color, sw: T.sw };

    /* dynamic, per-expression motion layered on the blended pose */
    var hA = [v.h0a, v.h1a], hB = [v.h0b, v.h1b], hC = [v.h0c, v.h1c], hL = [v.h0l, v.h1l];
    var bounce = 0, bob = 0;
    var dynT = motion ? t : 0.2;
    if (exprName === 'needs') { hA[1] += 6 * Math.sin(dynT * TAU / 1.7); hB[1] += 6 * Math.sin(dynT * TAU / 1.7 + 1); }
    if (exprName === 'hello') { hA[1] += 11 * Math.sin(dynT * TAU / 0.55); hB[1] += 10 * Math.sin(dynT * TAU / 0.55 + 0.8); }
    if (exprName === 'talking') { hA[1] += 7 * Math.sin(dynT * TAU / 1.1); }
    if (exprName === 'working') {
      hC[0] += 34 * Math.sin(dynT * TAU / 0.34);
      hC[1] += 34 * Math.sin(dynT * TAU / 0.34 + Math.PI);
      if (motion) bob = 0.5 * Math.sin(dynT * TAU / 0.34);
    }
    if (exprName === 'happy' && motion) bounce = -Math.abs(Math.sin(dynT * TAU / 1.3)) * 3;

    if (!quiet) {
      var d = '';
      var ph = clock.swayPh;
      var sway = motion ? v.sway : 0;
      /* small and tiny have no separate hands: T.hand is the outer leg pair and takes the poses */
      for (var side = 0; side < 2; side++) {
        var mirror = side === 0;
        var phase = spec.phase * TAU + side * 1.7;
        var hp = armPoints(T.hand.root, hA[side], hB[side], hC[side], hL[side],
          T.swayHand * sway, ph + phase, mirror);
        d += openPath(hp);
        if (side === 1 && spec.accessory === 'pencil' && T.pencil) {
          var tip = hp[ARM_N], prev = hp[ARM_N - 2];
          parts.back = heldPencil(T, tip, Math.atan2(tip[1] - prev[1], tip[0] - prev[0]) / DEG);
        }
        for (var j = 0; j < T.legs.length; j++) {
          var L = T.legs[j];
          var a0 = 90 + (L.a0 - 90) * spec.spread;
          a0 = lerp(a0, lerp(a0, 87, 0.72), v.droop);
          var bend = lerp(L.bend, 6, v.droop);
          var curl = lerp(L.curl, 6, v.droop);
          d += openPath(armPoints(L.root, a0, bend, curl, L.len,
            T.swayLeg * sway, ph + phase + (j + 1) * 1.3, mirror));
        }
      }
      parts.arms = d;
    }

    /* face */
    var eyeY = hb.cy + hb.ry * (T.eyeY + spec.eyeYK);
    var gap = T.gap * spec.gapK;
    var fit = null;
    if (spec.accessory === 'glasses' && tier !== 'tiny' && !quiet) {
      fit = glassesFit(T, hb, eyeY, gap);
      gap = fit.gx;
    }
    var blink = clock.blink || 0;
    parts.eyes = [];
    for (var i = 0; i < 2; i++) {
      var p = 'e' + i;
      var thick = v[p + 't'] * (1 - blink);
      var w = lerp(v[p + 'w'], Math.max(v[p + 'w'], 0.95), blink * v[p + 't']);
      var h = v[p + 'h'];
      var swE = lerp(T.line, 2 * T.eyeR * v[p + 's'], thick);
      var ex = hb.cx + (i === 0 ? -gap : gap) + v[p + 'x'] * T.eyeR;
      var ey = eyeY + v[p + 'y'] * T.eyeR;
      parts.eyes.push({ d: eyePath(ex, ey, w * T.eyeR, h * T.eyeR, v[p + 'r']), sw: swE });
    }
    var showMouth = !quiet && !(opts && opts.mouth === false);
    if (showMouth) {
      var mw = v.mw, mt = v.mt, mb = v.mb;
      if (clock.talk >= 0) {
        var a = clock.talk;
        mw = lerp(0.85, 0.7, a); mt = lerp(0.6, -0.1, a); mb = lerp(0.6, 3.1, a);
      }
      parts.mouth = {
        d: mouthPath(hb.cx + v.mx * T.mouthW, hb.cy + hb.ry * T.mouthY + v.my * T.depth, mw * T.mouthW, mt * T.depth, mb * T.depth),
        sw: T.line
      };
    }
    parts.acc = quiet ? { fill: '', thick: '', thin: '', ink: '' } : accessory(spec, T, tier, hb, eyeY, fit);
    parts.glyph = null;
    var gname = (EXPRESSIONS[exprName] || EXPRESSIONS.idle).glyph;
    if (gname && !quiet && !(opts && opts.glyph === false) && T.glyphs && (T.glyphs === 'all' || KEY_GLYPHS[gname])) {
      var pop = clock.pop === undefined ? 1 : clock.pop;
      if (pop > 0.03) parts.glyph = glyphFor(gname, T, hb, pop, motion ? t : null, clock.talk, spec.accessory === 'beret' || spec.accessory === 'headset');
    }
    parts.transform = 'translate(0 ' + f(bounce + bob) + ') rotate(' + f(v.tilt) + ' 50 72)';
    return parts;
  }

  /* ------------------------------------------------------------------ */
  /* 6. Static SVG (strings)                                             */
  /* ------------------------------------------------------------------ */

  function staticClock() { return { t: 0.2, swayPh: 0, blink: 0, talk: -1, breathPh: 0, motion: false }; }

  /* Inner markup only, for composing sheets. opts: { px, detail, expr, fg, quiet, mouth, talk } */
  function inner(specIn, opts) {
    opts = opts || {};
    var spec = normalize(specIn);
    var tier = opts.detail || tierFor(opts.px || 96);
    var expr = opts.expr || 'idle';
    var clock = staticClock();
    if (typeof opts.talk === 'number') clock.talk = opts.talk;
    var p = frame(spec, tier, expr, target(spec, TIERS[tier], expr), clock, opts);
    var fg = opts.fg ? ' fill="' + opts.fg + '"' : ' style="fill:var(--pv-fg,' + INK + ')"';
    var fgS = opts.fg ? ' stroke="' + opts.fg + '"' : ' style="stroke:var(--pv-fg,' + INK + ')"';
    if (opts.color) p.color = opts.color;
    var s = '<g transform="' + p.transform + '">';
    if (p.arms) s += '<path d="' + p.arms + '" fill="none" stroke="' + p.color + '" stroke-width="' + f(p.sw) + '" stroke-linecap="round" stroke-linejoin="round"/>';
    if (p.back) s += '<path d="' + p.back + '"' + fg + '/>';
    s += '<path d="' + p.head + '" fill="' + p.color + '"/>';
    if (p.acc.fill) s += '<path d="' + p.acc.fill + '"' + fg + '/>';
    if (p.acc.thick) s += '<path d="' + p.acc.thick + '" fill="none"' + fgS + ' stroke-width="' + f(p.acc.thickW) + '" stroke-linecap="round" stroke-linejoin="round"/>';
    if (p.acc.thin) s += '<path d="' + p.acc.thin + '" fill="none"' + fgS + ' stroke-width="' + f(p.acc.thinW) + '" stroke-linecap="round" stroke-linejoin="round"/>';
    var ink = opts.ink || INK; /* face colour; only the logo colourways override it */
    for (var i = 0; i < 2; i++) s += '<path d="' + p.eyes[i].d + '" fill="none" stroke="' + ink + '" stroke-width="' + f(p.eyes[i].sw) + '" stroke-linecap="round"/>';
    if (p.mouth) s += '<path d="' + p.mouth.d + '" fill="' + ink + '" stroke="' + ink + '" stroke-width="' + f(p.mouth.sw) + '" stroke-linecap="round" stroke-linejoin="round"/>';
    if (p.acc.ink) s += '<path d="' + p.acc.ink + '" fill="none" stroke="' + ink + '" stroke-width="' + f(p.acc.inkW) + '" stroke-linecap="round" stroke-linejoin="round"/>';
    if (p.glyph) {
      if (p.glyph.a) s += '<path d="' + p.glyph.a.d + '" style="fill:' + glyphColor(p.glyph.a.fill, opts) + ';stroke:' + glyphColor(p.glyph.a.stroke || 'none', opts) +
        '" stroke-width="' + f(p.glyph.a.sw || 0) + '"/>';
      s += '<path d="' + p.glyph.b.d + '" style="fill:' + glyphColor(p.glyph.b.fill, opts) + ';stroke:' + glyphColor(p.glyph.b.stroke, opts) +
        '" stroke-width="' + f(p.glyph.b.sw) + '" stroke-linecap="round" stroke-linejoin="round"/>';
    }
    return s + '</g>';
  }

  function svg(spec, opts) {
    opts = opts || {};
    var px = opts.px || 96;
    var label = opts.label === undefined ? (spec.name || 'Polvo') : opts.label;
    var a11y = label ? ' role="img" aria-label="' + String(label).replace(/"/g, '&quot;') + '"' : ' aria-hidden="true"';
    return '<svg class="pv" xmlns="' + NS + '" viewBox="0 0 100 100" width="' + px + '" height="' + px + '"' + a11y + '>' + inner(spec, opts) + '</svg>';
  }

  /* ------------------------------------------------------------------ */
  /* 7. Live instances (DOM)                                             */
  /* ------------------------------------------------------------------ */

  var live = [];
  var rafId = 0;
  var lastTs = 0;
  var motionOn = true;
  var io = null;

  function el(tag, attrs) {
    var n = document.createElementNS(NS, tag);
    for (var k in attrs) if (Object.prototype.hasOwnProperty.call(attrs, k)) n.setAttribute(k, attrs[k]);
    return n;
  }

  function setS(node, name, val) {
    if (node.__s === undefined) node.__s = {};
    if (node.__s[name] !== val) { node.__s[name] = val; node.style.setProperty(name, val); }
  }
  function setA(node, name, val) {
    if (node.__a === undefined) node.__a = {};
    if (node.__a[name] !== val) { node.__a[name] = val; node.setAttribute(name, val); }
  }

  /*
   * mount(container, spec, opts) -> controller
   * opts: { px, detail, expr, quiet, mouth, label, animate (default true) }
   */
  function mount(container, specIn, opts) {
    opts = opts || {};
    var inst = {
      spec: normalize(specIn), opts: opts, px: opts.px || 96,
      expr: opts.expr || 'idle', base: opts.expr || 'idle',
      animate: opts.animate !== false,
      visible: true, t: 0, swayPh: 0, breathPh: 0, blink: 0, nextBlink: 1.5, blinkT: -1,
      talk: -1, talkLine: null, talkT: 0, talkWord: -1, onWord: null, onEnd: null, v: null, dirty: true,
      glyphName: (EXPRESSIONS[opts.expr || 'idle'] || EXPRESSIONS.idle).glyph, glyphT: 1
    };
    var r = rngFor(inst.spec.seed + '|live');
    inst.rng = r;
    inst.swayPh = r() * TAU; inst.breathPh = r() * TAU; inst.nextBlink = 0.8 + r() * 3;

    var node = el('svg', { 'class': 'pv', viewBox: '0 0 100 100', width: inst.px, height: inst.px });
    if (opts.label === '') node.setAttribute('aria-hidden', 'true');
    else { node.setAttribute('role', 'img'); node.setAttribute('aria-label', opts.label || inst.spec.name); }
    var g = el('g', {});
    var round = { 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none' };
    function strokeEl(extra) {
      var a = {}; var k;
      for (k in round) a[k] = round[k];
      for (k in extra) a[k] = extra[k];
      return el('path', a);
    }
    inst.n = {
      svg: node, g: g,
      arms: strokeEl({}),
      head: el('path', {}),
      accBack: el('path', {}),
      accFill: el('path', {}),
      accThick: strokeEl({}),
      accThin: strokeEl({}),
      eye0: strokeEl({ stroke: INK }),
      eye1: strokeEl({ stroke: INK }),
      mouth: el('path', { fill: INK, stroke: INK, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
      accInk: strokeEl({ stroke: INK }),
      glyphA: el('path', {}),
      glyphB: el('path', { 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
    };
    inst.n.accBack.style.fill = 'var(--pv-fg, ' + INK + ')';
    inst.n.accFill.style.fill = 'var(--pv-fg, ' + INK + ')';
    inst.n.accThick.style.stroke = 'var(--pv-fg, ' + INK + ')';
    inst.n.accThin.style.stroke = 'var(--pv-fg, ' + INK + ')';
    ['arms', 'accBack', 'head', 'accFill', 'accThick', 'accThin', 'eye0', 'eye1', 'mouth', 'accInk', 'glyphA', 'glyphB'].forEach(function (k) { g.appendChild(inst.n[k]); });
    node.appendChild(g);
    container.appendChild(node);

    function tier() { return inst.opts.detail || tierFor(inst.px); }
    function snap() { inst.v = target(inst.spec, TIERS[tier()], inst.expr); inst.dirty = true; }
    snap();
    paint(inst);

    var ctl = {
      el: node,
      get expr() { return inst.expr; },
      get spec() { return inst.spec; },
      set: function (name) {
        if (!EXPRESSIONS[name]) return ctl;
        inst.expr = name; inst.base = name; inst.dirty = true;
        if (!motionOn || !inst.animate) { snap(); paint(inst); }
        wake();
        return ctl;
      },
      update: function (next) {
        inst.spec = normalize(next);
        node.setAttribute('aria-label', inst.spec.name);
        snap(); paint(inst); wake();
        return ctl;
      },
      size: function (px) {
        inst.px = px; node.setAttribute('width', px); node.setAttribute('height', px);
        snap(); paint(inst);
        return ctl;
      },
      /* quiet mode: head and eyes only, and it never moves */
      quiet: function (on) {
        inst.opts.quiet = !!on;
        inst.animate = on ? false : inst.opts.animate !== false;
        snap(); paint(inst); wake();
        return ctl;
      },
      /* say(text, { onWord(i), onEnd(), wave }) : moves the mouth through the line */
      say: function (text, o) {
        o = o || {};
        inst.talkLine = speech(text);
        inst.talkT = 0; inst.talkWord = -1;
        inst.onWord = o.onWord || null; inst.onEnd = o.onEnd || null;
        inst.expr = o.wave ? 'hello' : 'talking';
        inst.dirty = true;
        if (!motionOn || !inst.animate) {
          /* no motion: show every word at once and hold a half-open mouth for a beat */
          if (inst.onWord) for (var i = 0; i < inst.talkLine.words.length; i++) inst.onWord(i);
          inst.talkLine = null; inst.talk = -1; inst.expr = inst.base;
          snap(); paint(inst);
          if (inst.onEnd) inst.onEnd();
        } else wake();
        return ctl;
      },
      destroy: function () {
        var i = live.indexOf(inst);
        if (i >= 0) live.splice(i, 1);
        if (io) io.unobserve(node);
        if (node.parentNode) node.parentNode.removeChild(node);
      }
    };
    inst.ctl = ctl;
    node.__pv = inst;
    live.push(inst);
    if (typeof IntersectionObserver !== 'undefined') {
      if (!io) {
        io = new IntersectionObserver(function (entries) {
          entries.forEach(function (en) { if (en.target.__pv) en.target.__pv.visible = en.isIntersecting; });
          wake();
        }, { rootMargin: '80px' });
      }
      io.observe(node);
    }
    wake();
    return ctl;
  }

  function paint(inst) {
    var tier = inst.opts.detail || tierFor(inst.px);
    var on = motionOn && inst.animate;
    var clock = { t: inst.t, swayPh: inst.swayPh, blink: on ? inst.blink : 0, talk: inst.talk, breathPh: inst.breathPh, motion: on,
      pop: on ? easeBack(Math.min(1, inst.glyphT / 0.32)) : 1 };
    var p = frame(inst.spec, tier, inst.expr, inst.v, clock, inst.opts);
    var n = inst.n;
    setA(n.g, 'transform', p.transform);
    setA(n.arms, 'd', p.arms); setA(n.arms, 'stroke', p.color); setA(n.arms, 'stroke-width', f(p.sw));
    setA(n.head, 'd', p.head); setA(n.head, 'fill', p.color);
    setA(n.accBack, 'd', p.back || '');
    setA(n.accFill, 'd', p.acc.fill || '');
    setA(n.accThick, 'd', p.acc.thick || ''); setA(n.accThick, 'stroke-width', f(p.acc.thickW || 1));
    setA(n.accThin, 'd', p.acc.thin || ''); setA(n.accThin, 'stroke-width', f(p.acc.thinW || 1));
    setA(n.eye0, 'd', p.eyes[0].d); setA(n.eye0, 'stroke-width', f(p.eyes[0].sw));
    setA(n.eye1, 'd', p.eyes[1].d); setA(n.eye1, 'stroke-width', f(p.eyes[1].sw));
    setA(n.mouth, 'd', p.mouth ? p.mouth.d : ''); setA(n.mouth, 'stroke-width', f(p.mouth ? p.mouth.sw : 1));
    setA(n.accInk, 'd', p.acc.ink || ''); setA(n.accInk, 'stroke-width', f(p.acc.inkW || 1));
    var gl = p.glyph;
    setA(n.glyphA, 'd', gl && gl.a ? gl.a.d : '');
    setA(n.glyphB, 'd', gl ? gl.b.d : '');
    if (gl) {
      if (gl.a) {
        setS(n.glyphA, 'fill', glyphColor(gl.a.fill));
        setS(n.glyphA, 'stroke', glyphColor(gl.a.stroke || 'none'));
        setA(n.glyphA, 'stroke-width', f(gl.a.sw || 0));
      }
      setS(n.glyphB, 'fill', glyphColor(gl.b.fill));
      setS(n.glyphB, 'stroke', glyphColor(gl.b.stroke));
      setA(n.glyphB, 'stroke-width', f(gl.b.sw));
    }
  }

  function step(inst, dt) {
    var tier = inst.opts.detail || tierFor(inst.px);
    var e = EXPRESSIONS[inst.expr] || EXPRESSIONS.idle;
    var tv = target(inst.spec, TIERS[tier], inst.expr);
    var k = 1 - Math.exp(-dt / 0.11);
    for (var key in tv) inst.v[key] = lerp(inst.v[key] === undefined ? tv[key] : inst.v[key], tv[key], k);
    inst.t += dt;
    inst.swayPh += dt * TAU / 3.8 * e.speed;
    /* a new state's glyph pops in; the same glyph carried across states does not replay */
    if (e.glyph !== inst.glyphName) { inst.glyphName = e.glyph; inst.glyphT = 0; }
    inst.glyphT += dt;
    inst.breathPh += dt * TAU / (inst.expr === 'sleeping' ? 5.2 : 3.4);

    /* blink: only when both eyes are open dots */
    var open = inst.v.e0t > 0.8 && inst.v.e1t > 0.8;
    if (inst.blinkT >= 0) {
      inst.blinkT += dt;
      var b = inst.blinkT / 0.16;
      inst.blink = b >= 1 ? 0 : 1 - Math.abs(b * 2 - 1);
      if (b >= 1) { inst.blinkT = -1; inst.nextBlink = inst.t + 2.6 + inst.rng() * 3.4; }
    } else if (open && inst.t >= inst.nextBlink) inst.blinkT = 0;
    if (!open) { inst.blink = 0; inst.blinkT = -1; }

    /* speech */
    if (inst.talkLine) {
      inst.talkT += dt;
      var line = inst.talkLine;
      while (inst.talkWord + 1 < line.words.length && line.words[inst.talkWord + 1] <= inst.talkT) {
        inst.talkWord++;
        if (inst.onWord) inst.onWord(inst.talkWord);
      }
      var openness = sample(line.keys, inst.talkT);
      inst.talk = inst.talk < 0 ? openness : lerp(inst.talk, openness, 1 - Math.exp(-dt / 0.035));
      if (inst.talkT >= line.total) {
        inst.talkLine = null; inst.talk = -1; inst.expr = inst.base;
        var cb = inst.onEnd; inst.onEnd = null; inst.onWord = null;
        if (cb) cb();
      }
    }
  }

  /* text -> mouth openness keyframes. One open/close per vowel group; pauses on punctuation. */
  var VOWEL = { a: 1, e: 0.62, i: 0.5, o: 0.86, u: 0.55, y: 0.5 };
  function speech(text) {
    var words = String(text).split(/\s+/).filter(Boolean);
    var keys = [[0, 0]];
    var starts = [];
    var t = 0.12;
    for (var w = 0; w < words.length; w++) {
      starts.push(t);
      var word = words[w].toLowerCase();
      var groups = word.match(/[aeiouy]+/g) || ['e'];
      for (var gI = 0; gI < groups.length; gI++) {
        var open = VOWEL[groups[gI].charAt(0)] || 0.6;
        keys.push([t + 0.06, open]);
        keys.push([t + 0.15, 0.16]);
        t += 0.17;
      }
      keys.push([t + 0.03, 0]);
      t += 0.07;
      if (/[,;:]$/.test(word)) t += 0.16;
      if (/[.!?]$/.test(word)) t += 0.26;
    }
    keys.push([t + 0.1, 0]);
    return { keys: keys, words: starts, total: t + 0.25 };
  }
  function sample(keys, t) {
    for (var i = 1; i < keys.length; i++) {
      if (t <= keys[i][0]) {
        var a = keys[i - 1], b = keys[i];
        return lerp(a[1], b[1], clamp((t - a[0]) / Math.max(0.0001, b[0] - a[0]), 0, 1));
      }
    }
    return 0;
  }

  function tick(ts) {
    rafId = 0;
    if (!motionOn) return;
    var dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
    lastTs = ts;
    var any = false;
    for (var i = 0; i < live.length; i++) {
      var inst = live[i];
      if (!inst.animate || !inst.visible) continue;
      any = true;
      step(inst, dt);
      paint(inst);
    }
    if (any) rafId = requestAnimationFrame(tick);
    else lastTs = 0;
  }
  function wake() {
    if (!motionOn || rafId || typeof requestAnimationFrame === 'undefined') return;
    lastTs = 0;
    rafId = requestAnimationFrame(tick);
  }

  /* Motion off = one still pose per state. The page calls this from prefers-reduced-motion. */
  function setMotion(on) {
    motionOn = !!on;
    if (!motionOn) {
      for (var i = 0; i < live.length; i++) {
        var inst = live[i];
        if (inst.talkLine) {
          if (inst.onWord) for (var w = inst.talkWord + 1; w < inst.talkLine.words.length; w++) inst.onWord(w);
          inst.talkLine = null; inst.talk = -1; inst.expr = inst.base;
          if (inst.onEnd) { var cb = inst.onEnd; inst.onEnd = null; cb(); }
        }
        inst.blink = 0;
        inst.v = target(inst.spec, TIERS[inst.opts.detail || tierFor(inst.px)], inst.expr);
        paint(inst);
      }
    } else wake();
  }

  return {
    INK: INK, SKY: SKY,
    COLORS: COLORS, HEADS: HEADS, ACCESSORIES: ACCESSORIES, ROLES: ROLES, NAMES: NAMES,
    TIERS: TIERS, EXPRESSIONS: EXPRESSIONS, EXPRESSION_ORDER: EXPRESSION_ORDER,
    POLVO: POLVO,
    tierFor: tierFor, normalize: normalize, generate: generate, team: team,
    inner: inner, svg: svg, mount: mount, setMotion: setMotion,
    get motion() { return motionOn; },
    _speech: speech
  };
});
