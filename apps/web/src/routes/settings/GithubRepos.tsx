import { LockSimpleIcon } from "@phosphor-icons/react/dist/csr/LockSimple";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PauseIcon } from "@phosphor-icons/react/dist/csr/Pause";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { WarningIcon } from "@phosphor-icons/react/dist/csr/Warning";
import type { GithubLimitsDto, GithubRepoPatch } from "@polvo/shared";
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
  Switch,
  useToast,
  type AgentAvatarState,
} from "@polvo/ui";
import { useState, type FormEvent } from "react";
import { Link } from "react-router";

import { errorMessage, pluginIssues, useHarnesses, type Harness } from "../../api";
import {
  usePauseGithubRepo,
  useResetGithubAutomation,
  useUpdateGithubRepo,
  type GithubConnection,
  type GithubRepo,
  type GithubRun,
} from "../../api/github";
import { AdvancedDisclosure } from "../../components/Disclosure";
import { QueryView } from "../../components/QueryView";
import { ChecksMode, FixMode, FixSettings, ForRepo, LandFixes } from "./GithubFixSettings";
import {
  ONLY_LABEL_HINT,
  SAME_REPO_LINE,
  SEARCH_FROM,
  checkLimit,
  checkOnlyLabel,
  fixModesBlocked,
  landsOnAnyPr,
  repoAdvancedChanged,
  showsFixSettings,
  filterRepos,
  lastActivity,
  onlyLabelLine,
  runFace,
  usageText,
} from "./githubWords";
import type { UseQueryResult } from "@tanstack/react-query";

/**
 * The programs a repo's Reviewer can run on: the ones switched on in this space that can work on
 * code polvo does not trust. The saved one stays in the list while it is not among them, so the
 * control never shows a blank. "Harness" is never shown.
 */
export function reviewPrograms(
  harnesses: Harness[],
  current: string,
): { options: { value: string; label: string }[]; currentOk: boolean } {
  const options = harnesses.filter((h) => h.untrusted).map((h) => ({ value: h.id, label: h.name }));
  const currentOk = options.some((o) => o.value === current);
  if (!currentOk)
    options.push({ value: current, label: harnesses.find((h) => h.id === current)?.name ?? current });
  return { options, currentOk };
}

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
  const harnesses = useHarnesses();
  const s = repo.settings;
  const programs = reviewPrograms(harnesses.data ?? [], s.harness);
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
  const issues = pluginIssues(update.error);
  const labelLine = custom ? null : onlyLabelLine(s);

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
          {labelLine ? <span className="set-row__line">{labelLine}</span> : null}
          {!custom && landsOnAnyPr(s) ? (
            // Set under Advanced, but never on and out of sight: it commits onto the owner's PRs.
            <span className="set-row__line set-row__line--risk">
              <Icon icon={WarningIcon} size={14} /> {SAME_REPO_LINE}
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
              <div className="gh-repo__field">
                <Select
                  label={<ForRepo name="Runs on" repo={repo.fullName} />}
                  hint={
                    programs.currentOk || !harnesses.data
                      ? "The program the Reviewer thinks with."
                      : "This program is switched off here, or cannot review code from GitHub. Pick another, or switch it on in Plugins."
                  }
                  options={programs.options}
                  value={s.harness}
                  disabled={busy}
                  onChange={(v) => (v !== s.harness ? change({ harness: v }) : undefined)}
                />
              </div>
            ) : null}
            {s.fixMode === "all" || s.autoReview ? (
              // One per repo: the label filter, where fixes land, the checks, who may answer, the daily limits, with
              // what differs from the defaults counted (`repoAdvancedChanged`). Never
              // re-keyed: the forms inside keep what the owner typed when the server refuses it
              // (which only follows a Save from inside, so it is open already).
              <AdvancedDisclosure changed={repoAdvancedChanged(s)}>
                <div className="gh-repo__advanced">
                  {s.autoReview ? (
                    <OnlyLabel
                      // A saved label starts the field again from what is stored.
                      key={s.onlyLabel}
                      repo={repo}
                      busy={busy}
                      error={issues.onlyLabel}
                      onSave={(onlyLabel) => change({ onlyLabel }, "Saved")}
                    />
                  ) : null}
                  {s.fixMode === "all" ? (
                    <>
                      <LandFixes repo={repo} busy={busy} onChange={(landFixes) => change({ landFixes })} />
                      <ChecksMode repo={repo} busy={busy} onChange={(checksMode) => change({ checksMode })} />
                    </>
                  ) : null}
                  {s.autoReview && showsFixSettings(s, blocked) ? (
                    <FixSettings
                      // Saved values or a new mode start the fields again from what is stored.
                      key={`${s.fixMode}|${s.checks.join("\n")}|${s.answerers.map((a) => a.id).join(",")}`}
                      repo={repo}
                      busy={busy}
                      error={issues}
                      onSave={(p) => change(p, "Saved")}
                    />
                  ) : null}
                  {s.autoReview ? (
                    <Limits repo={repo} busy={busy} onSave={(p) => change(p, "Limits saved")} />
                  ) : null}
                </div>
              </AdvancedDisclosure>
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
 * Auto review only on pull requests with this label (#235), any fix mode. Not checked against
 * GitHub: the label may be created later. Empty reviews every pull request.
 */
function OnlyLabel({
  repo,
  busy,
  error,
  onSave,
}: {
  repo: GithubRepo;
  busy: boolean;
  error: string | undefined;
  onSave: (onlyLabel: string) => void;
}) {
  const saved = repo.settings.onlyLabel;
  const [label, setLabel] = useState(saved);
  const [tried, setTried] = useState(false);
  const checked = checkOnlyLabel(label);
  const changed = ("value" in checked ? checked.value : label) !== saved;

  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    setTried(true);
    if ("error" in checked) return;
    onSave(checked.value);
  };

  return (
    <form className="gh-fixset" onSubmit={submit} noValidate>
      <Input
        label={<ForRepo name="Only pull requests labelled" repo={repo.fullName} />}
        hint={ONLY_LABEL_HINT}
        placeholder="auto-review"
        value={label}
        error={tried && "error" in checked ? checked.error : error}
        onChange={(e) => setLabel(e.target.value)}
      />
      <div className="set-actions">
        <Button type="submit" size="sm" variant="primary" disabled={!changed} loading={busy}>
          Save label
        </Button>
      </div>
    </form>
  );
}

/** The daily limits, under the repo's Advanced: most people never change them. */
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
    <form
      className="gh-limits"
      onSubmit={submit}
      noValidate
      aria-label={`Daily limits for ${repo.fullName}`}
    >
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
