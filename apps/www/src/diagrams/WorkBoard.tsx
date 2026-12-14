import { AgentCharacter, Button, IconButton, useCharacterCues, usePolvoMotion } from "@polvo/ui";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import { BOARD, CONNECTIONS, CONTROLS } from "../content";
import { Icon } from "../lib/icons";
import { useInView } from "../lib/hooks";

const FIRST = 122;
const INTERVAL = 3000;
const ROWS = 5;

function builder(id: number) {
  return BOARD.owners.builders[id % BOARD.owners.builders.length]!;
}

function ticket(id: number, lane: number, row: number, approved = false) {
  const [title, tests] = BOARD.tasks[(id - FIRST) % BOARD.tasks.length]!;
  const owner = [BOARD.unassigned, builder(id), BOARD.owners.reviewer, BOARD.you][lane]!;
  const status = approved ? BOARD.approved : (BOARD.status[lane] ?? BOARD.passed(tests));
  return { id, title, lane, row, owner, status, approved };
}

// Five handoffs drain the backlog. The sixth beat adds the next batch, while
// the approval queue belongs to the visitor and survives every refill.
function snapshot(step: number, approved: number) {
  const beat = step % (ROWS + 1);
  const completed = step - Math.floor(step / (ROWS + 1));
  const pending = completed - approved;
  const next = FIRST + approved;
  const review = FIRST + completed;
  const reviewing = step && (beat === ROWS || beat === 0) ? 2 : 1;
  const counts = [ROWS - beat, 3 - reviewing, reviewing, pending];
  const cards = [review + 3, review + reviewing, review].flatMap((first, lane) =>
    Array.from({ length: counts[lane]! }, (_, row) => ticket(first + row, lane, row)),
  );

  // Pin the queue head, show new arrivals and keep the last approval at the bottom.
  // Requests outside the visible rows are still reviewed in order.
  const capacity = approved ? ROWS - 1 : ROWS;
  for (let row = 0; row < Math.min(pending, capacity); row++) {
    cards.push(ticket(row === capacity - 1 ? review - 1 : next + row, 3, row));
  }
  if (approved) cards.push(ticket(next - 1, 3, ROWS - 1, true));

  const assigned = review + 2;
  const update = [
    step ? BOARD.refill : BOARD.opening,
    BOARD.assigned(assigned, builder(assigned)),
    BOARD.reviewing(review),
    BOARD.ready(review - 1),
    BOARD.assigned(assigned, builder(assigned)),
    BOARD.drained,
  ][beat];
  return { cards, next, pending, counts, update };
}

export function WorkBoard({ onToggleMotion }: { onToggleMotion: () => void }) {
  const [ref, visible] = useInView<HTMLDivElement>();
  const motion = usePolvoMotion();
  const [step, setStep] = useState(0);
  const [approved, setApproved] = useState(0);
  const { props, hop, emote } = useCharacterCues("idle");
  const { cards, next, pending, counts, update } = snapshot(step, approved);
  const previous = useRef(new Map<string, { x: number; y: number }>());
  const lastWidth = useRef(0);

  function advance() {
    setStep((value) => value + 1);
  }

  useEffect(() => {
    if (!visible || !motion) return;
    const timer = window.setTimeout(advance, INTERVAL);
    return () => window.clearTimeout(timer);
  }, [visible, motion, step]);

  // Measure relative to the board so scrolling never offsets a moving ticket.
  useLayoutEffect(() => {
    const board = ref.current;
    if (!board || !motion || !visible) {
      previous.current.clear();
      return;
    }
    if (board.offsetWidth !== lastWidth.current) previous.current.clear();
    lastWidth.current = board.offsetWidth;
    const positions = new Map<string, { x: number; y: number }>();
    const animations: Animation[] = [];
    for (const card of board.querySelectorAll<HTMLElement>("[data-ticket]")) {
      const id = card.dataset.ticket!;
      const rect = { x: card.offsetLeft, y: card.offsetTop };
      positions.set(id, rect);
      const from = previous.current.get(id);
      if (!previous.current.size || !card.animate) continue;
      const x = from ? from.x - rect.x : 0;
      const y = from ? from.y - rect.y : 0;
      if (from && !x && !y) continue;
      const start = from
        ? { transform: `translate(${x}px,${y}px)` }
        : { opacity: 0, transform: "translateY(8px)" };
      animations.push(
        card.animate([start, { opacity: 1, transform: "none" }], {
          duration: x ? 600 : 420,
          easing: "cubic-bezier(.2,.75,.25,1)",
        }),
      );
    }
    previous.current = positions;
    return () => animations.forEach((animation) => animation.cancel());
  }, [ref, step, approved, motion, visible]);

  return (
    <div ref={ref} className="board" id="board" role="region" aria-label={BOARD.heading}>
      <div className="dispatch">
        <AgentCharacter
          {...props}
          alive
          seed={CAST_SEEDS.polvo}
          size={88}
          name="Polvo"
          onClick={motion ? hop : undefined}
          className="supervisor"
        />
        <div className="dispatch-copy">
          <span className="eyebrow">
            {BOARD.heading} · {BOARD.demo}
          </span>
          <p>{update}</p>
        </div>
        <div className="dispatch-tools">
          <IconButton
            size="sm"
            aria-label={motion ? CONTROLS.pause : CONTROLS.play}
            icon={<Icon name={motion ? "pause" : "play"} size={15} weight="fill" />}
            onClick={onToggleMotion}
          />
          <IconButton
            size="sm"
            aria-label={BOARD.next}
            icon={<Icon name="arrow" />}
            onClick={advance}
          />
          <Button
            size="sm"
            variant="primary"
            disabled={!pending}
            onClick={() => {
              setApproved(approved + 1);
              if (motion) emote("happy", 2);
            }}
          >
            {pending ? `${BOARD.approve} ENG-${next}` : BOARD.empty}
          </Button>
        </div>
      </div>
      <div className="lanes">
        {BOARD.columns.map((name, i) => (
          <div key={name} className="lane" data-lane={i}>
            {name}
            <span>{counts[i]}</span>
          </div>
        ))}
        {cards.map(({ id, title, lane, owner, status, row, approved: done }) => {
          const agent = CONNECTIONS.agents.find((person) => person.name === owner);
          return (
            <div
              key={id}
              className="ticket"
              data-ticket={id}
              data-lane={lane}
              style={{ "--row": row } as CSSProperties}
              data-current={(lane === 3 && !done && row === 0) || undefined}
              data-approved={done || undefined}
            >
              <span className="mono">ENG-{id}</span>
              <strong>{title}</strong>
              <span key={owner} className="ticket-owner">
                <span className="ticket-assignee">
                  {agent ? (
                    <Character seed={agent.seed} size={24} label="" />
                  ) : (
                    <span className={lane === 0 ? "unassigned-dot" : "you-dot"}>
                      <Icon name="you" weight="regular" size={14} />
                    </span>
                  )}
                  {owner}
                </span>
                {status && <span className="ticket-status">{status}</span>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
