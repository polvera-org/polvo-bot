#!/usr/bin/env node
// Forwards one gh command to the host broker. The GitHub token never enters this process.
import { readFileSync } from "node:fs";
import http from "node:http";
import { stdin } from "node:process";

const rules = "Rules: /opt/polvo/agent/README.md";
const fail = (text) => {
  process.stderr.write(`polvo: ${text}\n${rules}\n`);
  process.exit(1);
};

const url = process.env.POLVO_BROKER_URL ?? "";
const file = process.env.POLVO_BROKER_TOKEN_FILE ?? "";
if (!/^http:\/\/(127\.0\.0\.1|localhost)(:[0-9]{1,5})?\/?$/.test(url)) {
  fail("the GitHub broker is not on this run, so gh did not run.");
}

let token = "";
try {
  token = readFileSync(file, "utf8").trim();
} catch {
  token = "";
}
if (!/^[0-9a-f]{64}$/.test(token)) {
  fail("no GitHub credential for this run, so gh did not run. Ask the owner to connect GitHub for this space.");
}

const chunks = [];
if (!stdin.isTTY) {
  for await (const chunk of stdin) chunks.push(chunk);
}
const input = Buffer.concat(chunks);
if (input.length > 1_000_000) fail("that input is too large, so gh did not run.");

const body = JSON.stringify({ args: process.argv.slice(2), stdin: input.toString("utf8") });
const target = new URL("/broker/gh", url.endsWith("/") ? url : `${url}/`);
const req = http.request(
  target,
  {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    },
  },
  (res) => {
    const out = [];
    res.on("data", (c) => out.push(c));
    res.on("end", () => {
      const text = Buffer.concat(out).toString("utf8");
      if (res.statusCode !== 200) {
        process.stderr.write(text.endsWith("\n") ? text : `${text}\n`);
        process.exit(1);
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        process.stderr.write(text);
        process.exit(1);
      }
      if (typeof parsed.stdout === "string" && parsed.stdout) process.stdout.write(parsed.stdout);
      if (typeof parsed.stderr === "string" && parsed.stderr) process.stderr.write(parsed.stderr);
      process.exit(Number.isInteger(parsed.code) ? parsed.code : 1);
    });
  },
);
req.on("error", () => fail("the GitHub broker did not answer, so gh did not run."));
req.setTimeout(60_000, () => req.destroy());
req.end(body);
