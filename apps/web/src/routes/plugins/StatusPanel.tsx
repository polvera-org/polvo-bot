import type { PluginHealth, SettingsAction } from "@polvo/shared";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { ExclamationMarkIcon } from "@phosphor-icons/react/dist/csr/ExclamationMark";
import { QuestionIcon } from "@phosphor-icons/react/dist/csr/Question";
import { WarningCircleIcon } from "@phosphor-icons/react/dist/csr/WarningCircle";
import { XIcon } from "@phosphor-icons/react/dist/csr/X";
import { Banner, Button, Icon, TypingDots, type IconGlyph } from "@polvo/ui";
import { useState } from "react";

import {
  useCheckPluginHealth,
  useRunPluginAction,
  type Plugin,
  type PluginActionResult,
} from "../../api";
import { checkedAgo, PluginIcon, Rich } from "./model";

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Tone = "ok" | "warn" | "bad";
/**
 * What the mark next to the status line says. Two are quiet outlines: `unknown` (never checked)
 * and `off` (switched off and it would not work yet: nothing failed, nothing waits on anyone).
 */
type MarkTone = Tone | "unknown" | "off" | "checking";

const toneOf = (h: PluginHealth): Tone =>
  h.status === "ok" ? "ok" : h.status === "degraded" ? "warn" : "bad";

const MARK_GLYPH: Record<Exclude<MarkTone, "checking">, IconGlyph> = {
  ok: CheckIcon,
  warn: ExclamationMarkIcon,
  bad: XIcon,
  unknown: QuestionIcon,
  off: ExclamationMarkIcon,
};

/**
 * The mark of the status line, in the grammar of an agent's state glyph: an ink check when it
 * works, ink on lime when it half works and wants a look, flame when it does not work. The
 * words next to it always say the same thing.
 */
function StatusMark({ tone }: { tone: MarkTone }) {
  return (
    <span className="plugin-status__mark" data-tone={tone} aria-hidden>
      {tone === "checking" ? null : <Icon icon={MARK_GLYPH[tone]} size={14} />}
    </span>
  );
}

function CheckMark({ state }: { state: PluginHealth["checks"][number]["state"] }) {
  if (state === "ok") return <Icon icon={CheckIcon} size={16} />;
  if (state === "problem") return <Icon icon={WarningCircleIcon} size={16} weight="fill" />;
  return <Icon icon={QuestionIcon} size={16} />;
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
      // A failed try often means the status above is out of date, and a button may change the
      // settings (Check continue unlocks or switches off Continue chats): look again either way.
      check.mutate(plugin.id);
    } catch {
      setTrying({ action: a.id, result: "lost" });
    }
  };

  if (!health) {
    return (
      <div className="plugin-status" data-tone="unknown">
        <p className="plugin-status__line">
          <StatusMark tone="unknown" /> Not checked yet.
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
  // Calls into it that failed lately (the kernel's failure ledger), once they add up to degraded.
  const failures = plugin.status.failures;
  const failing =
    failures && (plugin.status.state === "degraded" || failures.degradedSince)
      ? `${failures.count === 1 ? "1 call" : `${failures.count} calls`} into it failed lately. The last one: ${failures.lastError}`
      : undefined;
  const lines = checking
    ? []
    : on
      ? [health.fix, failing]
      : [health.message, tone === "ok" ? undefined : health.fix];

  // Switched off, nothing has failed and nothing waits on anyone: the mark stays quiet.
  const mark: MarkTone = checking ? "checking" : on || tone === "ok" ? tone : "off";

  return (
    <div className="plugin-status" data-tone={mark} aria-busy={checking}>
      <p className="plugin-status__line">
        <StatusMark tone={mark} />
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
                <CheckMark state={c.state} />
              )}
              <span className="plugin-status__check-label">{c.label}</span>
              {checking ? null : (
                <span className="plugin-status__check-note">
                  <span className="polvo-sr-only">{STATE_WORD[c.state]}. </span>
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

/**
 * What came back from the plugin's own test, or what to do about it. The plugin answers under
 * its own icon. A plugin is not an agent, so it has no face.
 */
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
        <span className="plugin-try__who" aria-hidden>
          <PluginIcon id={plugin.id} icon={plugin.icon} />
        </span>
        <div className="plugin-try__said">
          <p className="plugin-try__bubble">
            <TypingDots label="" />
          </p>
          <p className="plugin-try__caption">{action?.help ?? "Trying it…"}</p>
        </div>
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
        <span className="plugin-try__who" aria-hidden>
          <PluginIcon id={plugin.id} icon={plugin.icon} />
        </span>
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
