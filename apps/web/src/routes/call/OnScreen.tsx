import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import {
  Button,
  Card,
  Icon,
  IconButton,
  Markdown,
  ScrollArea,
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from "@polvo/ui";

import type { CallCard, Deck } from "./state";

const KIND: Record<CallCard["kind"], string> = { page: "Page", sources: "Sources" };

const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

function CardBody({ card }: { card: CallCard }) {
  if (card.kind === "page") return <Markdown topHeading={2}>{card.markdown}</Markdown>;
  return (
    <ul className="call-sources" role="list">
      {card.sources.map((s, i) => (
        // The model may list one URL twice: the position keeps the keys apart.
        <li key={`${i}:${s.url}`} className="call-source">
          <span className="call-source__host polvo-label">{hostOf(s.url)}</span>
          <a
            className="polvo-link call-source__title"
            href={s.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            {s.title}
          </a>
          {s.note ? <span className="call-source__note">{s.note}</span> : null}
        </li>
      ))}
    </ul>
  );
}

function OneCard({ card, onClose }: { card: CallCard; onClose: (id: string) => void }) {
  return (
    <Card
      className="call-card"
      aria-label={`${KIND[card.kind]}: ${card.title}`}
      data-testid="call-card"
    >
      <header className="call-card__head">
        <span className="polvo-label">{KIND[card.kind]}</span>
        <h2 className="call-card__title">{card.title}</h2>
        <IconButton
          size="sm"
          icon={<Icon icon={XIcon} />}
          aria-label={`Close ${card.title}`}
          onClick={() => onClose(card.id)}
        />
      </header>
      <ScrollArea className="call-card__body">
        <CardBody card={card} />
      </ScrollArea>
    </Card>
  );
}

/**
 * What the agent put on screen with its tools: one card in front, the others a tab away. Each
 * closes on its own; "Close all" clears the screen. Nothing is shown when nothing is on screen.
 */
export function OnScreen({
  deck,
  onFront,
  onClose,
  onCloseAll,
}: {
  deck: Deck;
  onFront: (id: string) => void;
  onClose: (id: string) => void;
  onCloseAll: () => void;
}) {
  if (!deck.cards.length) return null;
  const front = deck.front ?? deck.cards[deck.cards.length - 1]!.id;
  if (deck.cards.length === 1)
    return (
      <section className="call-screen__deck" aria-label="On screen">
        <OneCard card={deck.cards[0]!} onClose={onClose} />
      </section>
    );
  return (
    <section className="call-screen__deck" aria-label="On screen">
      <Tabs className="call-deck__tabs" value={front} onValueChange={onFront}>
        <div className="call-deck__bar">
          <TabList aria-label="On screen">
            {deck.cards.map((c) => (
              <Tab key={c.id} value={c.id}>
                {c.title}
              </Tab>
            ))}
          </TabList>
          <Button size="sm" variant="ghost" onClick={onCloseAll}>
            Close all
          </Button>
        </div>
        {deck.cards.map((c) => (
          <TabPanel key={c.id} value={c.id} className="call-deck__panel">
            <OneCard card={c} onClose={onClose} />
          </TabPanel>
        ))}
      </Tabs>
    </section>
  );
}
