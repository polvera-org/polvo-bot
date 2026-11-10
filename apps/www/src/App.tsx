import {
  AgentAvatar,
  Badge,
  CardGrid,
  CTA,
  FAQ,
  Footer,
  Grid,
  Hero,
  Section,
  Site,
  SiteNav,
  ThemeProvider,
} from "@polvo/ui";

import { ChatMock } from "./art/ChatMock";
import {
  AccessFigure,
  CrayonNote,
  DeployList,
  HandoffList,
  PluginList,
  RoutineFlow,
} from "./art/Figures";
import { MachineDiagram } from "./art/MachineDiagram";
import { PolveraHost } from "./art/PolveraHost";
import { PolveraMark } from "./art/PolveraMark";
import {
  AGENTS,
  APP_URL,
  CHAT,
  DELEGATION,
  FAQ_ITEMS,
  FOOTER,
  HERO,
  LIMITS,
  MACHINE,
  NAV_LINKS,
  OPEN_APP,
  PAGES,
  PLUGINS,
  QUESTIONS,
  ROUTINES,
  STATUS,
  TEAM,
  YOURS,
} from "./content";
import { ThemeToggle, useThemeMode } from "./theme";

/**
 * The polvo landing page. It follows the shape of a polvera lesson: the metaphor (a teammate
 * chat), the exact diagram, what the pieces are, where the metaphor breaks, and the judgment
 * that stays with you. All copy lives in `content.ts`.
 */
export function App() {
  const { mode, setMode, resolved } = useThemeMode();
  return (
    <ThemeProvider mode={mode}>
      <Site id="top">
        <SiteNav
          name="polvo"
          mark={<PolveraMark />}
          homeHref="#top"
          links={NAV_LINKS}
          extra={<ThemeToggle mode={mode} onChange={setMode} />}
        />
        <main id="main">
          <Hero
            eyebrow={HERO.eyebrow}
            heading={HERO.heading}
            subheading={HERO.subheading}
            actions={[
              { label: OPEN_APP.label, href: APP_URL },
              { label: "See how it works", href: "#machine", variant: "secondary" },
            ]}
            media={<PolveraHost theme={resolved} caption={HERO.hostCaption} />}
          />

          <Section id="chat" eyebrow={CHAT.eyebrow} heading={CHAT.heading} intro={CHAT.intro}>
            <div className="www-chat-layout">
              <ChatMock />
              <CardGrid columns={1} items={CHAT.points} />
            </div>
          </Section>

          <Section
            id="machine"
            eyebrow={MACHINE.eyebrow}
            heading={MACHINE.heading}
            intro={MACHINE.intro}
          >
            <div className="www-machine">
              <figure className="www-figure www-machine__fig">
                <MachineDiagram />
                <figcaption className="www-caption polvo-site-label">{MACHINE.caption}</figcaption>
              </figure>
              <ol className="www-steps">
                {MACHINE.steps.map((step, i) => (
                  <li key={step}>
                    <span className="www-steps__n polvo-site-label" aria-hidden="true">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <p>{step}</p>
                  </li>
                ))}
              </ol>
              <div className="www-machine__owns">
                <h3 className="www-h3">{MACHINE.ownsTitle}</h3>
                <ul className="www-owns">
                  {MACHINE.owns.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
                <CrayonNote />
              </div>
            </div>
          </Section>

          <Section id="team" eyebrow={TEAM.eyebrow} heading={TEAM.heading} intro={TEAM.intro}>
            <figure className="www-figure">
              <Grid as="ul" columns={3}>
                {AGENTS.map((agent) => (
                  <li key={agent.seed} className="www-agent">
                    <AgentAvatar seed={agent.seed} size="xl" />
                    <div className="www-agent__body">
                      <h3 className="www-h3">{agent.name}</h3>
                      <p className="www-agent__job polvo-site-label">{agent.job}</p>
                      <p>{agent.text}</p>
                      <ul className="www-agent__skills" aria-label={`${agent.name}: skills`}>
                        {agent.skills.map((skill) => (
                          <li key={skill}>
                            <Badge>{skill}</Badge>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </li>
                ))}
              </Grid>
              <figcaption className="www-caption polvo-site-label">{TEAM.caption}</figcaption>
            </figure>
          </Section>

          <Section
            id="delegation"
            layout="spread"
            eyebrow={DELEGATION.eyebrow}
            heading={DELEGATION.heading}
            intro={DELEGATION.intro}
          >
            <div className="www-stack">
              <HandoffList />
              <p className="www-reading">{DELEGATION.crossHarness}</p>
              <AccessFigure />
            </div>
          </Section>

          <Section
            id="routines"
            layout="spread"
            eyebrow={ROUTINES.eyebrow}
            heading={ROUTINES.heading}
            intro={ROUTINES.intro}
          >
            <RoutineFlow />
          </Section>

          <Section
            id="pages"
            layout="spread"
            eyebrow={PAGES.eyebrow}
            heading={PAGES.heading}
            intro={PAGES.intro}
          >
            <div className="www-stack">
              <DeployList />
              <CardGrid columns={2} items={PAGES.points} />
            </div>
          </Section>

          <Section
            id="plugins"
            layout="spread"
            eyebrow={PLUGINS.eyebrow}
            heading={PLUGINS.heading}
            intro={PLUGINS.intro}
          >
            <PluginList />
          </Section>

          <Section id="yours" eyebrow={YOURS.eyebrow} heading={YOURS.heading} intro={YOURS.intro}>
            <CardGrid columns={4} items={YOURS.points} />
          </Section>

          <Section
            id="limits"
            tone="alt"
            eyebrow={LIMITS.eyebrow}
            heading={LIMITS.heading}
            intro={LIMITS.intro}
          >
            <CardGrid columns={3} items={LIMITS.items} />
            <div className="www-open">
              <h3 className="www-h3">{LIMITS.openTitle}</h3>
              <ul className="www-open__list">
                {LIMITS.open.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
          </Section>

          <Section
            id="questions"
            layout="spread"
            eyebrow={QUESTIONS.eyebrow}
            heading={QUESTIONS.heading}
          >
            <FAQ items={FAQ_ITEMS} />
          </Section>

          <CTA
            id="status"
            heading={STATUS.heading}
            text={STATUS.text}
            actions={[
              { label: OPEN_APP.label, href: APP_URL },
              { label: "Where it breaks", href: "#limits", variant: "secondary" },
            ]}
          />
        </main>
        <Footer
          name={FOOTER.name}
          tagline={FOOTER.tagline}
          year={FOOTER.year}
          legal={FOOTER.legal}
        />
      </Site>
    </ThemeProvider>
  );
}
