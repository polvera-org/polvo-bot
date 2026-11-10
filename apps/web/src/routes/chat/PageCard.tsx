import { ArrowUpRightIcon } from "@phosphor-icons/react/dist/csr/ArrowUpRight";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { AgentAvatar, Button, Card, Icon, Sheet, StatusPill, useToast } from "@polvo/ui";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";

import { useAnswerPublish, usePage, usePublishPage, usePublishRequests } from "../../api";
import { shortAddress, WHO_CAN_OPEN } from "../pages/lib";
import { useChatEnv } from "./env";
import type { CardPart } from "./run";

/** After an OK given somewhere else, the server needs a moment to put the page up. */
const SETTLE_TRIES = 8;
const SETTLE_MS = 700;

/**
 * The agent built a page. The card says what is true of the page right now, read from the page
 * itself and never from what the agent wrote about it: a draft only the owner can see, a version
 * waiting for the owner's OK, or live at an address. Preview opens the page's own screen;
 * publishing asks first and says where it will be.
 */
export function PageCard({ card }: { card: Extract<CardPart["card"], { kind: "page" }> }) {
  const env = useChatEnv();
  const { toast } = useToast();
  const page = usePage(card.pageName);
  const { refetch } = page;
  const publish = usePublishPage();
  const answer = useAnswerPublish();
  const requests = usePublishRequests(!env.readOnly);
  const navigate = useNavigate();
  const [asking, setAsking] = useState(false);
  const [declining, setDeclining] = useState(false);

  const data = page.data;
  const title = data?.title ?? card.pageName;
  const gone = page.isError;
  const isLive = data?.status === "live";
  const live = isLive && data.liveVersion === card.version;
  const newerLive = isLive && (data.liveVersion ?? 0) > card.version;
  const address = isLive ? data.liveUrl : null;
  // The page's own screen holds the preview, its versions and its address.
  const to = `/pages/${encodeURIComponent(card.pageName)}`;

  // The agent asked to put this version live, and the owner has not answered yet.
  const now = new Date().toISOString();
  const request =
    live || gone || !data
      ? null
      : (requests.pending
          .filter(
            (r) =>
              r.pageName === card.pageName &&
              r.approval.expiresAt > now &&
              (r.version ?? data.latestVersion) === card.version,
          )
          .sort((a, b) => b.approval.requestedAt.localeCompare(a.approval.requestedAt))[0] ?? null);
  const requestId = request?.approval.id ?? null;

  // It went live while this card was on screen: say so, once, with a happy face.
  const [seenLive, setSeenLive] = useState<boolean | null>(null);
  const [fresh, setFresh] = useState(false);
  if (data && seenLive !== live) {
    setSeenLive(live);
    if (seenLive === false && live) setFresh(true);
  }

  // The question was answered somewhere else (the approval card, the Pages screen): look again
  // until the page says what came of it.
  const hadRequest = useRef(false);
  useEffect(() => {
    if (requestId !== null) {
      hadRequest.current = true;
      return;
    }
    if (!hadRequest.current || live || gone) return;
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      void refetch();
      if (tries >= SETTLE_TRIES) clearInterval(timer);
    }, SETTLE_MS);
    return () => clearInterval(timer);
  }, [requestId, live, gone, refetch]);

  const failed = () => toast({ title: "Couldn't publish. Nothing changed.", variant: "danger" });
  const decide = (decision: "approve" | "deny") => {
    if (!request) return;
    setDeclining(decision === "deny");
    answer.mutate(
      {
        name: card.pageName,
        approvalId: request.approval.id,
        decision,
        version: card.version,
      },
      {
        onError: () =>
          decision === "approve"
            ? failed()
            : toast({ title: "Couldn't send your answer. Try again.", variant: "danger" }),
      },
    );
  };

  const badge = live ? (
    <StatusPill tone="done">Live</StatusPill>
  ) : request ? (
    <StatusPill tone="needs">Waiting for your OK</StatusPill>
  ) : (
    <StatusPill tone="quiet">Draft {card.version}</StatusPill>
  );
  /** The agent's question is on the card: a consent surface, so the ink edge and no character. */
  const asks = request !== null && !env.readOnly;

  return (
    // A page is an object you can pick up, so it keeps its card: one box, the preview band flush
    // inside it. It becomes the consent card only while a publish waits for the owner.
    <Card
      {...(asks ? { variant: "consent" as const } : {})}
      className={`chat-card chat-card--page${fresh ? " chat-card--fresh" : ""}`}
      data-testid="page-card"
      data-state={gone ? "gone" : live ? "live" : request ? "waiting" : "draft"}
    >
      <Link className="page-thumb" to={to} tabIndex={-1} aria-hidden>
        {fresh && !asks ? (
          // It went live while you watched: the agent that made it, done.
          <AgentAvatar seed={env.agent.seed} size={44} state="done" />
        ) : (
          <Icon icon={GlobeIcon} size={28} weight="regular" />
        )}
        <span className="page-thumb__title">{title}</span>
      </Link>
      <div className="chat-card__head">
        <h3 className="chat-card__title">{title}</h3>
        {gone ? null : badge}
      </div>
      <div className="chat-card__body">
        {gone ? (
          <p className="chat-card__note">This page was removed since.</p>
        ) : live ? (
          <>
            <p role={fresh ? "status" : undefined}>
              {fresh ? "It's live. " : ""}
              {WHO_CAN_OPEN} can open it at:
            </p>
            {address ? <LiveLink url={address} /> : null}
          </>
        ) : request ? (
          <p className="chat-card__note">
            {env.agent.name} asked to put version {card.version} live. Nothing changes until you say
            yes.
          </p>
        ) : newerLive ? (
          <>
            <p className="chat-card__note">A newer version of this page is live.</p>
            {address ? <LiveLink url={address} /> : null}
          </>
        ) : (
          <p className="chat-card__note">Only you can see it until you publish it.</p>
        )}
      </div>
      {gone ? null : (
        <div className="chat-card__actions">
          {request && !env.readOnly ? (
            <>
              <Button
                variant="primary"
                loading={answer.isPending && !declining}
                disabled={answer.isPending}
                onClick={() => decide("approve")}
              >
                Publish
              </Button>
              <Button
                loading={answer.isPending && declining}
                disabled={answer.isPending}
                onClick={() => decide("deny")}
              >
                Not now
              </Button>
              <Button variant="ghost" onClick={() => void navigate(to)}>
                Open preview
              </Button>
            </>
          ) : (
            <>
              {/* Looking is not consent: sky for the draft's preview, plain once it is live. */}
              <Button variant={live ? "secondary" : "sky"} onClick={() => void navigate(to)}>
                {live ? "Open its screen" : "Open preview"}
              </Button>
              {!live && !env.readOnly ? (
                <Button onClick={() => setAsking(true)}>Publish…</Button>
              ) : null}
            </>
          )}
        </div>
      )}
      <Sheet
        open={asking}
        onClose={() => setAsking(false)}
        size="sm"
        title={`Publish "${title}"?`}
        description="Publishing needs your OK, because it changes what other people can open."
        footer={
          <>
            {/* The owner opened this one: closing it answers nothing, so it is not "Not now". */}
            <Button variant="ghost" onClick={() => setAsking(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={publish.isPending}
              onClick={() =>
                publish.mutate(
                  { name: card.pageName, version: card.version },
                  { onSuccess: () => setAsking(false), onError: failed },
                )
              }
            >
              Publish
            </Button>
          </>
        }
      >
        <dl className="chat-facts">
          <div>
            <dt>Page</dt>
            <dd>{title}</dd>
          </div>
          <div>
            <dt>Version</dt>
            <dd>{card.version}</dd>
          </div>
          <div>
            <dt>Who can open it</dt>
            <dd>{WHO_CAN_OPEN}</dd>
          </div>
        </dl>
        <p className="sheet-note">You get the address as soon as it is live.</p>
      </Sheet>
    </Card>
  );
}

/** The live address, exactly as the server gave it, as a link that opens the page. */
function LiveLink({ url }: { url: string }) {
  return (
    <a
      className="chat-link page-live"
      href={url}
      target="_blank"
      rel="noreferrer"
      data-testid="page-live-link"
    >
      <span className="page-live__address">{shortAddress(url)}</span>
      <Icon icon={ArrowUpRightIcon} size={14} />
      <span className="chat-sr"> (opens the page)</span>
    </a>
  );
}
