// A repo row's fix controls on the GitHub screen (github-autofix design §2.3): the fix mode, the
// checks a fix must pass, and who may answer polvo's questions. Kit components only.
import type { GithubChecksMode, GithubFixMode, GithubLandFixes, GithubRepoPatch } from "@polvo/shared";
import { Button, Select, SuggestionChip, Textarea } from "@polvo/ui";
import { useState, type FormEvent } from "react";

import { useGithubCheckSuggestions, type GithubRepo } from "../../api/github";
import {
  CHECKS_MODES,
  CHECKS_MODE_TEXT,
  FIX_MODES,
  FIX_MODE_TEXT,
  INSIDERS_ANSWER,
  LAND_FIXES,
  LAND_FIXES_TEXT,
  STRICTER_ANSWERERS,
  parseChecks,
  parseLogins,
} from "./githubWords";

/**
 * A switch's label: the visible words, plus the repo for a screen reader, so "Auto review" in a
 * list of ten repos still says which one.
 */
export function ForRepo({ name, repo }: { name: string; repo: string }) {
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
export function FixMode({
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
 * Everything it can only: where a fix that passes its checks goes. The kit's select, never a
 * native one.
 */
export function LandFixes({
  repo,
  busy,
  onChange,
}: {
  repo: GithubRepo;
  busy: boolean;
  onChange: (landFixes: GithubLandFixes) => void;
}) {
  const value = repo.settings.landFixes === "same_repo" ? "same_repo" : "own_prs";
  return (
    <div className="gh-repo__field gh-repo__field--wide">
      <Select
        label={<ForRepo name="Fixes go onto" repo={repo.fullName} />}
        hint={LAND_FIXES_TEXT[value]}
        options={LAND_FIXES}
        value={value}
        disabled={busy}
        onChange={(v) => {
          const next = LAND_FIXES.find((m) => m.value === v)?.value;
          if (next && next !== value) onChange(next);
        }}
      />
    </div>
  );
}

/**
 * Everything it can only: what gates a fix before it lands, GitHub CI or Polvo's sandbox. The
 * kit's select, never a native one.
 */
export function ChecksMode({
  repo,
  busy,
  onChange,
}: {
  repo: GithubRepo;
  busy: boolean;
  onChange: (checksMode: GithubChecksMode) => void;
}) {
  const value = repo.settings.checksMode;
  return (
    <div className="gh-repo__field gh-repo__field--wide">
      <Select
        label={<ForRepo name="Checks before landing" repo={repo.fullName} />}
        hint={CHECKS_MODE_TEXT[value]}
        options={CHECKS_MODES}
        value={value}
        disabled={busy}
        onChange={(v) => {
          const next = CHECKS_MODES.find((m) => m.value === v)?.value;
          if (next && next !== value) onChange(next);
        }}
      />
    </div>
  );
}

/**
 * The checks a fix must pass, and, for Everything it can, who may answer polvo's questions. The
 * suggestions are the repo's own script names; nothing is added until the owner picks it and saves.
 */
export function FixSettings({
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
                  <span>{INSIDERS_ANSWER}</span>
                  <span>{STRICTER_ANSWERERS}</span>
                </span>
              ) : (
                "GitHub logins, separated by commas. Only they can answer polvo's questions, and only their comments are read."
              )
            }
            placeholder="The repository's owners, members and collaborators"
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
