import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CardGrid,
  ContactInfo,
  CTA,
  FAQ,
  Footer,
  Gallery,
  Grid,
  Hero,
  Image,
  PriceList,
  Section,
  Site,
  SiteNav,
  Testimonials,
  Text,
} from "../../src/index.js";
import { GALLERY, img, SamplePage } from "./fixtures.js";

// React only flushes effects in a test environment that says it is one.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.restoreAllMocks());

/** Each block alone, server-rendered, with a phrase that proves its content is in the HTML. */
const CASES: Array<[string, React.ReactElement, string]> = [
  [
    "SiteNav",
    <SiteNav key="n" name="Silva" links={[{ label: "Menu", href: "#menu" }]} />,
    'href="#menu"',
  ],
  ["Hero", <Hero key="h" heading="Fresh bread" image={img("h", "Counter")} />, "Fresh bread"],
  ["Section", <Section key="s" heading="Our story" intro="Hello" />, "Our story"],
  [
    "Grid",
    <Grid key="g" as="ul" columns={2}>
      <li>cell</li>
    </Grid>,
    "cell",
  ],
  ["Text", <Text key="t">{"Some **bold** text"}</Text>, "<strong>bold</strong>"],
  ["Image", <Image key="i" {...img("i", "A loaf")} caption="Cap" />, 'alt="A loaf"'],
  ["Gallery", <Gallery key="ga" id="g" images={GALLERY} />, 'href="#g-2"'],
  ["CardGrid", <CardGrid key="c" items={[{ title: "Croissant", text: "Buttery" }]} />, "Buttery"],
  [
    "PriceList",
    <PriceList
      key="p"
      groups={[
        { items: [{ name: "Loaf", price: { kind: "fixed", amount: "12.50", currency: "USD" } }] },
      ]}
    />,
    "$12.50",
  ],
  ["ContactInfo", <ContactInfo key="ci" phone="+55 11 3333-4444" />, 'href="tel:+551133334444"'],
  [
    "CTA",
    <CTA key="cta" heading="Order now" actions={[{ label: "Go", href: "/go" }]} />,
    "Order now",
  ],
  ["Footer", <Footer key="f" name="Silva" year={2026} />, "© 2026 Silva"],
  ["Testimonials", <Testimonials key="te" items={[{ quote: "Great", author: "Ana" }]} />, "Great"],
  ["FAQ", <FAQ key="q" items={[{ question: "Delivery?", answer: "Yes" }]} />, "<summary"],
];

describe("SSR: renderToString", () => {
  it.each(CASES)("%s renders meaningful, script-free HTML", (_name, element, phrase) => {
    const html = renderToString(<Site>{element}</Site>);
    expect(html).toContain(phrase);
    expect(html).toContain('class="polvo-site"');
    expect(html).not.toMatch(/<script|javascript:|undefined|\[object/i);
  });

  it("is deterministic (same props, same bytes) in both locales", () => {
    for (const locale of ["en", "pt-BR"] as const) {
      expect(renderToString(<SamplePage locale={locale} />)).toBe(
        renderToString(<SamplePage locale={locale} />),
      );
    }
  });

  it("renders the whole page with content present and no embeds", () => {
    const html = renderToString(<SamplePage />);
    for (const phrase of [
      "Bread baked every morning",
      "Our story",
      "$12.50",
      "Do you deliver?",
      "Visit us",
      "© 2026 Silva Bakery",
    ]) {
      expect(html).toContain(phrase);
    }
    expect(html).not.toMatch(/<(script|iframe|object|embed|form)\b/i);
    // Every URL on the page is relative or points at a link target, never an auto-loaded resource.
    const loaded = [...html.matchAll(/\b(?:src|srcset)="([^"]+)"/gi)].flatMap((m) =>
      m[1]!.split(",").map((s) => s.trim().split(/\s+/)[0]!),
    );
    expect(loaded.length).toBeGreaterThan(0);
    for (const url of loaded) expect(url.startsWith("/assets/")).toBe(true);
  });

  it("hydrates without mismatch warnings (ids and markup are stable)", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const container = document.createElement("div");
    container.innerHTML = renderToString(<SamplePage locale="pt-BR" />);
    document.body.append(container);
    await act(async () => {
      hydrateRoot(container, <SamplePage locale="pt-BR" />);
      await Promise.resolve();
    });
    expect(errors).not.toHaveBeenCalled();
    container.remove();
  });
});
