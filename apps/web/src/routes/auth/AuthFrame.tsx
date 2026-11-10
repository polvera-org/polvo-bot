import {
  POLVO_EXPRESSIONS,
  PolvoCharacter,
  PolvoIcon,
  PolvoWordmark,
  usePolvoMotion,
  type PolvoCharacterHandle,
  type PolvoExpression,
  type PolvoSpec,
} from "@polvo/ui";
import { forwardRef, Fragment, useEffect, useRef, useState, type ReactNode } from "react";

import { tabTitle as titleOf } from "../../lib/title";
import "./auth.css";

/**
 * The page around first run and sign-in: outside the app frame (no chat list, no dock), one
 * calm column on the paper. `top` sits on the bar beside the name (the progress, on first run).
 */
export function AuthFrame({
  tabTitle,
  top,
  children,
}: {
  tabTitle: string;
  top?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = titleOf(tabTitle);
  }, [tabTitle]);
  return (
    <main className="auth-frame polvo-scroll">
      <div className="auth-frame__column">
        <div className="auth-frame__bar">
          <span className="auth-frame__brand">
            <PolvoIcon size={28} bare label="" />
            <PolvoWordmark height={19} label="polvo" />
          </span>
          {top}
        </div>
        {children}
      </div>
    </main>
  );
}

/** One line of a question. */
export interface HostLine {
  text: string;
  /** Said more quietly: the line that isn't the question itself. */
  quiet?: boolean;
  /** One word of the line to underline in sky (the name, in the hello). */
  mark?: string;
}

/**
 * What the host does when a step opens. A new `key` plays it once, so typing on a step never
 * replays it.
 */
export interface HostCue {
  key: string;
  /** Words its mouth speaks, silently. */
  say?: string;
  /** Wave while speaking: the hello. */
  wave?: boolean;
  /** One small hop: something good happened. */
  hop?: boolean;
  /**
   * Light the question's words one by one as they are spoken, like the landing page's hero. Only
   * the cue the page opens on is spelled out, and only once.
   */
  spell?: boolean;
}

/** Who hosts: Polvo by default, or the main agent in the look the owner picked. */
export interface HostWho {
  name: string;
  /** What the engine draws. Leave out for Polvo itself. */
  spec?: Partial<PolvoSpec>;
  /** Changes when the look changes: the new look pops in. */
  look?: string;
}

const POLVO_HOST: HostWho = { name: "Polvo" };

/**
 * Polvo hosting a step: the living character (it follows the pointer, plays when left alone,
 * hops when tapped: the same life as the landing page's hero) and the step's question printed
 * big under it. `hero`: large, for the hello. `companion`: smaller, over a step's question. The
 * character stays mounted across steps (it only changes size); a new `wordsKey` makes the words
 * arrive afresh.
 *
 * `expression` is what it is doing (thinking while something saves, happy at the end) and is in
 * its accessible name, so the state is never only a drawing. The title is the screen's one `h1`;
 * it takes focus when a step without fields opens, so it is focusable from script only and never
 * shows a ring (it isn't a control).
 */
export const Host = forwardRef<
  HTMLHeadingElement,
  {
    title: HostLine[];
    /** One short line under the title. */
    lead?: ReactNode;
    size?: "hero" | "companion";
    cue?: HostCue | null;
    expression?: PolvoExpression;
    who?: HostWho;
    /** Accessible name of the character. Default "<name>, <state>". */
    label?: string;
    wordsKey?: string;
  }
>(function Host(
  {
    title,
    lead,
    size = "companion",
    cue = null,
    expression = "idle",
    who = POLVO_HOST,
    label,
    wordsKey,
  },
  ref,
) {
  const polvo = useRef<PolvoCharacterHandle>(null);
  const motion = usePolvoMotion();

  // The cue the page opened on may be spelled out. `spoken` counts its lit words; null = all.
  const [spellKey] = useState(() => (cue?.spell && motion ? cue.key : null));
  const [spoken, setSpoken] = useState<number | null>(spellKey === null ? null : 0);
  const spelled = useRef(false);

  const latest = useRef(cue);
  useEffect(() => {
    latest.current = cue;
  });
  const cueKey = cue?.key ?? null;
  useEffect(() => {
    const now = latest.current;
    if (!now || cueKey === null) return;
    const spell = now.key === spellKey && !spelled.current;
    const start = window.setTimeout(
      () => {
        const character = polvo.current;
        if (now.hop) character?.hop();
        if (spell) {
          spelled.current = true;
          character?.say(now.say ?? "", {
            ...(now.wave ? { wave: true } : {}),
            onWord: (i) => setSpoken(i + 1),
            onEnd: () => setSpoken(null),
          });
          return;
        }
        setSpoken(null);
        if (now.say) character?.say(now.say, now.wave ? { wave: true } : {});
      },
      spell ? 500 : 150,
    );
    return () => window.clearTimeout(start);
  }, [cueKey, spellKey]);
  // Whatever happens to the animation, the question ends up readable.
  useEffect(() => {
    const settle = window.setTimeout(() => setSpoken(null), 4000);
    return () => window.clearTimeout(settle);
  }, []);

  const spelling = spellKey !== null && cueKey === spellKey;
  const lit = spelling && spoken !== null ? spoken : Infinity;
  const said = title.map((line) => line.text).join(" ");
  const state = (POLVO_EXPRESSIONS[expression] ?? POLVO_EXPRESSIONS.idle).label.toLowerCase();

  // Where each line's first word sits in the whole sentence, for lighting words in order.
  const firstWord = title.map((_, i) =>
    title.slice(0, i).reduce((n, line) => n + line.text.split(" ").length, 0),
  );

  return (
    <header className="auth-host" data-size={size}>
      <PolvoCharacter
        key={who.look ?? "polvo"}
        ref={polvo}
        className="auth-host__polvo"
        size={168}
        alive
        {...(who.spec ? { spec: who.spec } : {})}
        expression={expression}
        label={label ?? `${who.name}, ${state}`}
      />
      <div key={wordsKey} className="auth-host__words">
        <h1
          ref={ref}
          tabIndex={-1}
          className="auth-title"
          {...(spelling ? { "aria-label": said } : {})}
        >
          {title.map((line, i) => (
            <span
              key={i}
              className="auth-title__line"
              data-quiet={line.quiet || undefined}
              aria-hidden={spelling || undefined}
            >
              {i > 0 ? " " : null}
              {spelling
                ? line.text.split(" ").map((w, j) => (
                    <Fragment key={j}>
                      <span
                        className="auth-word"
                        data-off={(firstWord[i] ?? 0) + j >= lit || undefined}
                        data-mark={w === line.mark || undefined}
                      >
                        {w}
                      </span>{" "}
                    </Fragment>
                  ))
                : marked(line)}
            </span>
          ))}
        </h1>
        {lead ? <div className="auth-lead">{lead}</div> : null}
      </div>
    </header>
  );
});

/** A line as plain text, with its marked word underlined. */
function marked(line: HostLine): ReactNode {
  if (!line.mark || !line.text.includes(line.mark)) return line.text;
  const at = line.text.indexOf(line.mark);
  return (
    <>
      {line.text.slice(0, at)}
      <span className="auth-word" data-mark>
        {line.mark}
      </span>
      {line.text.slice(at + line.mark.length)}
    </>
  );
}
