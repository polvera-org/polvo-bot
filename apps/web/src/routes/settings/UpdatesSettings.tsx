import { prereleaseOf, type UpdateRequestInput, type UpdateStep } from "@polvo/shared";
import {
  Banner,
  Button,
  Checkbox,
  CodeBlock,
  ConfirmDialog,
  NavRow,
  RowGroup,
  Select,
  SkeletonList,
  StatusPill,
  useToast,
} from "@polvo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";

import {
  errorMessage,
  staleMinutes,
  useCheckUpdatesAgain,
  usePrereleases,
  useStartUpdate,
  useUpdateInfo,
  type PrereleaseList,
  type UpdateInfo,
  type UpdateJob,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { ago } from "../../lib/dates";
import { hardReload, shortBuild } from "../../lib/update";
import "./settings.css";

/** The warning over the pre-releases, word for word (design 7.2). */
export const PRERELEASE_WARNING =
  "Pre-releases contain in-flight features that are guaranteed to introduce more bugs to your experience. Stick to the official releases if you want the most stable version of Polvo.";

const SERVER_ONLY = "Updating from the app needs a server install. Run this on the server.";

/** `0.5.0-pre.1287.g3f2a9c1b7d04` → `0.5.0-pre.1287`; any other version as it is. */
export function shortVersion(version: string): string {
  const pre = prereleaseOf(version);
  return pre ? version.slice(0, version.lastIndexOf(".g")) : version;
}

/** The version as the page shows it: a pre-release with its short commit. */
export function versionLine(running: UpdateInfo["running"]): string {
  return running.build ? `${shortVersion(running.version)} (${shortBuild(running.build)})` : running.version;
}

export const channelWords = (running: UpdateInfo["running"]): string =>
  running.channel === "prerelease" && running.branch ? `Pre-release of ${running.branch}` : "Official releases";

/** Each step of `polvo upgrade`, in plain words. */
export const STEP_WORDS: Record<UpdateStep, string> = {
  resolve: "Getting ready",
  backup: "Taking a backup",
  fetch: "Downloading",
  pull: "Downloading",
  start: "Starting",
  verify: "Checking the walls",
  rollback: "Going back",
  done: "Finishing",
};

/** The command that does the same on the server (an install without the app's helper). */
export const cliFor = (req: UpdateRequestInput | null): string =>
  req?.kind === "prerelease" ? `sudo polvo upgrade --branch ${req.branch} --sha ${req.sha}` : "sudo polvo upgrade";

function ServerCommand({ command }: { command: string }) {
  return (
    <div className="set-pad">
      <p className="set-lede">{SERVER_ONLY}</p>
      <CodeBlock label="On the server" size="command" copyText={command}>
        {command}
      </CodeBlock>
    </div>
  );
}

/** A failure's banner, with "Show the log" as its own action (aligned with it) and the log below. */
function FailedBanner({ title, log, children }: { title: string; log: string[]; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Banner
        tone="danger"
        title={title}
        action={
          log.length > 0 ? (
            <Button size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {open ? "Hide the log" : "Show the log"}
            </Button>
          ) : undefined
        }
      >
        {children}
      </Banner>
      {open ? (
        <CodeBlock label="Log" size="output" startAtEnd>
          {log.join("\n")}
        </CodeBlock>
      ) : null}
    </>
  );
}

/** After this long, a request the server has not taken gets a hint about its helper. */
export const STUCK_AFTER_MS = 2 * 60_000;

/** The minutes a request has waited for the server, when that is long enough to say so. */
export function stuckMinutes(since: string | null | undefined, now = Date.now()): number | null {
  if (!since) return null;
  const waited = now - Date.parse(since);
  return Number.isNaN(waited) || waited < STUCK_AFTER_MS ? null : Math.round(waited / 60_000);
}

const HELPER_STATUS = "sudo systemctl status polvo-update.path";

/** A request the server's helper has not taken for minutes: say where to look. */
function StuckHint({ since }: { since: string | null }) {
  const minutes = stuckMinutes(since);
  if (minutes === null) return null;
  return (
    <>
      <p className="set-lede">
        The server has not started the update after {minutes} minute{minutes === 1 ? "" : "s"}. Check that its update
        helper is running:
      </p>
      <CodeBlock label="On the server" size="command" copyText={HELPER_STATUS}>
        {HELPER_STATUS}
      </CodeBlock>
    </>
  );
}

const HELPER_RUN = "sudo systemctl status polvo-update.service";

/** A running status the helper has not moved for longer than it may run: say where to look. */
function StaleHint({ minutes }: { minutes: number | null }) {
  if (minutes === null) return null;
  return (
    <>
      <p className="set-lede">
        The update has not moved for {minutes} minutes. The server may have restarted, or its update helper stopped. A new
        update can start once the server says how this one ended. Check the helper and its last lines:
      </p>
      <CodeBlock label="On the server" size="command" copyText={HELPER_RUN}>
        {HELPER_RUN}
      </CodeBlock>
    </>
  );
}

/**
 * The update in flight or last done, as design 7.4 shows it. Nothing for an old success, nor for
 * a failure the install has since moved on from (updated another way).
 */
export function JobState({
  job,
  running,
  restarting,
  waitingSince,
  staleFor = null,
}: {
  job: UpdateJob | null;
  running: string;
  restarting: boolean;
  /** When the request the server has not taken yet was written; null when none. */
  waitingSince: string | null;
  /** The minutes a running status has not moved, once the helper cannot still be on it (`staleMinutes`). */
  staleFor?: number | null;
}) {
  if (restarting)
    return (
      <div className="set-pad">
        <StatusPill tone="working">Polvo is restarting…</StatusPill>
      </div>
    );
  if (!job) return null;
  // A finished failure speaks of the version it started from; once another runs, it is old news.
  if (job.state !== "running" && job.state !== "succeeded" && job.from !== running) return null;
  const to = job.to ? shortVersion(job.to) : "the new version";
  switch (job.state) {
    case "running":
      return (
        <div className="set-pad">
          <StatusPill tone="working">Updating: {STEP_WORDS[job.step]}</StatusPill>
          {job.message ? <p className="set-lede">{job.message}</p> : null}
          <StuckHint since={waitingSince} />
          <StaleHint minutes={staleFor} />
        </div>
      );
    case "succeeded":
      if (job.to !== running) return null;
      return (
        <div className="set-pad">
          <p className="set-lede">
            Updated to {to}.{job.backup ? ` The backup from before is ${job.backup}.` : ""}
          </p>
          {job.verified === false ? (
            <Banner tone="warning">
              The build&apos;s signature was not checked on the server (install the GitHub CLI 2.49 or newer).
            </Banner>
          ) : null}
        </div>
      );
    case "failed":
      return (
        <div className="set-pad">
          <FailedBanner title={`The update did not start. Still on ${shortVersion(job.from)}.`} log={job.log}>
            {job.message}
          </FailedBanner>
        </div>
      );
    case "rolled_back":
      return (
        <div className="set-pad">
          <FailedBanner title={`${to} failed its checks, so Polvo went back to ${shortVersion(job.from)}.`} log={job.log}>
            Database changes it made stay
            {job.backup ? `; the backup from before is ${job.backup}.` : "."}
            {job.message ? ` ${job.message}` : ""}
          </FailedBanner>
        </div>
      );
    case "refused":
      return (
        <div className="set-pad">
          <Banner tone="info">{job.message ?? "The server refused that update."}</Banner>
        </div>
      );
  }
}

/** Settings › Updates › Advanced, once "Show pre-releases" is ticked. */
function Prereleases({
  info,
  list,
  loading,
  failed,
  busy,
  onPick,
}: {
  info: UpdateInfo;
  list: PrereleaseList | undefined;
  loading: boolean;
  failed: boolean;
  busy: boolean;
  onPick: (req: Extract<UpdateRequestInput, { kind: "prerelease" }>, version: string) => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  if (loading) return <SkeletonList label="Looking for pre-releases" rows={2} />;
  if (failed || !list || !list.reachable) return <NavRow label="Cannot reach GitHub right now" />;
  if (list.branches.length === 0) return <NavRow label="No pre-release builds right now" />;
  const names = list.branches.map((b) => b.branch);
  const branch =
    (picked && names.includes(picked) ? picked : null) ??
    (info.running.branch && names.includes(info.running.branch) ? info.running.branch : names[0]!);
  const newest = list.branches.find((b) => b.branch === branch)!.builds[0];
  const req = newest ? { kind: "prerelease" as const, branch, sha: newest.sha } : null;
  return (
    <>
      <div className="set-pad">
        <Select
          label="Version branch"
          value={branch}
          options={names.map((n) => ({ value: n, label: n }))}
          onChange={setPicked}
        />
      </div>
      {newest ? (
        <>
          <NavRow label="Newest build" value={shortVersion(newest.version)} />
          <NavRow
            label="Commit"
            value={
              <a className="polvo-link" href={newest.commitUrl} target="_blank" rel="noreferrer">
                {shortBuild(newest.sha)}
              </a>
            }
          />
          {newest.builtAt ? <NavRow label="Built" value={ago(Date.parse(newest.builtAt))} /> : null}
          {info.helper === "absent" ? (
            <ServerCommand command={cliFor(req)} />
          ) : (
            <div className="set-pad">
              {!newest.newer && newest.version !== info.running.version ? (
                <p className="set-lede">This build is older than the version this install runs. Polvo only moves forward.</p>
              ) : null}
              {newest.version === info.running.version ? <p className="set-lede">This install runs this build.</p> : null}
              <div className="set-actions">
                <Button variant="danger" disabled={!newest.newer || busy} onClick={() => req && onPick(req, newest.version)}>
                  Update to this build
                </Button>
              </div>
            </div>
          )}
        </>
      ) : null}
    </>
  );
}

/** Settings › Updates › Official releases: the newest one, and the way to it. */
function ReleaseRows({ info, busy, onPick }: { info: UpdateInfo; busy: boolean; onPick: (version: string) => void }) {
  const release = info.release;
  const newest = release?.newest ?? null;
  if (!release) return <NavRow label="Cannot reach GitHub right now" />;
  if (!newest) return <NavRow label="No official release yet" />;
  if (!release.newer)
    return info.running.channel === "prerelease" ? (
      <NavRow
        label="Newest release"
        value={newest.version}
        description={`This install runs a pre-release. The official releases catch up with it at ${info.running.branch?.slice(1) ?? "its version"}.`}
      />
    ) : (
      <NavRow label="You have the newest release" value={newest.version} />
    );
  return (
    <>
      <NavRow label="Newest release" value={newest.version} />
      {info.helper === "absent" ? (
        <ServerCommand command={cliFor({ kind: "release", version: newest.version })} />
      ) : (
        <div className="set-pad">
          <div className="set-actions">
            <Button variant="primary" disabled={busy} onClick={() => onPick(newest.version)}>
              Update to {newest.version}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

type Confirming =
  | { kind: "release"; req: UpdateRequestInput; version: string }
  | { kind: "prerelease"; req: Extract<UpdateRequestInput, { kind: "prerelease" }>; version: string };

/**
 * Route `/settings/updates` (design docs/plans/prerelease-channel.design.md, section 7): this
 * install's version, the newest official release, and under Advanced the pre-release builds of a
 * version branch, for testing. The install owner updates from here when the server has the
 * `polvo-update` helper; otherwise the page gives the command to run on the server.
 */
export function UpdatesSettings() {
  // Polls while the job runs (api/updates.ts), through the restart that ends it.
  const info = useUpdateInfo();
  const data = info.data;
  const running = data?.job?.state === "running";
  const [show, setShow] = useState<boolean | null>(null);
  const showPre = show ?? data?.running.channel === "prerelease";
  const pre = usePrereleases(showPre && data !== undefined);
  const start = useStartUpdate();
  const checkAgain = useCheckUpdatesAgain();
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const { toast } = useToast();

  // The version this page was loaded on: another one means the server was replaced by an update,
  // so the page loads the new app (lib/update.ts).
  const firstVersion = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    firstVersion.current ??= data.running.version;
    if (data.running.version !== firstVersion.current) void hardReload();
  }, [data]);

  const restarting = running && info.isError;
  const busy = running || restarting || start.isPending;

  const confirm = () => {
    if (!confirming) return;
    start.mutate(confirming.req, {
      onSuccess: () => setConfirming(null),
      onError: (err) => {
        setConfirming(null);
        toast({ title: errorMessage(err, "Couldn't start the update. Try again."), variant: "danger" });
      },
    });
  };

  if (!data) {
    return (
      <PageScaffold title="Updates" back="/settings">
        {info.isError ? (
          <div className="set-pad">
            <Banner tone="danger" title="Couldn't check for updates.">
              {errorMessage(info.error, "Try again in a minute.")}
            </Banner>
          </div>
        ) : (
          <SkeletonList label="Checking for updates" rows={4} />
        )}
      </PageScaffold>
    );
  }

  return (
    <PageScaffold title="Updates" back="/settings">
      <RowGroup
        title="This install"
        aside={
          <Button
            size="sm"
            variant="ghost"
            loading={checking}
            onClick={() => {
              setChecking(true);
              checkAgain()
                .catch((err: unknown) => toast({ title: errorMessage(err, "Couldn't check again. Try again."), variant: "danger" }))
                .finally(() => setChecking(false));
            }}
          >
            Check again
          </Button>
        }
      >
        {/* As descriptions, not values: a pre-release's version and channel are long for a phone. */}
        <NavRow label="Version" description={versionLine(data.running)} />
        <NavRow label="Channel" description={channelWords(data.running)} />
        <JobState
          job={data.job}
          running={data.running.version}
          restarting={restarting}
          waitingSince={data.request?.since ?? null}
          staleFor={staleMinutes(data)}
        />
      </RowGroup>

      <RowGroup title="Official releases">
        <ReleaseRows
          info={data}
          busy={busy}
          onPick={(version) => setConfirming({ kind: "release", req: { kind: "release", version }, version })}
        />
      </RowGroup>

      <RowGroup title="Advanced">
        <div className="set-pad">
          <Checkbox label="Show pre-releases" checked={showPre} onChange={(e) => setShow(e.currentTarget.checked)} />
        </div>
        {showPre ? (
          <>
            <div className="set-pad">
              <Banner tone="danger" title="Pre-releases are for testing">
                {PRERELEASE_WARNING}
              </Banner>
            </div>
            <Prereleases
              info={data}
              list={pre.data}
              loading={pre.isPending}
              failed={pre.isError}
              busy={busy}
              onPick={(req, version) => setConfirming({ kind: "prerelease", req, version })}
            />
          </>
        ) : null}
      </RowGroup>

      <ConfirmDialog
        open={confirming?.kind === "release"}
        onClose={() => setConfirming(null)}
        title={`Update Polvo to ${confirming?.version ?? ""}?`}
        description={
          confirming
            ? `Polvo takes a backup, installs ${confirming.version} and restarts. It goes back to ${shortVersion(data.running.version)} by itself if the new version fails its checks. The update changes the database, and that cannot be undone: going back later means restoring the backup, and losing what changed since.`
            : ""
        }
        confirmLabel="Update"
        tone="primary"
        loading={start.isPending}
        onConfirm={confirm}
      />
      <ConfirmDialog
        open={confirming?.kind === "prerelease"}
        onClose={() => setConfirming(null)}
        title="Install a pre-release?"
        description={
          confirming?.kind === "prerelease"
            ? `This installs ${shortVersion(confirming.version)} (commit ${shortBuild(confirming.req.sha)}) from ${confirming.req.branch}. Polvo takes a backup first and goes back by itself if the build fails its checks. Database changes cannot be undone: to return to an official release before ${confirming.req.branch.slice(1)} ships, you restore that backup on the server (sudo polvo restore --force <file>) and lose what changed since.`
            : ""
        }
        confirmLabel="Install pre-release"
        tone="danger"
        loading={start.isPending}
        onConfirm={confirm}
      />
    </PageScaffold>
  );
}
