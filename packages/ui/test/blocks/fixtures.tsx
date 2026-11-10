import {
  CardGrid,
  ContactInfo,
  CTA,
  FAQ,
  Footer,
  Gallery,
  Hero,
  PriceList,
  Section,
  Site,
  SiteNav,
  Testimonials,
  Text,
  type GalleryImage,
  type SiteImageSource,
  type SiteLocale,
} from "../../src/index.js";

export function img(name: string, alt: string): SiteImageSource {
  return {
    src: `/assets/${name}-960.jpg`,
    srcSet: `/assets/${name}-480.jpg 480w, /assets/${name}-960.jpg 960w`,
    sizes: "(min-width: 800px) 50vw, 100vw",
    width: 960,
    height: 640,
    alt,
    sources: [
      {
        type: "image/webp",
        srcSet: `/assets/${name}-480.webp 480w, /assets/${name}-960.webp 960w`,
      },
    ],
  };
}

export const GALLERY: GalleryImage[] = [
  { ...img("loaf", "Sourdough loaf"), caption: "Our sourdough" },
  img("croissant", "Croissants on a tray"),
  img("cake", "Chocolate cake"),
];

/** A whole page, one of every block: the light/dark + SSR fixture. */
export function SamplePage({ locale = "en" }: { locale?: SiteLocale }) {
  return (
    <Site locale={locale}>
      <SiteNav
        name="Silva Bakery"
        links={[
          { label: "Menu", href: "#menu" },
          { label: "Visit", href: "#visit" },
        ]}
        cta={{ label: "Order", whatsapp: "+55 11 91234-5678" }}
      />
      <main id="main">
        <Hero
          heading="Bread baked every morning"
          subheading="Sourdough, pastries and coffee."
          image={img("hero", "Bakery counter")}
          actions={[{ label: "See the menu", href: "#menu" }]}
        />
        <Section id="about" heading="Our story" tone="alt">
          <Text>{"We bake **small batches**.\n\n- Slow dough\n- Local flour"}</Text>
        </Section>
        <Section id="menu" heading="Menu">
          <PriceList
            groups={[
              {
                title: "Breads",
                items: [
                  { name: "Sourdough", price: { kind: "fixed", amount: "12.50", currency: "BRL" } },
                  { name: "Cake", price: { kind: "from", amount: "80.00", currency: "BRL" } },
                  { name: "Custom order", price: { kind: "on-request" } },
                ],
              },
            ]}
          />
        </Section>
        <Section heading="Specials">
          <CardGrid
            items={[
              { title: "Croissant", text: "Buttery.", image: img("croissant", "Croissant") },
              { title: "Coffee", text: "Fresh.", href: "/coffee" },
            ]}
          />
        </Section>
        <Section heading="Gallery">
          <Gallery images={GALLERY} />
        </Section>
        <Section heading="Kind words">
          <Testimonials
            items={[{ quote: "Best bread in town.", author: "Ana", role: "Regular" }]}
          />
        </Section>
        <Section heading="Questions">
          <FAQ items={[{ question: "Do you deliver?", answer: "Yes.\n\nWithin 5 km." }]} />
        </Section>
        <Section id="visit" heading="Visit us">
          <ContactInfo
            address={["Rua das Flores, 10", "São Paulo"]}
            phone="+55 11 3333-4444"
            whatsapp="+55 11 91234-5678"
            email="hello@silva.example"
            instagram="@silvabakery"
            hours={{ mon: [{ open: "07:00", close: "19:00" }], sun: "closed" }}
          />
        </Section>
        <CTA
          heading="Order for tomorrow"
          text="Message us before 6pm."
          actions={[{ label: "WhatsApp us", whatsapp: "+55 11 91234-5678", message: "Hi!" }]}
        />
      </main>
      <Footer
        name="Silva Bakery"
        tagline="Baked fresh."
        contact={{ phone: "+55 11 3333-4444" }}
        social={[{ label: "Instagram", href: "https://www.instagram.com/silvabakery" }]}
        year={2026}
      />
    </Site>
  );
}
