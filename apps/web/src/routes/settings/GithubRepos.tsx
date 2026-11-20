import { LockSimpleIcon } from "@phosphor-icons/react/dist/csr/LockSimple";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PauseIcon } from "@phosphor-icons/react/dist/csr/Pause";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import type { GithubFixMode, GithubLimitsDto, GithubRepoPatch } from "@polvo/shared";
import {
  AgentAvatar,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Icon,
  Input,
  RowGroup,
  Select,
  SuggestionChip,
  Switch,
  Textarea,
  useToast,
  type AgentAvatarState,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";

import { errorMessage, pluginIssues } from "../../api";
import {
  useGithubCheckSuggestions,
  usePauseGithubRepo,
  useResetGithubAutomation,
  useUpdateGithubRepo,
  type GithubConnection,
  type GithubRepo,
  type GithubRun,
} from "../../api/github";
import { Disclosure } from "../../components/Disclosure";
import { QueryView } from "../../components/QueryView";
import {
  ANYONE_MAY_ANSWER,
  FIX_MODES,
  FIX_MODE_TEXT,
  SEARCH_FROM,
  STRICTER_ANSWERERS,
  checkLimit,
  fixModesBlocked,
  parseChecks,
  parseLogins,
  filterRepos,
  lastActivity,
  runFace,
  usageText,
} from "./githubWords";
import type { UseQueryResult } from "@tanstack/react-query";

/** The two programs a repo's Reviewer can run on. "Harness" is never shown. */
const PROGRAMS = [
  { value: "claude", label: "Claude Code" },
  { value: "cursor", label: "Cursor" },
];

export interface ReposProps {
  query: UseQueryResult<{ items: GithubRepo[]; truncated: boolean }>;
  connection: GithubConnection;
  limits: GithubLimitsDto | undefined;
  runs: GithubRun[];
  reviewerSeed: string;
  allPaused: boolean;
}

/** Route `/settings/github`, the repositories: one row per repo the token can see. */
export function GithubRepos({ query, ...rest }: ReposProps) {
  const [search, setSearch] = useState("");
  return (
    <QueryView
      query={query}
      label="repositories"
      isEmpty={(d) => d.items.length === 0}
      empty={{
        title: "The bot can't see any repositories yet",
        description:
          "Add the bot account to a repository on GitHub (Settings, Collaborators), accept the invitation as the bot, then check again.",
      }}
    >
      {(data) => {
        const shown = filterRepos(data.items, search);
        return (
          <RowGroup
            title="Repositories"
            aside={`${data.items.length}`}
            note={
              data.truncated
                ? "The bot can see more than 500 repositories. Only the first 500 are listed."
                : undefined
            }
          >
            {data.items.length > SEARCH_FROM ? (
              <div className="set-pad gh-search">
                <Input
                  type="search"
                  aria-label="Find a repository"
                  placeholder="Find a repository"
                  leadingIcon={<Icon icon={MagnifyingGlassIcon} />}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            ) : null}
            {shown.length === 0 ? (
              <EmptyState
                title="No repository by that name"
                description="Check the spelling, or clear the search."
              />
            ) : (
              shown.map((r) => <RepoRow key={r.fullName} repo={r} {...rest} />)
            )}
          </RowGroup>
        );
      }}
    </QueryView>
  );
}

function RepoRow({
  repo,
  connection,
  limits,
  runs,
  reviewerSeed,
  allPaused,
}: Omit<ReposProps, "query"> & { repo: GithubRepo }) {
  const update = useUpdateGithubRepo();
  const pause = usePauseGithubRepo();
  const { toast } = useToast();
  const s = repo.settings;
  const latest = runs.find((x) => x.repo === repo.fullName);
  const usage = usageText(limits?.repos.find((u) => u.repo === repo.fullName));
  const custom = repo.view === "custom";
  const on = custom || s.autoReview || repo.others.length > 0;
  const face: AgentAvatarState =
    s.paused || allPaused ? "sleeping" : latest && on ? runFace(latest.state) : "idle";

  const change = (patch: GithubRepoPatch, done?: string) =>
    update.mutate(
      { fullName: repo.fullName, patch },
      {
        onSuccess: () => (done ? toast({ title: done, variant: "success" }) : undefined),
        onError: (err) =>
          toast({
            title: errorMessage(err, "Couldn't change that. Try again."),
            variant: "danger",
          }),
      },
    );

  const blocked = fixModesBlocked(repo, connection);
  const busy = update.isPending;

  return (
    <div className="gh-repo" role="group" aria-label={repo.fullName}>
      <div className="set-row gh-repo__head">
        <span className="set-row__lead">
          <AgentAvatar seed={reviewerSeed} size={32} state={face} />
        </span>
        <div className="set-row__text">
          <span className="set-row__label">
            <span className="gh-repo__name">{repo.fullName}</span>
            {repo.private ? (
              <Icon icon={LockSimpleIcon} size={14} label="Private" className="gh-muted" />
            ) : null}
            {repo.archived ? <Badge>Archived</Badge> : null}
          </span>
          <span className="set-row__line">
            {s.paused
              ? "Paused. Nothing runs here, your own automations included."
              : on
                ? lastActivity(latest)
                : "Nothing runs here."}
          </span>
          {usage && on ? (
            <span className={`set-row__line ${usage.full ? "set-row__line--warn" : ""}`}>
              {usage.text}
            </span>
          ) : null}
        </div>
        {on ? (
          <div className="set-row__end">
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<Icon icon={s.paused ? PlayIcon : PauseIcon} />}
              loading={pause.isPending}
              aria-label={`${s.paused ? "Resume" : "Pause"} ${repo.fullName}`}
              onClick={() =>
                pause.mutate(
                  { fullName: repo.fullName, paused: !s.paused },
                  {
                    onError: (err) =>
                      toast({
                        title: errorMessage(err, "Couldn't change that. Try again."),
                        variant: "danger",
                      }),
                  },
                )
              }
            >
              {s.paused ? "Resume" : "Pause"}
            </Button>
          </div>
        ) : null}
      </div>

      <div className="gh-repo__body">
        {custom ? (
          <CustomAutomation repo={repo} />
        ) : (
          <>
            <Switch
              label={<ForRepo name="Auto review" repo={repo.fullName} />}
              description="Reviews each new commit on a pull request and posts one comment."
              checked={s.autoReview}
              disabled={busy || repo.archived}
              onCheckedChange={(v) => change({ autoReview: v })}
            />
            <FixMode repo={repo} blocked={blocked} busy={busy} onChange={(fixMode) => change({ fixMode })} />
            {s.autoReview ? (
              <>
                <div className="gh-repo__field">
                  <Select
                    label={<ForRepo name="Runs on" repo={repo.fullName} />}
                    hint="The program the Reviewer thinks with."
                    options={PROGRAMS}
                    value={s.harness}
                    disabled={busy}
                    onChange={(v) =>
                      v !== s.harness
                        ? change({ harness: v === "cursor" ? "cursor" : "claude" })
                        : undefined
                    }
                  />
                </div>
                {blocked.small === null || s.fixMode !== "off" ? (
                  <FixSettings
                    // Saved values or a new mode start the fields again from what is stored.
                    key={`${s.fixMode}|${s.checks.join("\n")}|${s.answerers.map((a) => a.id).join(",")}`}
                    repo={repo}
                    busy={busy}
                    error={pluginIssues(update.error)}
                    onSave={(p) => change(p, "Saved")}
                  />
                ) : null}
                <Limits repo={repo} busy={busy} onSave={(p) => change(p, "Limits saved")} />
              </>
            ) : null}
          </>
        )}
        {repo.others.length > 0 ? (
          <p className="set-row__line gh-repo__others">
            Also watching this repository:{" "}
            {repo.others.map((o, i) => (
              <span key={o.automationId}>
                {i > 0 ? ", " : null}
                <Link className="polvo-link" to={o.href}>
                  {o.name}
                </Link>
              </span>
            ))}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A switch's label: the visible words, plus the repo for a screen reader, so "Auto review" in a
 * list of ten repos still says which one.
 */
function ForRepo({ name, repo }: { name: string; repo: string }) {
  return (
    <>
      {name}
      <span className="polvo-sr-only"> for {repo}</span>
    </>
  );
}

/**
 * What polvo fixes on this repo: the kit's select, never a native one. A mode that cannot be
 * chosen is greyed out, and the reason is written under the field.
 */
function FixMode({
  repo,
  blocked,
  busy,
  onChange,
}: {
  repo: GithubRepo;
  blocked: Record<GithubFixMode, string | null>;
  busy: boolean;
  onChange: (mode: GithubFixMode) => void;
}) {
  const s = repo.settings;
  const options = FIX_MODES.map((m) => ({
    ...m,
    disabled: m.value !== s.fixMode && blocked[m.value] !== null,
  }));
  const reasons = FIX_MODES.filter((m) => m.value !== s.fixMode && blocked[m.value] !== null);
  const sameReason = reasons.length > 1 && reasons.every((m) => blocked[m.value] === blocked[reasons[0]!.value]);
  return (
    <div className="gh-repo__field gh-repo__field--wide">
      <Select
        label={<ForRepo name="Fixes" repo={repo.fullName} />}
        hint={
          <span className="gh-fix-hint">
            <span>{FIX_MODE_TEXT[s.fixMode]}</span>
            {sameReason ? (
              <span>{blocked[reasons[0]!.value]}</span>
            ) : (
              reasons.map((m) => (
                <span key={m.value}>
                  {m.label}: {blocked[m.value]}
                </span>
              ))
            )}
          </span>
        }
        options={options}
        value={s.fixMode}
        disabled={busy || !s.autoReview}
        onChange={(v) => {
          const mode = FIX_MODES.find((m) => m.value === v)?.value;
          if (mode && mode !== s.fixMode) onChange(mode);
        }}
      />
    </div>
  );
}

/**
 * The checks a fix must pass, and, for Everything it can, who may answer polvo's questions. The
 * suggestions are the repo's own script names; nothing is added until the owner picks it and saves.
 */
function FixSettings({
  repo,
  busy,
  error,
  onSave,
}: {
  repo: GithubRepo;
  busy: boolean;
  error: Record<string, string>;
  onSave: (p: GithubRepoPatch) => void;
}) {
  const s = repo.settings;
  const savedChecks = s.checks.join("\n");
  const savedLogins = s.answerers.map((a) => a.login).join(", ");
  const [checks, setChecks] = useState(savedChecks);
  const [logins, setLogins] = useState(savedLogins);
  const [tried, setTried] = useState(false);
  const suggestions = useGithubCheckSuggestions(repo.fullName, true);
  const all = s.fixMode === "all";
  const c = parseChecks(checks);
  const l = parseLogins(logins);
  const typed = "value" in c ? c.value : [];
  const offered = (suggestions.data?.commands ?? []).filter((x) => !typed.includes(x));
  const changed = checks !== savedChecks || (all && logins !== savedLogins);
  const checksError =
    "error" in c
      ? c.error
      : all && tried && typed.length === 0
        ? "Everything it can needs at least one check."
        : error.checks;

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    setTried(true);
    if ("error" in c || "error" in l) return;
    if (all && c.value.length === 0) return;
    onSave(all ? { checks: c.value, answerers: l.value } : { checks: c.value });
  };

  return (
    <form className="gh-fixset" onSubmit={submit} noValidate>
      <div className="gh-fixset__field">
        <Textarea
          label={<ForRepo name="Checks" repo={repo.fullName} />}
          hint="Commands that must pass before a fix goes out, one per line. They run with no network and no secrets."
          placeholder="pnpm test"
          rows={3}
          autosize
          value={checks}
          error={checksError}
          onChange={(e) => setChecks(e.target.value)}
        />
        {offered.length > 0 && typed.length < 5 ? (
          <div className="gh-fixset__chips" aria-label={`Suggested checks for ${repo.fullName}`}>
            <span className="gh-muted">From this repository&apos;s scripts:</span>
            {offered.map((cmd) => (
              <SuggestionChip
                key={cmd}
                aria-label={`Add ${cmd}`}
                onClick={() => setChecks([...typed, cmd].join("\n"))}
              >
                {cmd}
              </SuggestionChip>
            ))}
          </div>
        ) : null}
      </div>
      {all ? (
        <div className="gh-fixset__field">
          <Textarea
            label={<ForRepo name="Who may answer" repo={repo.fullName} />}
            hint={
              "value" in l && l.value.length === 0 ? (
                <span className="gh-fix-hint">
                  <span>{ANYONE_MAY_ANSWER}</span>
                  <span>{STRICTER_ANSWERERS}</span>
                </span>
              ) : (
                "GitHub logins, separated by commas. Only they can answer polvo's questions, and only their comments are read."
              )
            }
            placeholder="Anyone who can resolve a thread"
            rows={1}
            autosize
            value={logins}
            error={"error" in l ? l.error : error.answerers}
            onChange={(e) => setLogins(e.target.value)}
          />
        </div>
      ) : null}
      <div className="set-actions">
        <Button type="submit" size="sm" variant="primary" disabled={!changed} loading={busy}>
          Save
        </Button>
      </div>
    </form>
  );
}

/** The daily limits, tucked under a disclosure: most people never change them. */
function Limits({
  repo,
  busy,
  onSave,
}: {
  repo: GithubRepo;
  busy: boolean;
  onSave: (p: GithubRepoPatch) => void;
}) {
  const s = repo.settings;
  const [reviews, setReviews] = useState(String(s.reviewsPerDay));
  const [fixes, setFixes] = useState(String(s.fixesPerDay));
  const r = checkLimit(reviews, "reviewsPerDay");
  const f = checkLimit(fixes, "fixesPerDay");
  const changed = reviews !== String(s.reviewsPerDay) || fixes !== String(s.fixesPerDay);

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    if ("error" in r || "error" in f) return;
    onSave({ reviewsPerDay: r.value, fixesPerDay: f.value });
  };

  return (
    <Disclosure summary={`Daily limits: ${s.reviewsPerDay} reviews, ${s.fixesPerDay} fixes`}>
      <form className="gh-limits" onSubmit={submit} noValidate>
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          label="Reviews a day"
          value={reviews}
          error={"error" in r ? r.error : undefined}
          onChange={(e) => setReviews(e.target.value)}
        />
        <Input
          type="number"
          inputMode="numeric"
          min={0}
          label="Fixes a day"
          hint={s.fixMode !== "off" ? undefined : "Used once fixes are on."}
          value={fixes}
          error={"error" in f ? f.error : undefined}
          onChange={(e) => setFixes(e.target.value)}
        />
        <div className="set-actions">
          <Button type="submit" size="sm" variant="primary" disabled={!changed} loading={busy}>
            Save limits
          </Button>
        </div>
      </form>
    </Disclosure>
  );
}

/** A repo whose automation was edited: no switches, a link to it and a way back. */
function CustomAutomation({ repo }: { repo: GithubRepo }) {
  const reset = useResetGithubAutomation();
  const { toast } = useToast();
  const [asking, setAsking] = useState(false);
  const a = repo.automation;
  return (
    <div className="gh-custom">
      <span className="set-row__label">
        <Icon icon={PencilSimpleIcon} size={16} />
        Custom automation
      </span>
      <span className="set-row__line">
        You changed this repository&apos;s automation, so the switches step aside. It runs the way
        you edited it.
      </span>
      <div className="set-actions">
        {a ? (
          <Link className="polvo-link gh-custom__open" to={a.href}>
            Open it in Automations
          </Link>
        ) : null}
        <Button size="sm" variant="ghost" onClick={() => setAsking(true)}>
          Reset…
        </Button>
      </div>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        irreversible
        title="Reset to the ready-made automation?"
        description={`Your edits to “${a?.name ?? repo.fullName}” are lost and can't be brought back. It goes back to the ready-made automation with the same program and limits, and the switches return.`}
        confirmLabel="Reset and lose my edits"
        loading={reset.isPending}
        onConfirm={() =>
          reset.mutate(repo.fullName, {
            onSuccess: () => {
              setAsking(false);
              toast({ title: "Back to the ready-made automation", variant: "success" });
            },
            onError: (err) => {
              setAsking(false);
              toast({
                title: errorMessage(err, "Couldn't reset it. Try again."),
                variant: "danger",
              });
            },
          })
        }
      />
    </div>
  );
}
