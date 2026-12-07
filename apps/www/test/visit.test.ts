// @vitest-environment node
// The anonymous visit count: one beacon per page load with the page, the timezone, the linking
// site's domain, the campaign tags and the landing button. Nothing that identifies anyone, and
// nothing at all from a development copy.
import { describe, expect, it, vi } from "vitest";

import { sendVisit, shouldSend, visitPayload, VISIT_PATH, type VisitWindow } from "../src/visit";

const at = (href: string) => new URL(href);

function fakeWindow(href: string, referrer = "", beacon = vi.fn(() => true)) {
  const url = at(href);
  const win: VisitWindow = {
    location: url,
    document: { referrer },
    navigator: { sendBeacon: beacon },
  };
  return { win, beacon };
}

describe("visit payload", () => {
  it("names the page, the timezone, the linking domain, the tags and the button, and nothing else", () => {
    const payload = visitPayload(
      at("https://polvo.work/waitlist?utm_source=x&utm_medium=social&utm_campaign=launch&from=hero&email=a@b.c"),
      "https://news.ycombinator.com/item?id=1",
      "America/Sao_Paulo",
    );
    expect(payload).toEqual({
      path: "/waitlist",
      tz: "America/Sao_Paulo",
      ref: "news.ycombinator.com",
      utm_source: "x",
      utm_medium: "social",
      utm_campaign: "launch",
      button: "hero",
    });
  });

  it("leaves out the linking site when it is this site, or there is none, or it is not a URL", () => {
    expect(visitPayload(at("https://polvo.work/terms"), "https://polvo.work/waitlist", "UTC").ref).toBe("");
    expect(visitPayload(at("https://polvo.work/"), "", "UTC").ref).toBe("");
    expect(visitPayload(at("https://polvo.work/"), "not a url", "UTC").ref).toBe("");
  });

  it("sends the page, never the path typed: any other path is the landing", () => {
    const path = (p: string) => visitPayload(at(`https://polvo.work${p}`), "", "UTC").path;
    expect(path("/")).toBe("/");
    expect(path("/waitlist/")).toBe("/waitlist");
    expect(path("/terms.html")).toBe("/terms");
    expect(path("/privacy")).toBe("/privacy");
    expect(path("/someone@example.com")).toBe("/");
  });

  it("sends empty strings for what is missing, and cuts long values", () => {
    const payload = visitPayload(at(`https://polvo.work/?utm_source=${"a".repeat(500)}`), "", undefined);
    expect(payload).toMatchObject({ tz: "", utm_medium: "", utm_campaign: "", button: "" });
    expect(payload.utm_source).toHaveLength(200);
  });
});

describe("sending", () => {
  it("never sends from a development build or a local server", () => {
    expect(shouldSend("polvo.work", false)).toBe(true);
    expect(shouldSend("polvo.work", true)).toBe(false);
    for (const host of ["localhost", "127.0.0.1", "[::1]", "0.0.0.0"]) expect(shouldSend(host, false)).toBe(false);
  });

  it("posts one beacon of JSON as text, to the forms server's /v/hit", () => {
    const { win, beacon } = fakeWindow("https://polvo.work/?from=top", "https://github.com/");
    sendVisit(win, { dev: false, api: "https://api.polvo.work", timeZone: "Europe/Lisbon" });
    expect(VISIT_PATH).toBe("/v/hit");
    expect(beacon).toHaveBeenCalledTimes(1);
    const [url, body] = beacon.mock.calls[0] as unknown as [string, string];
    expect(url).toBe("https://api.polvo.work/v/hit");
    /* a string body goes as text/plain: no CORS preflight, no cookies asked for */
    expect(typeof body).toBe("string");
    expect(JSON.parse(body)).toEqual({
      path: "/",
      tz: "Europe/Lisbon",
      ref: "github.com",
      utm_source: "",
      utm_medium: "",
      utm_campaign: "",
      button: "top",
    });
  });

  it("sends nothing in development or from localhost", () => {
    const dev = fakeWindow("https://polvo.work/");
    sendVisit(dev.win, { dev: true, api: "https://api.polvo.work", timeZone: "UTC" });
    expect(dev.beacon).not.toHaveBeenCalled();
    const local = fakeWindow("http://localhost:4400/waitlist");
    sendVisit(local.win, { dev: false, api: "https://api.polvo.work", timeZone: "UTC" });
    expect(local.beacon).not.toHaveBeenCalled();
  });

  it("fails silently: no beacon support, or a beacon that throws, is not an error", () => {
    const { win } = fakeWindow("https://polvo.work/");
    const none: VisitWindow = { ...win, navigator: {} };
    expect(() => sendVisit(none, { dev: false, api: "https://api.polvo.work", timeZone: "UTC" })).not.toThrow();
    const throwing = fakeWindow(
      "https://polvo.work/",
      "",
      vi.fn(() => {
        throw new Error("blocked");
      }),
    );
    expect(() => sendVisit(throwing.win, { dev: false, api: "https://api.polvo.work", timeZone: "UTC" })).not.toThrow();
    expect(throwing.beacon).toHaveBeenCalledTimes(1);
  });
});
