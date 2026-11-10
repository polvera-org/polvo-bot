import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { ChatTextIcon } from "@phosphor-icons/react/dist/csr/ChatText";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { UploadSimpleIcon } from "@phosphor-icons/react/dist/csr/UploadSimple";
import { AgentAvatar, Banner, Button, Card, Icon, StatusPill } from "@polvo/ui";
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
  waiting: {
    version: number;
    onReview: () => void;
    onDecline: () => void;
    declining: boolean;
  } | null;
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
 * Is it live, and where? The first thing on the page, in words, printed straight on it: the agent
 * that made the page stands beside the answer (done when it has just gone live, needing you when
 * a publish waits). The one button that fits the state sits under it; everything else is quieter.
 * The question itself is a consent card, and that card carries no character.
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
    <section className="pg-status" aria-labelledby="pg-status-title" data-state={state}>
      <div className="pg-status__top">
        {maker ? (
          <AgentAvatar
            className="pg-status__who"
            seed={agentSeed(maker)}
            name={`Made by ${maker.name}`}
            size={72}
            // While a publish waits, the consent card below says so: the face stays at rest
            // beside it, so no expression leans on the yes or the no.
            state={!p.waiting && p.fresh ? "done" : "idle"}
          />
        ) : null}
        <div className="pg-status__say">
          <div className="pg-status__line">
            <span
              className={`pg-dot${live ? "" : " pg-dot--off"}${p.fresh ? " pg-dot--fresh" : ""}`}
              aria-hidden="true"
            />
            <h2 id="pg-status-title" className="pg-status__title">
              {live ? "Live at" : state === "offline" ? "Taken down" : "Not published yet"}
            </h2>
          </div>
          {live && page.liveUrl ? (
            <div className="pg-address">
              <p className="pg-address__url" data-testid="live-address">
                {shortAddress(page.liveUrl)}
              </p>
              <div className="pg-address__buttons">
                <Button
                  size="sm"
                  leadingIcon={<Icon icon={copied ? CheckIcon : CopyIcon} />}
                  onClick={() => {
                    p.onCopy(page.liveUrl ?? "");
                    setCopied(true);
                  }}
                >
                  {copied ? "Copied" : "Copy address"}
                </Button>
                <Button
                  size="sm"
                  leadingIcon={<Icon icon={ArrowSquareOutIcon} />}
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
        </div>
      </div>

      {p.waiting ? (
        <Card variant="consent" className="pg-consent">
          <StatusPill tone="needs">Needs you</StatusPill>
          <h3 className="pg-consent__title">
            Waiting for your OK to publish version {p.waiting.version}
          </h3>
          <p className="pg-consent__text">Nothing changes until you say yes.</p>
          <div className="pg-consent__actions">
            <Button variant="primary" onClick={p.waiting.onReview}>
              Review
            </Button>
            <Button loading={p.waiting.declining} onClick={p.waiting.onDecline}>
              Not now
            </Button>
          </div>
        </Card>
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
            leadingIcon={<Icon icon={UploadSimpleIcon} />}
            loading={p.busy}
            onClick={p.onPublish}
          >
            Publish version {offer}
          </Button>
        ) : null}
        {p.onAskChanges ? (
          <Button leadingIcon={<Icon icon={ChatTextIcon} />} onClick={p.onAskChanges}>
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
        Served from this machine, for people on your network who are signed in to polvo. Making a
        page public needs a domain, which comes later.
      </p>
    </section>
  );
}
