/*
 * polvo-brand.js : logo proposals for moodboard A. Classic script, attaches to window.PolvoBrand.
 * Needs polvo-engine.js loaded first: the recommended icon is the engine's own `tiny` drawing.
 *
 * The wordmark is drawn, not typeset: five letters in one round-capped stroke, the same stroke
 * that draws a tentacle. No font file is needed for the logo.
 */
(function (root, factory) {
  var api = factory(root.PolvoEngine);
  root.PolvoBrand = api;
})(typeof self !== 'undefined' ? self : this, function (Engine) {
  'use strict';

  var INK = '#252422', PAPER = '#f1faee', SKY = '#48cae4', LIME = '#d9ed92';
  var NS = 'http://www.w3.org/2000/svg';

  /* Wordmark geometry: x-height 40, stroke 11.5, 112 tall. Width depends on the variant. */
  var WM = { w: 249, wTail: 258, h: 112, sw: 11.5 };
  function wordmarkPath(tail) {
    var d = '';
    /* p : stem + bowl */
    d += 'M8 32V100';
    d += circle(28, 52, 20);
    /* o */
    d += circle(88.5, 52, 20);
    /* l : plain, or (the variant) with a small resting curl like an arm tip */
    d += tail ? 'M129 8V61Q129 72 139 72' : 'M129 8V72';
    /* v */
    d += tail ? 'M157.5 32L175.5 72L193.5 32' : 'M148 32L166 72L184 32';
    /* o */
    d += circle(tail ? 230 : 220.5, 52, 20);
    return d;
  }
  function circle(cx, cy, r) {
    return 'M' + (cx - r) + ' ' + cy + 'a' + r + ' ' + r + ' 0 1 0 ' + (r * 2) + ' 0a' + r + ' ' + r + ' 0 1 0 ' + (-r * 2) + ' 0';
  }

  /* opts: { height, color (default currentColor), tail (default false), label } */
  function wordmark(opts) {
    opts = opts || {};
    var tail = opts.tail === true;
    var h = opts.height || 40;
    var vbW = tail ? WM.wTail : WM.w;
    var w = Math.round((h * vbW / WM.h) * 100) / 100;
    return '<svg class="pv-wordmark" xmlns="' + NS + '" viewBox="0 0 ' + vbW + ' ' + WM.h + '" width="' + w + '" height="' + h + '" role="img" aria-label="' + (opts.label || 'Polvo') + '">' +
      '<path d="' + wordmarkPath(tail) + '" fill="none" stroke="' + (opts.color || 'currentColor') + '" stroke-width="' + WM.sw + '" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }

  function tile(px, fill, radius) {
    var r = radius === undefined ? 22.4 : radius;
    return '<rect width="100" height="100" rx="' + r + '" fill="' + fill + '"/>';
  }

  /*
   * icon(variant, px, opts)
   *   variant: 'face' (recommended) | 'p' | 'eight'
   *   opts: { tile, body, ink, expr, dot (lime "needs you" dot), bare (no tile), label }
   */
  function icon(variant, px, opts) {
    opts = opts || {};
    var tileFill = opts.tile || INK;
    var body = opts.body || SKY;
    var ink = opts.ink || INK;
    var s = '<svg class="pv-icon" xmlns="' + NS + '" viewBox="0 0 100 100" width="' + px + '" height="' + px + '" role="img" aria-label="' + (opts.label || 'Polvo app icon') + '">';
    if (!opts.bare) s += tile(px, tileFill);

    if (variant === 'face') {
      /* the engine's own small-size drawings, unchanged: the icon is the avatar */
      var small = px <= 20;
      var detail = px < 48 ? 'tiny' : 'small';
      var k = opts.bare ? 1 : (small ? 0.9 : 0.8);
      var off = (100 - 100 * k) / 2;
      s += '<g transform="translate(' + off + ' ' + (off + (opts.bare ? 0 : 3 * k)) + ') scale(' + k + ')">' +
        Engine.inner(Engine.POLVO, { detail: detail, expr: opts.expr || 'idle', mouth: !small, color: body, ink: ink, fg: ink, glyph: false }) + '</g>';
    } else if (variant === 'p') {
      /* monogram: the bowl of the p is the head, the stem is one arm */
      s += '<path d="M31 22V84" fill="none" stroke="' + body + '" stroke-width="13" stroke-linecap="round" stroke-linejoin="round"/>';
      s += '<circle cx="53" cy="44" r="28.5" fill="' + body + '"/>';
      s += '<path d="M46 43h0.01M64 43h0.01" fill="none" stroke="' + ink + '" stroke-width="' + (px <= 20 ? 9.5 : 7.6) + '" stroke-linecap="round"/>';
      if (px > 20) s += '<path d="M50 54Q55 58.5 60 54" fill="none" stroke="' + ink + '" stroke-width="3.8" stroke-linecap="round"/>';
    } else if (variant === 'eight') {
      /* seen from above: one centre, eight arms. The orchestrator and its team, no face. */
      var d = '';
      for (var i = 0; i < 8; i++) {
        var a = (i / 8) * Math.PI * 2 - Math.PI / 2;
        var p0 = polar(11, a), p1 = polar(25, a + 0.16), p2 = polar(33, a + 0.52);
        d += 'M' + p0 + 'Q' + p1 + ' ' + p2;
      }
      s += '<path d="' + d + '" fill="none" stroke="' + body + '" stroke-width="' + (px <= 20 ? 9.5 : 8) + '" stroke-linecap="round"/>';
      s += '<circle cx="50" cy="50" r="13" fill="' + body + '"/>';
    }
    if (opts.dot) s += '<circle cx="80" cy="20" r="15" fill="' + (opts.bare ? PAPER : tileFill) + '"/><circle cx="80" cy="20" r="10.5" fill="' + LIME + '"/>';
    return s + '</svg>';
  }
  function polar(r, a) {
    return (Math.round((50 + Math.cos(a) * r) * 100) / 100) + ' ' + (Math.round((50 + Math.sin(a) * r) * 100) / 100);
  }

  return { INK: INK, PAPER: PAPER, SKY: SKY, LIME: LIME, wordmark: wordmark, icon: icon, WM: WM };
});
