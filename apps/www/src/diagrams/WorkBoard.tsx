import { AgentCharacter, Button, IconButton, useCharacterCues, usePolvoMotion } from "@polvo/ui";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";

import { CAST_SEEDS } from "../cast";
import { Character } from "../Character";
import { BOARD, CONNECTIONS, CONTROLS } from "../content";
import { Icon } from "../lib/icons";
import { useInView } from "../lib/hooks";

function Ticket({
  owner,
  title,
  id,
  status,
}: {
  owner: string;
  title: string;
  id: number;
  status: string;
}) {
  const agent = CONNECTIONS.agents.find((person) => person.name === owner);
  return (
    <>
      <span className="mono">ENG-{id}</span>
      <strong>{title}</strong>
      <span className="ticket-owner">
        {agent && <Character seed={agent.seed} size={30} label="" />}
        {owner}
        <span>{status}</span>
      </span>
    </>
  );
}

export function WorkBoard({ onToggleMotion }: { onToggleMotion: () => void }) {
  const [ref, visible] = useInView<HTMLDivElement>();
  const motion = usePolvoMotion();
  const [step, setStep] = useState(0);
  const { props, hop, emote } = useCharacterCues("idle");
  const moving = useRef<HTMLDivElement>(null);
  const previous = useRef<DOMRect | null>(null);
  const lane = Math.min(step, 3);
  function advance() {
    previous.current = moving.current?.getBoundingClientRect() ?? null;
    if (step === 3 && motion) emote("happy", 2);
    setStep((step + 1) % BOARD.updates.length);
  }
  const autoplay = useEffectEvent(advance);
  useEffect(() => {
    if (!visible || !motion || step >= 3) return;
    const timer = window.setTimeout(() => autoplay(), 3600);
    return () => window.clearTimeout(timer);
  }, [visible, motion, step]);
  useLayoutEffect(() => {
    const card = moving.current;
    const from = previous.current;
    previous.current = null;
    if (!motion || !card || !from || !step) return;
    const to = card.getBoundingClientRect();
    const animation = card.animate?.(
      [{ transform: `translate(${from.x - to.x}px,${from.y - to.y}px)` }, { transform: "none" }],
      { duration: 480, easing: "cubic-bezier(.2,.75,.25,1)" },
    );
    return () => animation?.cancel();
  }, [step, motion]);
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
          <p>{BOARD.updates[step]}</p>
        </div>
        <div className="dispatch-tools">
          <IconButton
            size="sm"
            aria-label={motion ? CONTROLS.pause : CONTROLS.play}
            icon={<Icon name={motion ? "pause" : "play"} size={15} weight="fill" />}
            onClick={onToggleMotion}
          />
          <Button size="sm" variant={step === 3 ? "primary" : "secondary"} onClick={advance}>
            {BOARD.action[step]}
          </Button>
        </div>
      </div>
      <div className="lanes">
        {BOARD.columns.map((name, i) => (
          <div key={name} className="lane" data-lane={i}>
            {name}
            <span>{BOARD.tasks.filter((t) => t.column === i).length + Number(i === lane)}</span>
          </div>
        ))}
        <div
          className="ticket focus-ticket"
          ref={moving}
          data-ticket="128"
          data-lane={lane}
          data-step={step}
        >
          <Ticket
            id={128}
            title={BOARD.issue}
            owner={BOARD.owners[step]!}
            status={BOARD.status[step]!}
          />
        </div>
        {BOARD.tasks.map((task) => (
          <div
            key={task.id}
            className="ticket"
            data-lane={task.column}
            data-offset={lane === task.column || undefined}
          >
            <Ticket {...task} />
          </div>
        ))}
      </div>
    </div>
  );
}
