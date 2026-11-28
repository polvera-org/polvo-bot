// node --test scripts/dev-stack-voice.test.mjs
// The voice listener's port on the development stack and the workspace stack: published on the
// host's loopback only, and only while polvo.env sets POLVO_VOICE_URL (dev-stack-voice.mjs,
// deploy/workspace/compose.voice.yaml).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { VOICE_COMPOSE, VOICE_PORT, voiceOn } from "./dev-stack-voice.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

test("voiceOn: only a POLVO_VOICE_URL line with a value; the last one wins", () => {
  assert.equal(voiceOn(""), false);
  assert.equal(voiceOn("POLVO_LOG_LEVEL=info\n"), false);
  assert.equal(voiceOn("POLVO_VOICE_URL=\n"), false);
  assert.equal(voiceOn("#POLVO_VOICE_URL=https://my-mac.tail1234.ts.net\n"), false);
  assert.equal(voiceOn("POLVO_VOICE_URL=https://my-mac.tail1234.ts.net\n"), true);
  assert.equal(voiceOn("  POLVO_VOICE_URL=https://my-mac.tail1234.ts.net  \n"), true);
  assert.equal(voiceOn("POLVO_VOICE_URL=https://a.ts.net\nPOLVO_VOICE_URL=\n"), false);
  assert.equal(voiceOn("POLVO_VOICE_URLX=https://a.ts.net\n"), false);
});

test("compose.voice.yaml publishes the voice port on 127.0.0.1 only, and nothing else", () => {
  const body = read(`deploy/workspace/${VOICE_COMPOSE}`);
  const ports = body.split("\n").filter((l) => /^\s+- "/.test(l));
  assert.deepEqual(ports, [`      - "127.0.0.1:\${POLVO_HOST_VOICE_PORT:-${VOICE_PORT}}:${VOICE_PORT}"`]);
  assert.doesNotMatch(body.replace(/^#.*$/gm, ""), /0\.0\.0\.0/);
});

test("compose.yaml fixes the listener's port inside the container and does not publish it itself", () => {
  const body = read("deploy/workspace/compose.yaml");
  assert.match(body, new RegExp(`^\\s+POLVO_VOICE_PORT: "${VOICE_PORT}"$`, "m"));
  assert.match(body, /^\s+POLVO_HOST: 0\.0\.0\.0\b/m);
  assert.doesNotMatch(body, new RegExp(`- "[^"]*:${VOICE_PORT}"`));
});

test("dev-stack.mjs and bin/polvo add compose.voice.yaml when polvo.env sets POLVO_VOICE_URL", () => {
  const dev = read("scripts/dev-stack.mjs");
  assert.match(dev, /voiceOn\(/);
  assert.match(dev, /VOICE_COMPOSE/);
  const polvo = read("deploy/workspace/polvo");
  assert.match(polvo, /voice_on\(\) \{ \[ -n "\$\(kv_get "\$DIR\/polvo\.env" POLVO_VOICE_URL\)" \]; \}/);
  assert.match(polvo, /if voice_on; then printf '%s\\n' -f "\$DIR\/compose\.voice\.yaml"; fi/);
});
