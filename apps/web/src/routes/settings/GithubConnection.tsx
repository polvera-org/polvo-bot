import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { GithubLogoIcon } from "@phosphor-icons/react/dist/csr/GithubLogo";
import {
  Avatar,
  Button,
  ConfirmDialog,
  Icon,
  Input,
  RowGroup,
  StatusPill,
  useToast,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";

import { errorMessage, pluginIssues } from "../../api";
import {
  useCheckGithubConnection,
  useConnectGithub,
  useDisconnectGithub,
  type GithubConnection,
} from "../../api/github";
import { Disclosure } from "../../components/Disclosure";
import { Section } from "../../components/Section";
import { safeHref } from "../../lib/links";
import { loopWaits, needsNewToken, tokenState } from "./githubWords";

/**
 * What to tick on GitHub's token page, and why: repository permissions, and one organization
 * permission for a project board. The same token serves reviews and the agent's computer.
 */
export const TOKEN_PERMISSIONS = [
  { name: "Metadata", access: "Read-only", why: "GitHub ticks this one for you." },
  {
    name: "Contents",
    access: "Read and write",
    why: "To clone, fetch and push branches. Read-only is enough for reviews.",
  },
  {
    name: "Pull requests",
    access: "Read and write",
    why: "To open, comment on, review and edit pull requests.",
  },
  { name: "Issues", access: "Read and write", why: "For issues, labels and comments." },
  { name: "Commit statuses", access: "Read-only", why: "To show whether checks pass." },
  {
    name: "Actions",
    access: "Read and write",
    why: "The review loop needs to read whether CI ran. Write lets it re-run a failed CI job once.",
  },
  {
    name: "Projects (Organization permissions)",
    access: "Read and write",
    why: "Optional. Lets agents on their computer read and move items on the organization's project board.",
  },
] as const;

/** What the token must never have, said once under the list. */
export const TOKEN_NEVER = "Give it no account permissions, and never Workflows or Administration.";

/** Polvo does not guard the default branch; the owner does, on GitHub (design 4.5). */
export const BRANCH_PROTECTION =
  "polvo does not protect your default branch. If you want that, turn on branch protection on GitHub (private repositories need a paid plan).";

/**
 * The connection: the setup guide and the paste field before a token, then the bot account, the
 * token's state with how to fix it, Check again and Disconnect. A consent surface: words, fields
 * and buttons only, no mascot (docs/coding-standards.md, frontend rule 6).
 */
export function GithubConnectionSection({ connection }: { connection: GithubConnection }) {
  if (connection.status === "missing") return <SetupGuide connection={connection} />;
  return <Connected connection={connection} />;
}

function SetupGuide({ connection }: { connection: GithubConnection }) {
  const tokenPage = safeHref(connection.tokenPageUrl);
  return (
    <Section
      id="gh-connect"
      title="Connect a bot account"
      description="polvo works on GitHub as a separate bot account, so you can always tell its comments from yours. It takes about five minutes."
    >
      <ol className="gh-steps">
        <li className="gh-step">
          <span className="gh-step__title">Create a bot account</span>
          <span className="gh-step__body">
            Sign up for a second GitHub account for polvo, for example polvo-bot. It needs an email
            address of its own.
          </span>
        </li>
        <li className="gh-step">
          <span className="gh-step__title">Add it to your repositories</span>
          <span className="gh-step__body">
            As yourself, open each repository, then Settings, Collaborators, and add the bot. Give
            it Write access if you want fixes, Read for reviews only. Then accept the invitation as
            the bot.
          </span>
        </li>
        <li className="gh-step">
          <span className="gh-step__title">Make a token for the bot</span>
          <span className="gh-step__body">
            Signed in as the bot, open GitHub&apos;s token page and make a fine-grained token. For
            Repository access, choose Only select repositories, and pick only ones you would accept
            leaking. Set an expiry, for example 90 days. Then set these permissions:
          </span>
          <ul className="gh-perms" aria-label="Permissions to set">
            {TOKEN_PERMISSIONS.map((p) => (
              <li key={p.name}>
                <strong>{p.name}</strong>: {p.access}. <span className="gh-muted">{p.why}</span>
              </li>
            ))}
          </ul>
          <span className="gh-step__body">{TOKEN_NEVER}</span>
          {tokenPage ? (
            <a className="polvo-link gh-out" href={tokenPage} target="_blank" rel="noreferrer">
              Open GitHub&apos;s token page
              <Icon icon={ArrowSquareOutIcon} size={14} label="(opens GitHub)" />
            </a>
          ) : null}
        </li>
        <li className="gh-step">
          <span className="gh-step__title">Paste it here</span>
          <TokenForm label="Connect" />
        </li>
      </ol>
      <p className="set-lede">
        The token is stored encrypted and is never shown again. polvo only comments and opens its
        own small pull requests: it never approves, merges or pushes to yours.
      </p>
      <p className="set-lede">{BRANCH_PROTECTION}</p>
    </Section>
  );
}

/** The paste field. Checked against GitHub before it is saved; a refusal lands on the field. */
export function TokenForm({ label }: { label: string }) {
  const connect = useConnectGithub();
  const { toast } = useToast();
  const [token, setToken] = useState("");
  const [tried, setTried] = useState(false);
  const serverError = pluginIssues(connect.error).token;
  const empty = token.trim() === "";

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    setTried(true);
    if (empty) return;
    connect.mutate(
      { token: token.trim() },
      {
        onSuccess: (c) => {
          setToken("");
          setTried(false);
          toast({
            title: c.login ? `Connected as ${c.login}` : "Connected",
            description: "The token is saved. It won't be shown again.",
            variant: "success",
          });
        },
        onError: (err) => {
          if (!pluginIssues(err).token)
            toast({ title: errorMessage(err, "Couldn't connect. Try again."), variant: "danger" });
        },
      },
    );
  };

  return (
    <form className="gh-token" onSubmit={submit} noValidate>
      <Input
        type="password"
        autoComplete="off"
        spellCheck={false}
        label="Bot account token"
        hint="It starts with github_pat_. polvo checks it with GitHub before saving it."
        placeholder="github_pat_…"
        value={token}
        error={tried && empty ? "Paste the token first." : serverError}
        onChange={(e) => setToken(e.target.value)}
      />
      <div className="set-actions">
        <Button type="submit" variant="primary" loading={connect.isPending}>
          {label}
        </Button>
      </div>
    </form>
  );
}

function Connected({ connection: c }: { connection: GithubConnection }) {
  const check = useCheckGithubConnection();
  const disconnect = useDisconnectGithub();
  const { toast } = useToast();
  const [leaving, setLeaving] = useState(false);
  const state = tokenState(c);
  const broken = needsNewToken(c);
  const waits = loopWaits(c);
  const name = c.login ?? "The bot account";

  return (
    <RowGroup title="Connection">
      <div className="set-row gh-conn">
        <span className="set-row__lead">
          {c.avatarUrl && c.login ? (
            <Avatar src={c.avatarUrl} name={c.login} size="md" />
          ) : (
            <span className="set-tile">
              <Icon icon={GithubLogoIcon} size={22} />
            </span>
          )}
        </span>
        <div className="set-row__text">
          <span className="set-row__label">
            {name}
            <StatusPill tone={state.tone}>{state.label}</StatusPill>
          </span>
          <span className="set-row__line">{c.message}</span>
          {waits ? <span className="set-row__line set-row__line--warn">{waits}</span> : null}
          {c.fix ? (
            <span className={`set-row__line ${broken ? "set-row__line--bad" : ""}`}>{c.fix}</span>
          ) : null}
          {c.checkedAt ? (
            <span className="set-row__line gh-muted">
              Checked{" "}
              {new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(
                new Date(c.checkedAt),
              )}
            </span>
          ) : null}
        </div>
        <div className="set-row__end">
          <Button
            size="sm"
            variant="secondary"
            leadingIcon={<Icon icon={ArrowClockwiseIcon} />}
            loading={check.isPending}
            onClick={() =>
              check.mutate(undefined, {
                onError: (err) =>
                  toast({
                    title: errorMessage(err, "Couldn't check. Try again."),
                    variant: "danger",
                  }),
              })
            }
          >
            Check again
          </Button>
        </div>
      </div>
      <div className="set-pad gh-conn__more">
        <p className="set-row__line gh-conn__note">{BRANCH_PROTECTION}</p>
        {broken ? (
          <TokenForm label="Save the new token" />
        ) : (
          <Disclosure summary="Paste a new token" defaultOpen={c.status === "expiring"}>
            <TokenForm label="Save the new token" />
          </Disclosure>
        )}
        <div className="set-actions">
          <Button variant="ghost" size="sm" onClick={() => setLeaving(true)}>
            Disconnect…
          </Button>
        </div>
      </div>
      <ConfirmDialog
        open={leaving}
        onClose={() => setLeaving(false)}
        tone="primary"
        title={`Disconnect ${name}?`}
        description="polvo stops reviewing and fixing until you paste a token again. Your automations and their history stay. The token keeps working on GitHub until you delete it there."
        confirmLabel="Disconnect"
        loading={disconnect.isPending}
        onConfirm={() =>
          disconnect.mutate(undefined, {
            onSuccess: () => {
              setLeaving(false);
              toast({ title: "Disconnected from GitHub" });
            },
            onError: (err) => {
              setLeaving(false);
              toast({
                title: errorMessage(err, "Couldn't disconnect. Try again."),
                variant: "danger",
              });
            },
          })
        }
      />
    </RowGroup>
  );
}
