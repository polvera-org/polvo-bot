import { AgentAvatar, Banner, Button } from "@polvo/ui";
import { Check, Copy, ExternalLink, MessageSquareText, Upload } from "lucide-react";
import { useEffect, useState } from "react";

import type { Agent, Page } from "../../api";
import { agentSeed } from "../../lib/agents";
import { relativeDay } from "../../lib/dates";
import { shortAddress, stateOf, whenWords } from "./lib";

export interface StatusProps {
  page: Page;
  /** The agent that made the newest version, when we know who. */
  maker: Agent | null;
  /** The version the main button offers, or null when there is nothing to publish. */
  offer: number | null;
  /** A publish waiting for the owner's OK: the version and what to do with it. */
  waiting: { version: number; onReview: () => void; onDecline: () => void; declining: boolean } | null;
  /** The owner said no to this version recently. */
  declined: { version: number; when: string } | null;
  /** The page went live a moment ago, in this visit. */
  fresh: boolean;
  busy: boolean;
  onPublish: () => void;
  onTakeDown: () => void;
  onAskChanges: (() => void) | null;
  onCopy: (url: string) => void;
}

/**
 * Is it live, and where? The first thing on the page, in words. The one button that fits the
 * state sits right under it; everything else is quieter.
 */
export function Status(p: StatusProps) {
  const { page, maker, offer } = p;
  const state = stateOf(page);
  const live = state === "live" || state === "live-newer";
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  return (
    <section
      className={`pg-status${live ? " pg-status--live" : ""}`}
      aria-labelledby="pg-status-title"
      data-state={state}
    >
      <div className="pg-status__top">
        <span
          className={`pg-dot${live ? "" : " pg-dot--off"}${p.fresh ? " pg-dot--fresh" : ""}`}
          aria-hidden="true"
        />
        <h2 id="pg-status-title" className="pg-status__title">
          {live ? "Live at" : state === "offline" ? "Taken down" : "Not published yet"}
        </h2>
        {maker ? (
          <span className="pg-status__who">
            <AgentAvatar
              seed={agentSeed(maker)}
              name={`Made by ${maker.name}`}
              size="md"
              {...(p.fresh ? { mood: "happy" as const } : {})}
            />
          </span>
        ) : null}
      </div>

      {live && page.liveUrl ? (
        <div className="pg-address">
          <p className="pg-address__url" data-testid="live-address">
            {shortAddress(page.liveUrl)}
          </p>
          <div className="pg-address__buttons">
            <Button
              leadingIcon={copied ? <Check /> : <Copy />}
              onClick={() => {
                p.onCopy(page.liveUrl ?? "");
                setCopied(true);
              }}
            >
              {copied ? "Copied" : "Copy address"}
            </Button>
            <Button
              leadingIcon={<ExternalLink />}
              onClick={() => window.open(page.liveUrl ?? "", "_blank", "noopener,noreferrer")}
            >
              Open
            </Button>
          </div>
        </div>
      ) : null}

      <p className="pg-status__sub">
        {state === "live" || state === "live-newer"
          ? `Version ${page.liveVersion} is live` +
            (page.publishedAt ? `, published ${whenWords(page.publishedAt)}.` : ".") +
            (state === "live-newer"
              ? ` Version ${page.latestVersion} is newer, and only you can see it.`
              : "")
          : state === "offline"
            ? "The old address doesn't work any more. Nothing was deleted: every version is still here, and you can publish again."
            : "Only you can see this page. Publish a version to put it at an address."}
      </p>

      {p.waiting ? (
        <Banner
          tone="warning"
          title={`Waiting for your OK to publish version ${p.waiting.version}`}
          action={
            <span className="pg-banner-actions">
              <Button size="sm" variant="primary" onClick={p.waiting.onReview}>
                Review
              </Button>
              <Button size="sm" loading={p.waiting.declining} onClick={p.waiting.onDecline}>
                Decline
              </Button>
            </span>
          }
        >
          Nothing changes until you say yes.
        </Banner>
      ) : p.declined ? (
        <Banner tone="info" title={`You said no to version ${p.declined.version}`}>
          {relativeDay(p.declined.when)}. It was not published. You can still publish it, or ask for
          changes first.
        </Banner>
      ) : null}

      <div className="pg-actions">
        {offer !== null && !p.waiting ? (
          <Button
            variant="primary"
            leadingIcon={<Upload />}
            loading={p.busy}
            onClick={p.onPublish}
          >
            Publish version {offer}
          </Button>
        ) : null}
        {p.onAskChanges ? (
          <Button leadingIcon={<MessageSquareText />} onClick={p.onAskChanges}>
            {maker ? `Ask ${maker.name} for changes` : "Ask for changes"}
          </Button>
        ) : null}
        {live ? (
          <Button variant="ghost" onClick={p.onTakeDown}>
            Take it down
          </Button>
        ) : null}
      </div>

      <p className="pg-status__where">
        Served from this machine, for people on your network who are signed in to polvo. Making a page public needs a domain,
        which comes later.
      </p>
    </section>
  );
}
