import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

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
import { GALLERY, img } from "./fixtures.js";

describe("Site", () => {
  it("renders the scoping root and provides the locale", () => {
    const { container } = render(
      <Site locale="pt-BR">
        <Footer name="Padaria" />
      </Site>,
    );
    expect(container.firstElementChild).toHaveClass("polvo-site");
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
  });
});

describe("Section + Grid", () => {
  it("labels the section by its heading and honors headingLevel", () => {
    render(
      <Section heading="Menu" intro="Fresh daily" headingLevel={3}>
        x
      </Section>,
    );
    const region = screen.getByRole("region", { name: "Menu" });
    expect(within(region).getByRole("heading", { level: 3, name: "Menu" })).toBeInTheDocument();
    expect(screen.getByText("Fresh daily")).toBeInTheDocument();
  });

  it("uses the id as anchor and a deterministic heading id", () => {
    const { container } = render(<Section id="menu" heading="Menu" />);
    expect(container.querySelector("section#menu")).toHaveAttribute(
      "aria-labelledby",
      "menu-heading",
    );
  });

  it("applies tone and width modifiers", () => {
    const { container } = render(<Section tone="alt" width="narrow" />);
    expect(container.firstElementChild).toHaveClass("polvo-site-section--alt");
    expect(container.querySelector(".polvo-site-container--narrow")).toBeInTheDocument();
  });

  it("renders an eyebrow label and wraps children only for the spread layout", () => {
    const { container, rerender } = render(
      <Section id="machine" eyebrow="02 The machine" heading="No magic" layout="spread">
        <p>body</p>
      </Section>,
    );
    const section = container.firstElementChild!;
    expect(section).toHaveAttribute("data-layout", "spread");
    expect(section.querySelector(".polvo-site-section__eyebrow")).toHaveTextContent(
      "02 The machine",
    );
    expect(section.querySelector(".polvo-site-section__body")).toHaveTextContent("body");
    // the eyebrow is not part of the region's name
    expect(screen.getByRole("region", { name: "No magic" })).toBe(section);
    rerender(
      <Section heading="No magic">
        <p>body</p>
      </Section>,
    );
    expect(container.firstElementChild).not.toHaveAttribute("data-layout");
    expect(container.querySelector(".polvo-site-section__body")).toBeNull();
  });

  it("Grid sets column count and can be a list", () => {
    render(
      <Grid as="ul" columns={4}>
        <li>a</li>
      </Grid>,
    );
    expect(screen.getByRole("list")).toHaveAttribute("data-columns", "4");
  });
});

describe("Text", () => {
  it("renders Markdown and never raw HTML", () => {
    const { container } = render(<Text>{"## Hi\n\n**bold** <script>alert(1)</script>"}</Text>);
    expect(screen.getByRole("heading", { level: 2, name: "Hi" })).toBeInTheDocument();
    expect(container.querySelector("script")).toBeNull();
  });
});

describe("Image", () => {
  it("renders figure with alt, caption and intrinsic size", () => {
    render(<Image {...img("a", "A loaf")} caption="Fresh" />);
    const el = screen.getByRole("img", { name: "A loaf" });
    expect(el).toHaveAttribute("width", "960");
    expect(el).toHaveAttribute("height", "640");
    expect(el).toHaveAttribute("loading", "lazy");
    expect(screen.getByText("Fresh").tagName).toBe("FIGCAPTION");
  });

  it("wraps in <picture> when formats are given and loads eagerly on priority", () => {
    const { container } = render(<Image {...img("a", "A")} priority />);
    expect(container.querySelector("picture source[type='image/webp']")).toBeInTheDocument();
    expect(screen.getByRole("img")).toHaveAttribute("loading", "eager");
    expect(screen.getByRole("img")).toHaveAttribute("fetchpriority", "high");
  });

  it("requires alt at the type level", () => {
    // Compile-time check only (tsc via `pnpm typecheck`); never rendered.
    const missingAlt = () => (
      // @ts-expect-error alt is required
      <Image src="/a.jpg" width={1} height={1} />
    );
    expect(typeof missingAlt).toBe("function");
  });
});

describe("SiteNav", () => {
  const links = [
    { label: "Menu", href: "#menu" },
    { label: "Visit", href: "/visit", current: true },
  ];

  it("sizes the logo for the header, not the page width", () => {
    const { container } = render(
      <SiteNav
        name="Silva"
        links={links}
        logo={{
          src: "/logo-512.png",
          srcSet: "/logo-480.png 480w, /logo-512.png 512w",
          sizes: "100vw",
          width: 512,
          height: 512,
        }}
      />,
    );
    expect(container.querySelector(".polvo-site-nav__logo")).toHaveAttribute("sizes", "4rem");
  });

  it("has a skip link, a named nav landmark and links", () => {
    render(<SiteNav name="Silva" links={links} />);
    expect(screen.getByRole("link", { name: "Skip to content" })).toHaveAttribute("href", "#main");
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("link", { name: "Visit" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("collapses behind a script-free menu toggle labelled for screen readers", () => {
    render(<SiteNav name="Silva" links={links} />);
    expect(screen.getByRole("checkbox", { name: "Menu" })).not.toBeChecked();
  });

  it("renders the CTA and localizes built-in strings", () => {
    render(
      <Site locale="pt-BR">
        <SiteNav
          name="Silva"
          links={links}
          cta={{ label: "Pedir", whatsapp: "+55 11 91234-5678" }}
        />
      </Site>,
    );
    expect(screen.getByRole("link", { name: "Ir para o conteúdo" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Pedir" })).toHaveAttribute(
      "href",
      "https://wa.me/5511912345678",
    );
  });

  it("renders an inline mark as decoration and trailing controls inside the nav", () => {
    const { container } = render(
      <SiteNav
        name="polvo"
        links={links}
        mark={<svg data-testid="mark" viewBox="0 0 10 10" />}
        extra={<button type="button">Theme</button>}
      />,
    );
    const mark = container.querySelector(".polvo-site-nav__mark");
    expect(mark).toHaveAttribute("aria-hidden", "true");
    expect(mark).toContainElement(screen.getByTestId("mark"));
    // the name stays the home link's accessible name
    expect(screen.getByRole("link", { name: "polvo" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Main navigation" });
    expect(within(nav).getByRole("button", { name: "Theme" })).toBeInTheDocument();
  });

  it("drops unsafe hrefs and rejects more than 6 links", () => {
    render(<SiteNav name="Silva" links={[{ label: "Evil", href: "javascript:alert(1)" }]} />);
    expect(screen.queryByRole("link", { name: "Evil" })).toBeNull();
    const many = Array.from({ length: 7 }, (_, i) => ({ label: `L${i}`, href: `#l${i}` }));
    expect(() => render(<SiteNav name="Silva" links={many} />)).toThrow(/at most 6/);
  });
});

describe("Hero", () => {
  it("renders an h1 by default with eager image and buttons", () => {
    render(
      <Hero
        heading="Fresh bread"
        subheading="Daily"
        eyebrow="Since 1998"
        image={img("h", "Counter")}
        actions={[
          { label: "Menu", href: "#menu" },
          { label: "Call", phone: "+55 11 3333-4444", variant: "secondary" },
        ]}
      />,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Fresh bread" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Counter" })).toHaveAttribute("loading", "eager");
    expect(screen.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:+551133334444");
    expect(screen.getByRole("link", { name: "Call" })).toHaveClass("polvo-site-button--secondary");
  });

  it("works without an image", () => {
    const { container } = render(<Hero heading="Hi" />);
    expect(container.firstElementChild).not.toHaveAttribute("data-has-image");
  });

  it("takes drawn media in the picture's place; an image wins when both are set", () => {
    const { container, rerender } = render(
      <Hero heading="Hi" media={<svg data-testid="art" viewBox="0 0 10 10" />} />,
    );
    expect(container.firstElementChild).toHaveAttribute("data-has-image", "true");
    expect(container.querySelector(".polvo-site-hero__media")).toContainElement(
      screen.getByTestId("art"),
    );
    rerender(
      <Hero
        heading="Hi"
        image={img("h", "Counter")}
        media={<svg data-testid="art" viewBox="0 0 10 10" />}
      />,
    );
    expect(screen.queryByTestId("art")).toBeNull();
    expect(screen.getByRole("img", { name: "Counter" })).toBeInTheDocument();
  });
});

describe("Gallery", () => {
  it("renders thumbnails that link to script-free lightbox views", () => {
    const { container } = render(<Gallery id="g" images={GALLERY} />);
    const thumbs = screen.getAllByRole("link", { name: /^View larger:/ });
    expect(thumbs).toHaveLength(3);
    expect(thumbs[0]).toHaveAttribute("href", "#g-1");
    expect(container.querySelector("#g-1.polvo-site-lightbox")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Image 2 of 3" })).toBeInTheDocument();
  });

  it("wraps prev/next around the ends and closes back to the gallery", () => {
    const { container } = render(<Gallery id="g" images={GALLERY} />);
    const first = container.querySelector("#g-1") as HTMLElement;
    expect(within(first).getByRole("link", { name: "Previous image" })).toHaveAttribute(
      "href",
      "#g-3",
    );
    expect(within(first).getByRole("link", { name: "Next image" })).toHaveAttribute("href", "#g-2");
    expect(within(first).getByRole("link", { name: "Close" })).toHaveAttribute("href", "#g");
  });

  it("shows captions, omits nav for a single image, enforces the 24 image cap", () => {
    render(<Gallery id="s" images={[GALLERY[0]!]} />);
    expect(screen.getByText("Our sourdough")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Next image" })).toBeNull();
    const many = Array.from({ length: 25 }, (_, i) => img(`i${i}`, `Image ${i}`));
    expect(() => render(<Gallery images={many} />)).toThrow(/at most 24/);
  });
});

describe("CardGrid", () => {
  it("renders cards; only titled-with-href cards are links", () => {
    render(
      <CardGrid
        headingLevel={2}
        items={[
          { title: "Team", text: "Hi", image: img("t", "Portrait") },
          { title: "Coffee", href: "/coffee" },
          { title: "Bad", href: "javascript:alert(1)" },
        ]}
      />,
    );
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(3);
    expect(screen.getByRole("link", { name: "Coffee" })).toHaveAttribute("href", "/coffee");
    expect(screen.queryByRole("link", { name: "Bad" })).toBeNull();
    expect(screen.getByRole("img", { name: "Portrait" })).toBeInTheDocument();
  });
});

describe("PriceList", () => {
  const groups = [
    {
      title: "Breads",
      items: [
        {
          name: "Loaf",
          description: "Sourdough",
          price: { kind: "fixed", amount: "12.50", currency: "BRL" },
        },
        { name: "Cake", price: { kind: "from", amount: "80.00", currency: "BRL" } },
        { name: "Custom", price: { kind: "on-request" } },
      ],
    },
  ] as const;

  it("formats decimal strings for the site locale", () => {
    render(
      <Site locale="pt-BR">
        <PriceList groups={groups} />
      </Site>,
    );
    expect(screen.getByText(/^R\$\s12,50$/)).toBeInTheDocument();
    expect(screen.getByText(/^A partir de R\$\s80,00$/)).toBeInTheDocument();
    expect(screen.getByText("Sob consulta")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 3, name: "Breads" })).toBeInTheDocument();
  });

  it("defaults to English strings", () => {
    render(<PriceList groups={groups} />);
    expect(screen.getByText(/^From R\$\s?80\.00$/)).toBeInTheDocument();
    expect(screen.getByText("On request")).toBeInTheDocument();
    expect(screen.getByText("Sourdough")).toBeInTheDocument();
  });
});

describe("ContactInfo", () => {
  it("builds tel, wa.me, mailto, instagram and maps links", () => {
    render(
      <ContactInfo
        address={["Rua das Flores, 10", "São Paulo"]}
        phone="+55 (11) 3333-4444"
        whatsapp="+55 11 91234-5678"
        whatsappMessage="Hi there"
        email="hi@silva.example"
        instagram="@silvabakery"
      />,
    );
    expect(screen.getByRole("link", { name: "+55 (11) 3333-4444" })).toHaveAttribute(
      "href",
      "tel:+551133334444",
    );
    expect(screen.getByRole("link", { name: "+55 11 91234-5678" })).toHaveAttribute(
      "href",
      "https://wa.me/5511912345678?text=Hi%20there",
    );
    expect(screen.getByRole("link", { name: "hi@silva.example" })).toHaveAttribute(
      "href",
      "mailto:hi@silva.example",
    );
    expect(screen.getByRole("link", { name: "@silvabakery" })).toHaveAttribute(
      "href",
      "https://www.instagram.com/silvabakery",
    );
    const maps = screen.getByRole("link", { name: "Open in Maps" });
    expect(maps.getAttribute("href")).toBe(
      "https://www.google.com/maps/search/?api=1&query=Rua%20das%20Flores%2C%2010%2C%20S%C3%A3o%20Paulo",
    );
  });

  it("embeds nothing", () => {
    const { container } = render(
      <ContactInfo address="Rua A, 1" mapsUrl="https://maps.example/x" />,
    );
    expect(container.querySelector("iframe, script, object, embed")).toBeNull();
    expect(screen.getByRole("link", { name: "Open in Maps" })).toHaveAttribute(
      "href",
      "https://maps.example/x",
    );
  });

  it("lists hours with multiple ranges and closed days, localized", () => {
    render(
      <Site locale="pt-BR">
        <ContactInfo
          hours={{
            tue: [
              { open: "08:00", close: "12:00" },
              { open: "14:00", close: "18:00" },
            ],
            sun: "closed",
            mon: [],
          }}
        />
      </Site>,
    );
    expect(screen.getByText("Terça-feira")).toBeInTheDocument();
    expect(screen.getByText("08:00–12:00, 14:00–18:00")).toBeInTheDocument();
    // Sunday and an empty Monday both read as closed; Wednesday-Saturday are not listed.
    expect(screen.getAllByText("Fechado")).toHaveLength(2);
    expect(screen.queryByText("Quarta-feira")).toBeNull();
  });

  it("renders nothing for absent data", () => {
    const { container } = render(<ContactInfo />);
    expect(container.querySelector(".polvo-site-contact__card")).toBeNull();
  });
});

describe("CTA", () => {
  it("renders a labelled band with contact-shortcut buttons", () => {
    render(
      <CTA
        heading="Book now"
        text="We reply fast."
        actions={[
          { label: "WhatsApp", whatsapp: "5511912345678", message: "Oi" },
          { label: "Email", email: "a@b.example", variant: "secondary" },
        ]}
      />,
    );
    expect(screen.getByRole("region", { name: "Book now" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 2 })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "WhatsApp" })).toHaveAttribute(
      "href",
      "https://wa.me/5511912345678?text=Oi",
    );
    expect(screen.getByRole("link", { name: "Email" })).toHaveAttribute(
      "href",
      "mailto:a@b.example",
    );
  });
});

describe("Footer", () => {
  it("renders contentinfo with copyright, contact and social links", () => {
    render(
      <Footer
        name="Silva"
        tagline="Baked fresh"
        year={2026}
        legal="CNPJ 00.000.000/0001-00"
        contact={{ address: "Rua A, 1", email: "hi@silva.example" }}
        social={[
          { label: "Instagram", href: "https://instagram.com/silva" },
          { label: "Bad", href: "javascript:alert(1)" },
        ]}
      />,
    );
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
    expect(screen.getByText("© 2026 Silva · CNPJ 00.000.000/0001-00")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Instagram" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Bad" })).toBeNull();
    expect(screen.getByText("Rua A, 1")).toBeInTheDocument();
  });

  it("omits the year when not given (never reads the clock)", () => {
    render(<Footer name="Silva" />);
    expect(screen.getByText("© Silva")).toBeInTheDocument();
  });
});

describe("Testimonials", () => {
  it("renders quotes as figures with attribution", () => {
    render(
      <Testimonials
        items={[
          { quote: "Great!", author: "Ana", role: "Regular" },
          { quote: "Loved it.", author: "Bia" },
        ]}
      />,
    );
    expect(screen.getAllByRole("figure")).toHaveLength(2);
    expect(screen.getByText("Great!").closest("blockquote")).toBeInTheDocument();
    expect(screen.getByText("Regular")).toBeInTheDocument();
    expect(screen.getByRole("list")).toHaveAttribute("data-columns", "2");
  });
});

describe("FAQ", () => {
  it("renders native disclosures, closed by default, with paragraphs", () => {
    const { container } = render(
      <FAQ
        items={[
          { question: "Delivery?", answer: "Yes.\n\nWithin 5 km." },
          { question: "Parking?", answer: "Street." },
        ]}
      />,
    );
    const details = container.querySelectorAll("details");
    expect(details).toHaveLength(2);
    expect(details[0]).not.toHaveAttribute("open");
    expect(details[0]!.querySelector("summary")).toHaveTextContent("Delivery?");
    expect(details[0]!.querySelectorAll("p")).toHaveLength(2);
  });
});
