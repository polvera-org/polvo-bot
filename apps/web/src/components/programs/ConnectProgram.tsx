import { ArrowClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowClockwise";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { Banner, Button, FormStack, Icon, Input, useToast } from "@polvo/ui";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import {
  ApiError,
  pluginIssues,
  useCheckPluginHealth,
  useHarnessInstall,
  useHarnessSignIn,
  useInvalidateSpace,
  usePlugins,
  useUpdatePlugin,
  type Plugin,
} from "../../api";
import { Rich } from "../../routes/plugins/model";
import { Disclosure } from "../Disclosure";
import { HarnessInstall } from "./HarnessInstall";
import { HarnessSignIn } from "./HarnessSignIn";
import { programStatus } from "./usePrograms";
import "./programs.css";

/** The account a program signs in with: "Log in with your Claude account". */
const ACCOUNT: Record<string, string> = { claude: "Claude", codex: "ChatGPT", antigravity: "Google" };

/**
 * Connecting one program the agents think with: install it, then sign it in, one thing at a
 * time, in order. Setup's Connect step and Settings > AI connection draw this same piece. It
 * arranges what the plugin page already has (`HarnessInstall`, `HarnessSignIn`) and draws no
 * face: a key may be pasted here, so it is words, fields and buttons only.
 *
 * Where the server cannot install or sign in (the owner installs the program by hand, as on a
 * development machine) it says what to do in one line, the program's own check, with Check again.
 * It never installs or signs in without a click. It reads the server each time it opens and when
 * the tab comes back into view, so a program made ready in another tab shows here.
 */
export function ConnectProgram({
  pluginId,
  onReady,
}: {
  /** A program plugin's id: "claude". */
  pluginId: string;
  /** Called once the program is ready (also when it already is). */
  onReady?: () => void;
}): ReactNode {
  const plugins = usePlugins();
  const plugin = plugins.data?.find((p) => p.id === pluginId);
  const install = useHarnessInstall(pluginId, plugin !== undefined);
  const signIn = useHarnessSignIn(pluginId, plugin !== undefined);
  const invalidate = useInvalidateSpace();

  // Back in view: another tab or device may have installed or signed in.
  useEffect(() => {
    const look = () => {
      if (document.visibilityState !== "visible") return;
      void invalidate("plugins");
      void invalidate("harness-install", pluginId);
      void invalidate("harness-sign-in", pluginId);
    };
    window.addEventListener("focus", look);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener("focus", look);
      document.removeEventListener("visibilitychange", look);
    };
  }, [invalidate, pluginId]);

  const status = plugin ? programStatus(plugin) : null;
  const told = useRef(false);
  useEffect(() => {
    if (status !== "ready" || told.current) return;
    told.current = true;
    onReady?.();
  }, [status, onReady]);

  if (plugins.isPending) return <p className="connect__sub">Looking at this server…</p>;
  if (plugins.isError)
    return (
      <Banner
        tone="danger"
        title="Couldn't reach polvo."
        action={
          <Button size="sm" onClick={() => void plugins.refetch()}>
            Try again
          </Button>
        }
      />
    );
  if (!plugin) return null;

  return (
    <section className="connect" aria-label={`Connect ${plugin.name}`}>
      <Steps
        plugin={plugin}
        ready={status === "ready"}
        install={install.data}
        installPending={install.isPending}
        signIn={signIn.data}
        signInPending={signIn.isPending}
      />
      {status !== "ready" ? <Footer plugin={plugin} slot={signIn.data?.slot ?? null} /> : null}
    </section>
  );
}

function Steps({
  plugin,
  ready,
  install,
  installPending,
  signIn,
  signInPending,
}: {
  plugin: Plugin;
  ready: boolean;
  install: ReturnType<typeof useHarnessInstall>["data"];
  installPending: boolean;
  signIn: ReturnType<typeof useHarnessSignIn>["data"];
  signInPending: boolean;
}) {
  const update = useUpdatePlugin();
  const { toast } = useToast();
  const account = ACCOUNT[plugin.id] ?? plugin.name;

  if (ready)
    return (
      <p className="connect__done" role="status">
        <Icon icon={CheckIcon} size={16} /> {plugin.name} is ready. Your agents can think with it.
      </p>
    );

  if (!plugin.state.enabled)
    return (
      <div className="connect__alone">
        <p className="connect__line">{plugin.name} is switched off in this space.</p>
        <div>
          <Button
            variant="primary"
            loading={update.isPending}
            onClick={() =>
              update.mutate(
                { id: plugin.id, patch: { enabled: true } },
                {
                  onError: (err) =>
                    toast({
                      title: err instanceof ApiError ? err.message : `Couldn't switch ${plugin.name} on.`,
                      description: "Nothing changed.",
                      variant: "danger",
                    }),
                },
              )
            }
          >
            Switch {plugin.name} on
          </Button>
        </div>
      </div>
    );

  if (installPending || signInPending) return <p className="connect__sub">Looking at this server…</p>;

  const serverInstalls = install?.managed === true;
  const serverSignsIn = signIn?.available === true;
  // Nothing the server can do here: the program's own check says what to do, by hand.
  if (!serverInstalls && !serverSignsIn) {
    const health = plugin.status.health;
    return (
      <div className="connect__alone">
        <p className="connect__line">{health?.message ?? `${plugin.name} is not ready yet.`}</p>
        {health?.fix ? (
          <p className="connect__sub">
            <Rich text={health.fix} />
          </p>
        ) : null}
        {signIn?.reason ? <p className="connect__sub">{signIn.reason}</p> : null}
      </div>
    );
  }

  const installed = !serverInstalls || (install?.installed ?? null) !== null;
  const installing = install?.state === "installing";
  const installFailed = install?.state === "failed";
  const installDone = installed && !installing && !installFailed;
  return (
    <ol className="connect__steps">
      {serverInstalls ? (
        <li className="connect__step" data-done={installDone || undefined}>
          <p className="connect__line">Install {install?.name ?? plugin.name}.</p>
          {installDone ? (
            <p className="connect__sub connect__sub--done">
              <Icon icon={CheckIcon} size={14} /> Installed
            </p>
          ) : (
            <>
              {install?.state === "idle" ? (
                <p className="connect__sub">
                  polvo downloads it from its maker and keeps it on this server.
                </p>
              ) : null}
              <HarnessInstall plugin={plugin} step />
            </>
          )}
        </li>
      ) : null}
      <li className="connect__step" data-waiting={!installDone || undefined}>
        <p className="connect__line">Log in with your {account} account.</p>
        {!installDone ? (
          <p className="connect__sub">Once it is installed.</p>
        ) : signIn && serverSignsIn ? (
          <HarnessSignIn plugin={plugin} signIn={signIn} />
        ) : (
          <p className="connect__sub">
            {signIn?.reason ?? `Sign ${plugin.name} in on this server, or paste a key below.`}
          </p>
        )}
      </li>
    </ol>
  );
}

/** Check again, and the other way in: a key pasted by hand. */
function Footer({ plugin, slot }: { plugin: Plugin; slot: string | null }) {
  const check = useCheckPluginHealth();
  const invalidate = useInvalidateSpace();
  const { toast } = useToast();
  // The field a pasted key goes to: the sign-in's own, else the plugin's first secret.
  const field =
    plugin.settings.fields.find((f) => f.kind === "secret" && f.key === slot) ??
    plugin.settings.fields.find((f) => f.kind === "secret");
  const again = () =>
    check.mutate(plugin.id, {
      onSuccess: () => {
        void invalidate("harness-install", plugin.id);
        void invalidate("harness-sign-in", plugin.id);
      },
      onError: () => toast({ title: "Couldn't check. Try again.", variant: "danger" }),
    });
  return (
    <div className="connect__footer">
      <div>
        <Button
          variant="ghost"
          size="sm"
          leadingIcon={<Icon icon={ArrowClockwiseIcon} size={16} />}
          loading={check.isPending}
          onClick={again}
        >
          Check again
        </Button>
      </div>
      {field && plugin.state.enabled ? (
        <Disclosure summary="Paste a key instead">
          <PasteKey plugin={plugin} fieldKey={field.key} label={field.label} help={field.help} />
        </Disclosure>
      ) : null}
    </div>
  );
}

/** A key typed here goes where the plugin page's field sends it, and is never shown again. */
function PasteKey({
  plugin,
  fieldKey,
  label,
  help,
}: {
  plugin: Plugin;
  fieldKey: string;
  label: string;
  help?: string | undefined;
}) {
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const update = useUpdatePlugin();
  const { toast } = useToast();
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const key = value.trim();
    if (!key) {
      setError("Paste the key first.");
      return;
    }
    setError(null);
    update.mutate(
      { id: plugin.id, patch: { secrets: { [fieldKey]: key } } },
      {
        onSuccess: (dto) => {
          setValue("");
          toast({
            title: "Key saved",
            description: dto.status.health?.message,
            variant: "success",
          });
        },
        onError: (err) =>
          setError(
            pluginIssues(err)[fieldKey] ??
              (err instanceof ApiError ? err.message : "Couldn't save the key. Try again."),
          ),
      },
    );
  };
  return (
    <FormStack className="connect__key" onSubmit={submit}>
      <Input
        type="password"
        label={label}
        hint={help ? <Rich text={help} /> : undefined}
        autoComplete="off"
        spellCheck={false}
        autoCapitalize="off"
        value={value}
        error={error ?? undefined}
        onChange={(e) => {
          setValue(e.target.value);
          if (error) setError(null);
        }}
      />
      <div>
        <Button type="submit" variant="primary" loading={update.isPending}>
          Save key
        </Button>
      </div>
    </FormStack>
  );
}
