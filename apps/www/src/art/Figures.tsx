import { AgentAvatar, Badge } from "@polvo/ui";

import { AGENTS, DELEGATION, MACHINE, PAGES, PLUGINS, ROUTINES } from "../content";
import { ApprovalMark } from "./ChatMock";

/** A short cobalt arrow, drawn in `currentColor`. Decorative: the words around it carry the meaning. */
function Arrow() {
  return (
    <svg
      className="www-arrow"
      viewBox="0 0 64 12"
      // a narrower box crops the tail and keeps the head full size
      preserveAspectRatio="xMaxYMid slice"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M0 6H56" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M54 1 63 6 54 11z" fill="currentColor" />
    </svg>
  );
}

function agentName(seed: string): string {
  return AGENTS.find((agent) => agent.seed === seed)?.name ?? seed;
}

/** fig. 4: who may hand work to whom, as the lines somebody drew. */
export function HandoffList() {
  return (
    <figure className="www-figure">
      <ul className="www-handoffs">
        {DELEGATION.handoffs.map(({ from, to }) => (
          <li key={`${from}-${to}`} className="www-handoff">
            <span className="www-handoff__who">
              <AgentAvatar seed={from} size="lg" />
              {agentName(from)}
            </span>
            <span className="www-handoff__link">
              <span className="polvo-site-sr-only">may hand work to</span>
              <Arrow />
            </span>
            <span className="www-handoff__who">
              <AgentAvatar seed={to} size="lg" />
              {agentName(to)}
            </span>
          </li>
        ))}
      </ul>
      <figcaption className="www-caption polvo-site-label">{DELEGATION.caption}</figcaption>
    </figure>
  );
}

/** fig. 5: the child's access drawn inside the parent's. */
export function AccessFigure() {
  return (
    <figure className="www-figure">
      <div className="www-access">
        <p className="polvo-site-label">{DELEGATION.accessOuter}</p>
        <div className="www-access__inner">
          <p className="polvo-site-label">{DELEGATION.accessInner}</p>
        </div>
      </div>
      <figcaption className="www-caption polvo-site-label">{DELEGATION.accessCaption}</figcaption>
    </figure>
  );
}

/** fig. 6: one routine, top to bottom. The approval step carries the same A as fig. 2. */
export function RoutineFlow() {
  return (
    <figure className="www-figure">
      <ol className="www-flow">
        {ROUTINES.flow.map((step, i) => (
          <li key={step.text} className="www-flow__step">
            {step.kind === "approval" ? (
              <ApprovalMark />
            ) : (
              <span className="www-flow__mark polvo-site-label" data-kind={step.kind}>
                {i + 1}
              </span>
            )}
            <div>
              <p className="www-flow__kind polvo-site-label">{step.kind}</p>
              <p className="www-flow__text">{step.text}</p>
            </div>
          </li>
        ))}
      </ol>
      <figcaption className="www-caption polvo-site-label">{ROUTINES.caption}</figcaption>
    </figure>
  );
}

/** fig. 7: three deploys and the one pointer that says which is live. */
export function DeployList() {
  return (
    <figure className="www-figure">
      <ul className="www-deploys">
        {PAGES.deploys.map((deploy) => {
          const live = deploy.state === "live";
          return (
            <li key={deploy.id} className="www-deploy" data-live={live ? "true" : undefined}>
              <span className="www-deploy__pointer">
                {live ? (
                  <>
                    <span className="www-deploy__live">live</span>
                    <Arrow />
                  </>
                ) : null}
              </span>
              <span className="www-deploy__id polvo-site-label">{deploy.id}</span>
              <span className="www-deploy__state polvo-site-label">
                {live ? "serving" : deploy.state}
              </span>
            </li>
          );
        })}
      </ul>
      <figcaption className="www-caption polvo-site-label">{PAGES.caption}</figcaption>
    </figure>
  );
}

/** fig. 8: the v1 plugin list. Labels, not switches: there is nothing to turn on yet. */
export function PluginList() {
  return (
    <figure className="www-figure">
      <ul className="www-plugins">
        {PLUGINS.items.map((plugin) => (
          <li key={plugin.name} className="www-plugin">
            <h3 className="www-plugin__name">{plugin.name}</h3>
            <Badge variant="accent">{plugin.kind}</Badge>
            <p className="www-plugin__text">{plugin.text}</p>
          </li>
        ))}
      </ul>
      <figcaption className="www-caption polvo-site-label">{PLUGINS.caption}</figcaption>
    </figure>
  );
}

/**
 * The page's one crayon note: a previous owner's tl;dr in the margin, with a small drawing of
 * a loop inside a ring (the loop is the harness's; the ring is what the app runs).
 */
export function CrayonNote() {
  return (
    <div className="www-note">
      <svg className="www-note__drawing" viewBox="0 0 120 120" aria-hidden="true" focusable="false">
        <path d="M60 8C92 6 114 30 112 60 110 92 86 114 58 112 28 110 6 88 8 58 10 30 30 10 64 10" />
        <path d="M42 60A18 18 0 1 1 60 78" />
        <path d="M69 70 60 78 70 86" />
      </svg>
      <p className="polvo-site-note">{MACHINE.note}</p>
    </div>
  );
}
