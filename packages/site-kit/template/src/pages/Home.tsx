import { CTA, FAQ, Footer, Hero, Section, Site, SiteNav, Text } from "@polvo/ui";

import { site } from "../site";

// The starter page. Replace the words with the real content; keep everything inside <Site>.
// Links between pages: write them root-relative ("/about/"); the build makes them relative.
export default function Home() {
  return (
    <Site locale={site.lang === "pt-BR" ? "pt-BR" : "en"}>
      <SiteNav name={site.title} links={[{ label: "About", href: "#about" }]} />
      <main id="main">
        <Hero heading={site.title} subheading={site.description} />
        <Section id="about" heading="About" width="narrow">
          <Text>{"Say what this page is for, in two or three sentences."}</Text>
        </Section>
        <Section heading="Questions" width="narrow">
          <FAQ items={[{ question: "Who is this for?", answer: "Say who." }]} />
        </Section>
        <CTA heading="Get in touch" actions={[{ label: "Write to us", email: "hello@example.com" }]} />
      </main>
      <Footer name={site.title} />
    </Site>
  );
}
