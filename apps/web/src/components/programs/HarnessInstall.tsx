import { Banner, Button, TypingDots, useToast } from "@polvo/ui";
import { useEffect, useRef } from "react";

import {
  ApiError,
  useCheckPluginHealth,
  useHarnessInstall,
  useInstallHarness,
  type HarnessInstall as Install,
  type Plugin,
} from "../../api";
import { joinNames } from "../../routes/plugins/model";
import "./programs.css";

const MB = 1024 * 1024;
const mb = (n: number) => Math.round(n / MB);

const PHASE: Record<NonNullable<Install["phase"]>, string> = {
  download: "Downloading",
  verify: "Checking the download",
  unpack: "Unpacking",
  switch: "Switching to it",
};

/** "Downloading, 120 of 326 MB." */
function progressOf(s: Install): string {
  const what = s.phase ? PHASE[s.phase] : "Starting";
  if (s.phase !== "download" || s.receivedBytes === 0) return `${what}.`;
  return s.totalBytes
    ? `${what}, ${mb(s.receivedBytes)} of ${mb(s.totalBytes)} MB.`
    : `${what}, ${mb(s.receivedBytes)} MB so far.`;
}

/**
 * The harness CLI this server installs (the workspace container): whether it is there, an
 * Install or Update button, progress while it runs, and what went wrong. Renders nothing where
 * the owner installs the CLI themselves, so those pages read as before.
 *
 * `step`: drawn as one numbered step of `ConnectProgram`, which says the step's words itself, so
 * a missing CLI is the Install button alone, not a banner around it.
 */
export function HarnessInstall({ plugin, step = false }: { plugin: Plugin; step?: boolean }) {
  const isHarness = plugin.provides.includes("harness");
  const q = useHarnessInstall(plugin.id, isHarness);
  const install = useInstallHarness();
  const recheck = useCheckPluginHealth().mutate;
  const { toast } = useToast();
  const s = q.data;
  const was = useRef(s?.state);

  // Once an install ends well, the plugin's own check runs again, so "Is it working?" catches up.
  useEffect(() => {
    if (was.current === "installing" && s?.state === "idle" && s.installed) recheck(plugin.id);
    was.current = s?.state;
  }, [s?.state, s?.installed, plugin.id, recheck]);

  if (!isHarness || !s || !s.managed) return null;

  const start = () =>
    install.mutate(plugin.id, {
      onError: (err) =>
        toast({
          title: err instanceof ApiError ? err.message : `Couldn't start the install of ${s.name}.`,
          variant: "danger",
        }),
    });
  const busy = s.state === "installing" || install.isPending;

  if (s.state === "installing")
    return (
      <div className="harness-install" aria-live="polite">
        <p className="harness-install__line">
          Installing {s.name} {s.pinned} on this server.
        </p>
        <p className="harness-install__sub" role="status">
          <TypingDots label="" /> {progressOf(s)}
        </p>
      </div>
    );

  if (s.state === "failed")
    return (
      <Banner
        tone="danger"
        title={`${s.name} ${s.pinned} was not installed.`}
        action={
          <Button size="sm" onClick={start} loading={busy}>
            Try again
          </Button>
        }
      >
        {s.error}
        {s.installed ? ` ${s.name} ${s.installed} is still installed and in use.` : ""}
      </Banner>
    );

  if (s.installed === null) {
    const button = (
      <Button
        size="sm"
        variant={plugin.state.enabled ? "primary" : "secondary"}
        onClick={start}
        loading={busy}
      >
        Install {s.name}
      </Button>
    );
    if (step) return <div>{button}</div>;
    // Switched on and missing: this is the one thing the plugin waits on.
    return plugin.state.enabled ? (
      <Banner
        tone="warning"
        title={`${s.name} is not installed on this server yet.`}
        action={button}
      >
        polvo downloads version {s.pinned} from its maker, checks it, and installs it where agents
        can run it but not change it.
      </Banner>
    ) : (
      <div className="harness-install">
        <p className="harness-install__sub">
          {s.name} is not installed on this server. polvo installs version {s.pinned} when you ask.
        </p>
        <div>{button}</div>
      </div>
    );
  }

  if (s.installed !== s.pinned)
    return (
      <div className="harness-install">
        <p className="harness-install__sub">
          {s.name} {s.installed} is installed. This version of polvo is checked with {s.pinned}.
        </p>
        <div>
          <Button size="sm" variant="secondary" onClick={start} loading={busy}>
            Update to {s.pinned}
          </Button>
        </div>
      </div>
    );

  // The plugin's own CLI is there, but another part it owns is not (Claude Code's ACP adapter,
  // which only its ACP transport runs): named, with the one button that installs it.
  if (s.missing?.length)
    return (
      <div className="harness-install">
        <p className="harness-install__sub">
          {s.name} {s.installed} is installed on this server. Not installed yet:{" "}
          {joinNames(s.missing)}.
        </p>
        <div>
          <Button size="sm" variant="secondary" onClick={start} loading={busy}>
            Install {joinNames(s.missing)}
          </Button>
        </div>
      </div>
    );

  return (
    <p className="harness-install__sub">
      {s.name} {s.installed} is installed on this server.
    </p>
  );
}
