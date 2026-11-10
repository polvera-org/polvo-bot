import type { PluginHealth, SettingsAction } from "@polvo/shared";
import { AgentAvatar, Banner, Button } from "@polvo/ui";
import { CircleAlert, CircleCheck, CircleHelp, TriangleAlert } from "lucide-react";
import { useState } from "react";

import {
  useCheckPluginHealth,
  useRunPluginAction,
  type Plugin,
  type PluginActionResult,
} from "../../api";
import { checkedAgo, Rich } from "./model";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Tone = "ok" | "warn" | "bad";

const toneOf = (h: PluginHealth): Tone =>
  h.status === "ok" ? "ok" : h.status === "degraded" ? "warn" : "bad";

function CheckIcon({ state }: { state: PluginHealth["checks"][number]["state"] }) {
  if (state === "ok") return <CircleCheck size={16} aria-hidden />;
  if (state === "problem") return <CircleAlert size={16} aria-hidden />;
  return <CircleHelp size={16} aria-hidden />;
}

const STATE_WORD = { ok: "Fine", problem: "Problem", unknown: "Not checked" } as const;

/**
 * "Is it working?": one honest line with the reason and the fix, what was checked, a check the
 * owner can run again, and the plugin's own test (Try it).
 */
export function StatusPanel({ plugin }: { plugin: Plugin }) {
  const check = useCheckPluginHealth();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const run = useRunPluginAction();
  const [trying, setTrying] = useState<{ action: string; result: TryState } | null>(null);
  const health = plugin.status.health;
  const on = plugin.state.enabled;

  const checkAgain = async () => {
    setChecking(true);
    setFailed(false);
    try {
      // Hold the "Checking" state a moment, so an instant answer still reads as an answer.
      await Promise.all([check.mutateAsync(plugin.id), wait(450)]);
    } catch {
      setFailed(true);
    } finally {
      setChecking(false);
    }
  };

  const tryIt = async (a: SettingsAction) => {
    setTrying({ action: a.id, result: "running" });
    try {
      const r = await run.mutateAsync({ id: plugin.id, action: a.id });
      setTrying({ action: a.id, result: r });
      // A failed try often means the status above is out of date: look again.
      if (!r.ok) check.mutate(plugin.id);
    } catch {
      setTrying({ action: a.id, result: "lost" });
    }
  };

  if (!health) {
    return (
      <div className="plugin-status" data-tone="warn">
        <p className="plugin-status__line">
          <CircleHelp size={20} aria-hidden /> Not checked yet.
        </p>
        <div className="plugin-status__actions">
          <Button onClick={() => void checkAgain()} loading={checking}>
            Check now
          </Button>
        </div>
      </div>
    );
  }

  const tone = toneOf(health);
  const head = checking
    ? "Checking…"
    : on
      ? health.message
      : tone === "ok"
        ? "It is switched off, and ready when you are."
        : "It is switched off, and would not work yet.";
  const lines = checking
    ? []
    : on
      ? [health.fix]
      : [health.message, tone === "ok" ? undefined : health.fix];

  return (
    <div className="plugin-status" data-tone={checking ? "checking" : tone} aria-busy={checking}>
      <p className="plugin-status__line">
        {tone === "ok" ? (
          <CircleCheck size={20} aria-hidden />
        ) : (
          <TriangleAlert size={20} aria-hidden />
        )}
        <span role="status">{head}</span>
      </p>
      {lines.map((line, i) =>
        line ? (
          <p key={i} className="plugin-status__sub">
            <Rich text={line} />
          </p>
        ) : null,
      )}

      {health.checks.length > 0 ? (
        <ul className="plugin-status__checks">
          {health.checks.map((c) => (
            <li
              key={c.id}
              className="plugin-status__check"
              data-state={checking ? "checking" : c.state}
            >
              {checking ? (
                <span className="plugin-status__pulse" aria-hidden />
              ) : (
                <CheckIcon state={c.state} />
              )}
              <span className="plugin-status__check-label">{c.label}</span>
              {checking ? null : (
                <span className="plugin-status__check-note">
                  <span className="plugin__sr">{STATE_WORD[c.state]}. </span>
                  {c.note ?? ""}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="plugin-status__actions">
        <Button onClick={() => void checkAgain()} loading={checking}>
          Check again
        </Button>
        {plugin.settings.actions.map((a) => (
          <Button
            key={a.id}
            variant="secondary"
            onClick={() => void tryIt(a)}
            loading={trying?.action === a.id && trying.result === "running"}
            disabled={checking}
            title={a.help}
          >
            {a.label}
          </Button>
        ))}
        <span className="plugin-status__when">
          {failed
            ? "The check itself did not run. Try again."
            : `Checked ${checkedAgo(health.checkedAt)}`}
        </span>
      </div>

      <div className="plugin-try" aria-live="polite">
        {trying ? (
          <TryResult
            plugin={plugin}
            action={plugin.settings.actions.find((a) => a.id === trying.action)}
            result={trying.result}
            again={() => {
              const a = plugin.settings.actions.find((x) => x.id === trying.action);
              if (a) void tryIt(a);
            }}
          />
        ) : (
          <p className="plugin-try__idle">{plugin.settings.actions[0]?.help}</p>
        )}
      </div>
    </div>
  );
}

type TryState = PluginActionResult | "running" | "lost";

/** What came back from the plugin's own test, or what to do about it. */
function TryResult({
  plugin,
  action,
  result,
  again,
}: {
  plugin: Plugin;
  action: SettingsAction | undefined;
  result: TryState;
  again: () => void;
}) {
  if (result === "running")
    return (
      <div className="plugin-try__row">
        <AgentAvatar seed={plugin.id} state="working" size="lg" />
        <p>{action?.help ?? "Trying it…"}</p>
      </div>
    );
  if (result === "lost")
    return (
      <Banner
        tone="danger"
        title="Could not run it."
        action={
          <Button size="sm" onClick={again}>
            Try again
          </Button>
        }
      >
        polvo could not reach its own server. Check your connection, then try again.
      </Banner>
    );
  if (result.ok)
    return (
      <div className="plugin-try__row">
        <AgentAvatar seed={plugin.id} mood="happy" size="lg" />
        <div className="plugin-try__said">
          {result.reply ? <p className="plugin-try__bubble">{result.reply}</p> : null}
          <p className="plugin-try__caption">
            {result.message}
            {result.tookMs ? ` It took ${(result.tookMs / 1000).toFixed(1)} seconds.` : ""}
          </p>
        </div>
      </div>
    );
  return (
    <Banner
      tone="danger"
      title={<Rich text={result.message} />}
      action={
        <Button size="sm" onClick={again}>
          Try again
        </Button>
      }
    >
      {result.fix ? <Rich text={result.fix} /> : null}
    </Banner>
  );
}
