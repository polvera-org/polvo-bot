// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import * as content from "../src/content";

const html = readFileSync(fileURLToPath(new URL("../index.html", import.meta.url)), "utf8");
const waitlistHtml = readFileSync(
  fileURLToPath(new URL("../waitlist.html", import.meta.url)),
  "utf8",
);
const words = JSON.stringify(content);

describe("what the page says about itself", () => {
  it("lives at polvo.work", () => {
    expect(content.DOMAIN).toBe("polvo.work");
    expect(html).toContain('<link rel="canonical" href="https://polvo.work/" />');
    expect(html).toContain('<meta property="og:url" content="https://polvo.work/" />');
    expect(html).toMatch(/<meta\s+property="og:title"/);
    expect(html).toMatch(/<meta\s+property="og:description"/);
  });

  it("gives /waitlist its own title, description and address, on the same app", () => {
    expect(waitlistHtml).toContain(`<title>${content.WAITLIST.title}</title>`);
    expect(waitlistHtml).toContain('<link rel="canonical" href="https://polvo.work/waitlist" />');
    expect(waitlistHtml).toContain('<meta property="og:url" content="https://polvo.work/waitlist" />');
    expect(waitlistHtml).toMatch(/<meta\s+name="description"\s+content="[^"]*waitlist/);
    expect(waitlistHtml).toMatch(/<meta\s+property="og:title"\s+content="[^"]*waitlist/);
    expect(waitlistHtml).toMatch(/<meta\s+property="og:description"/);
    expect(waitlistHtml).toContain('<div id="root"></div>');
    expect(waitlistHtml).toContain('<script type="module" src="/src/main.tsx"></script>');
  });

  it("says on the waitlist what it sends without asking", () => {
    /* every key capture.ts reads, in the visitor's words */
    const notice = content.WAITLIST.privacy;
    expect(notice).toMatch(/page that sent you/);
    expect(notice).toMatch(/campaign tags/);
    expect(notice).toMatch(/which button brought you/);
    expect(notice).toMatch(/browser's language/);
  });

  it("never calls itself unfinished", () => {
    const unfinished = /in development|not released|isn.t released|unreleased|\bbeta\b/i;
    expect(html).not.toMatch(unfinished);
    expect(waitlistHtml).not.toMatch(unfinished);
    expect(words).not.toMatch(unfinished);
  });

  it("does not put the app, or anything an agent publishes, on polvo.work", () => {
    /* the domain is the product's home; your polvo runs on your own computer */
    expect(words.split(content.DOMAIN)).toHaveLength(2);
    expect(content.APP_URL).not.toContain(content.DOMAIN);
    expect(content.MOCK.approval.summary).toContain("visible only to you");
    expect(content.DEMO.approval.summary).toContain("visible only to you");
    expect(words).not.toMatch(/app store listing|sign up|our servers|our cloud/i);
    expect(content.YOURS.lede).toContain("Self-host today; managed hosting is coming.");
    expect(words).not.toMatch(/no hosted (version|service)/i);
  });

  it("keeps Polvo the app's mascot and Ori the main agent", () => {
    /* Polvo greets and hosts setup; the agent you talk to is Ori unless you rename it */
    const asAgent =
      /Polvo is your main agent|(tell|give|ask) Polvo|One chat with me|You talk to me|Behind me|\bI stop\b|mine or a teammate/i;
    expect(html).not.toMatch(asAgent);
    expect(words).not.toMatch(asAgent);
    /* the product is lowercase polvo; capital Polvo is the mascot */
    expect(words).not.toMatch(/Your Polvo\b|Is Polvo a\b/);
    expect(html).toMatch(/<meta\s+name="description"\s+content="[^"]*Ori/);
    const faq = content.FAQ_SECTION.items.map((item) => item.answer).join(" ");
    expect(faq).toContain("Polvo is the app's mascot");
    expect(faq).toContain("Ori unless you");
  });

  it("marks what does not exist yet as Soon, and nothing else", () => {
    const soon = content.CONNECTIONS.items.filter((item) => item.soon).map((item) => item.name);
    expect(soon).toEqual(["Google Workspace"]);
    expect(content.CONNECTIONS.items.map((item) => item.name)).toContain("Slack");
    expect(content.CONNECTIONS.items[0]!.name).toBe("Slack");
    /* it is also on the list of what it can't do yet */
    expect(content.LIMITS.items.map((item) => item.title).join(" ")).toContain("Google Workspace");
  });
});
