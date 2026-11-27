/*
 * GLSL for the `dither` style's two passes, ported from the spike: the lit figure into a small
 * target (a G-buffer: red is light, green marks the cloth, blue the head), then the 1-bit dither
 * over it in two colours, paper and ink. Paper and ink are uniforms the style reads from the
 * page's `--polvo-char-*` tokens; no colour is written here. `uRound` cuts the picture to a disc
 * with a clear outside, for avatars.
 */

export const SCENE_VS = `
    attribute vec3 aPos; attribute vec3 aNor; attribute vec4 aAtt;
    uniform mat4 uMVP; uniform mat3 uRot, uHead; uniform vec3 uPivot; uniform float uBreath;
    varying vec3 vN; varying vec3 vP; varying vec4 vAtt;
    void main() {
      vec3 q = aPos, n = aNor;
      if (aAtt.y > 0.9) {                                   // torso: shoulders rise, chest fills
        float wt = 1.0 - smoothstep(-3.0, -0.6, q.y);
        q.y += uBreath * (0.02 + 0.035 * wt); q.x *= 1.0 + 0.01 * uBreath * wt; q.z += 0.04 * uBreath * wt;
      } else {                                              // head bone, blended down the neck
        float w = smoothstep(-1.7, 0.7, q.y);
        q = mix(q, uPivot + uHead * (q - uPivot), w); n = mix(n, uHead * n, w);
        q.y += uBreath * 0.02;
      }
      vP = aPos; vN = uRot * n; vAtt = aAtt; gl_Position = uMVP * vec4(q, 1.0);
    }`;

export const SCENE_FS = `
    precision highp float;
    varying vec3 vN; varying vec3 vP; varying vec4 vAtt;
    uniform vec3 uLight, uEye;
    uniform float uHA[11], uHE[11], uFA[7], uFE[7];
    uniform float uFade, uSpeckle, uStubble, uContrast, uRim, uLipDark, uLipSoft, uIris, uEyeWhite, uLash, uHairLight, uStrand;
    uniform vec4 uBrow, uBrowAnim; uniform vec2 uBrow2;
    float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
    float hairline(float az) {
      float r = uHE[0];
      for (int i = 0; i < 10; i++) if (az >= uHA[i]) r = mix(uHE[i], uHE[i + 1], clamp((az - uHA[i]) / (uHA[i + 1] - uHA[i]), 0.0, 1.0));
      return r;
    }
    float fadeline(float az) {
      float r = uFE[0];
      for (int i = 0; i < 6; i++) if (az >= uFA[i]) r = mix(uFE[i], uFE[i + 1], clamp((az - uFA[i]) / (uFA[i + 1] - uFA[i]), 0.0, 1.0));
      return r;
    }
    void main() {
      if (vAtt.y > 0.9) { gl_FragColor = vec4(0.0, 1.0, 1.0, 1.0); return; }
      vec3 n = normalize(vN);
      float d = max(dot(n, uLight), 0.0);
      if (vAtt.y > 0.8) { gl_FragColor = vec4(0.0, 0.0, 1.0, 1.0); return; }             // glasses
      if (vAtt.y > 0.62) { if (uLash < 0.5) discard; gl_FragColor = vec4(0.0, 0.0, 1.0, 1.0); return; }
      if (vAtt.y > 0.45) { gl_FragColor = vec4(vAtt.x > uIris ? 0.0 : uEyeWhite * (0.6 + 1.6 * d), 0.0, 1.0, 1.0); return; }
      if (vAtt.y > 0.36) { gl_FragColor = vec4(0.5 + 0.6 * d, 0.0, 1.0, 1.0); return; }
      if (vAtt.y > 0.25) { gl_FragColor = vec4(0.10 * d, 0.0, 1.0, 1.0); return; }
      float lum = pow(d, uContrast) * 0.85;
      lum += pow(1.0 - abs(n.z), 3.0) * uRim * smoothstep(-0.1, 0.5, n.x);
      lum *= 1.0 - uLipDark * smoothstep(0.5 - 0.5 * uLipSoft, 0.5 + 0.5 * uLipSoft + 0.02, vAtt.z);
      lum *= 1.0 - smoothstep(0.02, 0.13, vAtt.y);
      float bx = (abs(vP.x) - uEye.x) / 0.5;
      float by = uEye.y + uBrow.z + uBrow.w * (1.0 - bx * bx) - 0.03 * max(-bx, 0.0) + uBrow2.x * bx;
      vec2 ba = vP.x > 0.0 ? uBrowAnim.xz : uBrowAnim.yw;
      by += ba.x + ba.y * clamp(0.5 - bx, 0.0, 1.0);
      float bt = mix(0.085, 0.04, smoothstep(-0.2, 0.8 * uBrow.y, bx)) * uBrow.x;
      float brow = (1.0 - smoothstep(bt * 0.6, bt + 0.0001, abs(vP.y - by))) * step(-0.6 * uBrow.y, bx) * step(bx, 0.8 * uBrow.y) * step(uEye.z - 0.9, vP.z);
      lum *= 1.0 - uBrow2.y * brow * (1.0 - step(0.5, vAtt.w));
      vec3 dd = vP - vec3(0.0, 1.9, 0.1);
      float rr = length(dd); dd /= rr;
      float el = degrees(asin(dd.y)), az = degrees(atan(abs(dd.x), dd.z));
      float e0 = hairline(az);
      float hair = smoothstep(e0 - 0.8, e0 + 1.6, el) * step(1.0, rr);
      hair = max(hair, step(0.9, vAtt.w));
      float bw = vAtt.w > 0.9 ? 0.0 : clamp((vAtt.w - 0.5) / 0.35, 0.0, 1.0);          // how thick the beard is here
      float span = mix(uFade, 12.0, 1.0 - smoothstep(30.0, 75.0, az));
      float thick = max(smoothstep(0.0, 1.0, (el - fadeline(az)) / span), step(0.9, vAtt.w));
      float strand = uStrand * (1.0 - step(0.5, vAtt.w) * step(vAtt.w, 0.9));
      float curl = mix(hash(floor(vP * 34.0)), hash(floor(vP * vec3(58.0, 7.0, 58.0))), strand);
      // a built hairstyle carries its own strand coordinate (x) and brightness (z), so strands follow the hair
      float flow = step(0.9, vAtt.w) * step(vAtt.w, 0.97);
      float sid = floor(vAtt.x * 96.0 + 0.5 * hash(floor(vP * 9.0)));
      curl = mix(curl, hash(vec3(sid, floor(vP.y * 1.5 + 7.0 * hash(vec3(sid, 3.0, 5.0))), 11.0)), flow);
      float sh = mix(1.0, vAtt.z * 2.0, flow);
      float dark = step(1.0 - uSpeckle * sh, curl) * (0.10 + d * 0.40) * min(sh, 1.3);
      float fair = (0.22 + 0.55 * d) * (0.58 + 0.42 * curl) * mix(0.55, 1.2, clamp(sh * 0.5, 0.0, 1.0));
      float hairLum = mix(dark, fair, uHairLight);
      float stubble = lum * mix(1.0 - uStubble, 0.1, smoothstep(0.0, 0.4, thick));
      hairLum = mix(stubble, hairLum, smoothstep(0.25, 0.7, thick));
      lum = mix(lum, hairLum, hair);
      // a beard fades like the hair does: skin, then shadow, then texture
      lum = mix(lum * (1.0 - 0.62 * smoothstep(0.0, 0.6, bw)), dark, smoothstep(0.5, 0.95, bw) * step(0.001, bw));
      gl_FragColor = vec4(lum, 0.0, 1.0, 1.0);
    }`;

export const POST_VS = `attribute vec2 aPos; void main() { gl_Position = vec4(aPos, 0.0, 1.0); }`;

export const POST_FS = `
    precision highp float;
    uniform sampler2D uScene;
    uniform vec2 uGrid; uniform float uCell, uT, uLevel, uEnergy, uCollar, uGain, uGrain, uFray, uSpeech, uTears;
    uniform vec3 uPaper, uInk;
    uniform float uRound; uniform vec2 uSize;
    float h1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
    float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
    float bayer2(vec2 a) { a = floor(a); return fract(a.x / 2.0 + a.y * a.y * 0.75); }
    #define bayer4(a) (bayer2(0.5 * (a)) * 0.25 + bayer2(a))
    #define bayer8(a) (bayer4(0.5 * (a)) * 0.25 + bayer2(a))
    float spike(float row, float k) { return pow(h2(vec2(row, k)), 3.0) * (h2(vec2(row + 31.0, k)) < 0.5 ? -1.0 : 1.0); }
    float spikes(float row, float t) { float k = floor(t), f = fract(t); f = f * f * (3.0 - 2.0 * f); return mix(spike(row, k), spike(row, k + 1.0), f); }
    void main() {
      vec2 dc = gl_FragCoord.xy / uSize - 0.5;
      if (uRound > 0.5 && dot(dc, dc) > 0.25) { gl_FragColor = vec4(0.0); return; }
      vec2 c = floor(gl_FragCoord.xy / uCell);
      float row = c.y, lv = uLevel * uSpeech;
      float band = floor(row / 3.0), tk = floor(uT * 14.0);
      float tear = h2(vec2(band, tk)) > 1.0 - 0.045 * uLevel * uTears ? (h2(vec2(band + 7.0, tk)) - 0.5) * uGrid.y * 0.07 : 0.0;
      float below = (uCollar - row) / uGrid.y;
      float amp = uGrid.y * (0.004 + 0.085 * clamp(below, 0.0, 1.0)) * smoothstep(0.0, 0.05, below) * uFray;
      float off = amp * (spikes(row, uT * 0.55) * (0.75 + 0.5 * uEnergy * uSpeech)
                       + spikes(row + 400.0, uT * 9.0) * lv * 0.7 + sin(row * 0.33 - uT * 9.0) * lv * 0.22);
      vec4 s0 = texture2D(uScene, (c + vec2(tear, 0.0) + 0.5) / uGrid);
      vec4 s1 = texture2D(uScene, (c + vec2(tear + floor(off), 0.0) + 0.5) / uGrid);
      bool head = s0.b > 0.5 && s0.g < 0.5;
      bool cloth = s1.g > 0.5 || (s0.g > 0.5 && s1.b > 0.5);
      vec3 col = uPaper;
      if (head) {
        float v = s0.r * uGain * (1.0 + 0.06 * sin(uT * 0.8));
        vec2 jit = floor(vec2(h1(tk), h1(tk + 3.0)) * 8.0) * step(0.6, lv);
        float thr = bayer8(c + jit) + (h2(c + tk) - 0.5) * (uGrain + 0.30 * lv);
        col = v > thr * 0.92 + 0.05 ? uPaper : uInk;
      } else if (cloth) col = uInk;
      gl_FragColor = vec4(col, 1.0);
    }`;
