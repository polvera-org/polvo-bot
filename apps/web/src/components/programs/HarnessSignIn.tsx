import { ArrowSquareOutIcon } from "@phosphor-icons/react/dist/csr/ArrowSquareOut";
import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { SignInIcon } from "@phosphor-icons/react/dist/csr/SignIn";
import { Banner, Button, FormStack, Icon, Input, TypingDots, useToast } from "@polvo/ui";
import { useEffect, useRef, useState, type FormEvent } from "react";

import {
  ApiError,
  pluginIssues,
  useHarnessInstall,
  useHarnessSignIn,
  useHarnessSignInActions,
  useInvalidateSpace,
  type HarnessSignIn as SignIn,
  type Plugin,
} from "../../api";
import { CopyLine, copyText } from "../CopyLine";
import "./programs.css";

/** The account a CLI signs in with, by plugin: "Log in with your Claude account". */
const ACCOUNT: Record<string, string> = { claude: "Claude", codex: "ChatGPT", antigravity: "Google" };

/** Only an https link is ever opened or shown as one (the server checked it is the vendor's page). */
function safeLink(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).protocol === "https:" ? url : null;
  } catch {
    return null;
  }
}

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/** The sign-in status of a harness plugin, or null where it has none. */
export function useSignInFor(plugin: Plugin): SignIn | null {
  const q = useHarnessSignIn(plugin.id, plugin.provides.includes("harness"));
  return q.data ?? null;
}

/**
 * "Log in with your Claude account": the server runs the CLI's own sign-in and shows its link
 * here; the owner signs in on Claude's page and pastes back the code it shows; the token lands in
 * the plugin's token field, as a pasted one would. The tab for Claude's page opens in the click
 * itself (a browser blocks one opened later), blank and with no opener until the server has the
 * link. Where the server cannot do this it says why, and the token field stays the way in.
 *
 * Codex and Antigravity sign in the same way, with two differences the server says (`slot` null):
 * the sign-in is kept on the server as a login file, so the page shows "Signed in" with a way to
 * sign out instead of a saved token; and the link is opened by hand, because the owner first
 * needs what is shown here (Codex: a one-time code to type on the page that opens; Antigravity:
 * nothing, it gives a code to paste back).
 */
export function HarnessSignIn({ plugin, signIn: s }: { plugin: Plugin; signIn: SignIn }) {
  const { start, send, cancel, signOut } = useHarnessSignInActions(plugin.id);
  const invalidate = useInvalidateSpace();
  const { toast } = useToast();
  const tab = useRef<Window | null>(null);
  const opened = useRef<string | null>(null);
  const account = ACCOUNT[plugin.id] ?? s.name;
  const session = s.session;
  const state = session?.state;
  const link = state === "waiting" ? safeLink(session?.url) : null;
  /** A sign-in the server keeps as a login file, not a token in a field. */
  const kept = s.slot === null;
  const saved = kept ? s.signedIn === true : plugin.state.secretsSet.includes(s.slot ?? "");

  // The tab opened in the click goes to Claude's page once the server has the link.
  useEffect(() => {
    if (!link || !session || opened.current === session.id) return;
    opened.current = session.id;
    const t = tab.current;
    tab.current = null;
    if (t && !t.closed) t.location.replace(link);
  }, [link, session]);

  // A sign-in that ended without a link never navigates the blank tab: close it.
  useEffect(() => {
    if (state && state !== "starting" && state !== "waiting" && tab.current) {
      tab.current.close();
      tab.current = null;
    }
  }, [state]);

  // Signed in: the token field shows Saved and the plugin's check runs again.
  const was = useRef(state);
  useEffect(() => {
    if (was.current && was.current !== "signed_in" && state === "signed_in")
      void invalidate("plugins");
    was.current = state;
  }, [state, invalidate]);

  const leave = () =>
    signOut.mutate(undefined, {
      onSuccess: () => {
        toast({ title: `Signed out of ${account}`, description: `${s.name} asks you to sign in again before its next run.` });
        void invalidate("plugins");
      },
      onError: (err) =>
        toast({
          title: err instanceof ApiError ? err.message : "Couldn't sign out.",
          description: "Nothing changed.",
          variant: "danger",
        }),
    });
  const signedInLine = (
    <p className="harness-sign-in__line">Signed in with your {account} account.</p>
  );
  const signOutButton = (
    <Button variant="ghost" onClick={leave} loading={signOut.isPending}>
      Sign out
    </Button>
  );

  // Not on this server: say why, unless a token is saved already. A kept sign-in can still be
  // removed from here.
  if (!s.available) {
    if (kept && saved)
      return (
        <div className="harness-sign-in">
          {signedInLine}
          <div>{signOutButton}</div>
        </div>
      );
    // A pasted key is a sign-in too: nothing to explain then.
    return saved || plugin.state.secretsSet.length > 0 || !s.reason ? null : (
      <p className="harness-sign-in__sub">{s.reason}</p>
    );
  }
  if (!s.installed && !(kept && saved))
    return <InstallFirst plugin={plugin} signIn={s} account={account} />;

  const begin = () => {
    // Opened now, in the click, or the browser blocks it. No opener: Claude's page cannot reach
    // back into this one. It stays blank until the link is known. Not for a kept sign-in: the
    // owner reads the code shown here first, then opens the page.
    if (!kept) {
      const t = window.open("", "_blank");
      if (t) t.opener = null;
      tab.current = t;
    }
    start.mutate(undefined, {
      onError: (err) => {
        tab.current?.close();
        tab.current = null;
        toast({
          title: err instanceof ApiError ? err.message : "Couldn't start the sign-in.",
          variant: "danger",
        });
      },
    });
  };
  const stop = () => {
    if (session) cancel.mutate(session.id);
  };

  if (state === "starting" || (start.isPending && !session))
    return (
      <div className="harness-sign-in" aria-live="polite">
        <p className="harness-sign-in__sub" role="status">
          <TypingDots label="" /> Getting a sign-in link from {s.name}.
        </p>
        {session ? (
          <div>
            <Button size="sm" variant="ghost" onClick={stop} loading={cancel.isPending}>
              Cancel
            </Button>
          </div>
        ) : null}
      </div>
    );

  if (state === "waiting" && session)
    return (
      <CodeStep
        key={session.id}
        account={account}
        link={link}
        code={session.code}
        paste={session.paste}
        opened={!kept}
        expiresAt={session.expiresAt}
        sending={send.isPending}
        cancelling={cancel.isPending}
        onCancel={stop}
        onSend={(code, onError) =>
          send.mutate({ sessionId: session.id, code }, { onError: (err) => onError(err) })
        }
      />
    );

  if (state === "checking")
    return (
      <div className="harness-sign-in" aria-live="polite">
        <p className="harness-sign-in__sub" role="status">
          <TypingDots label="" /> Checking the code with {account}.
        </p>
      </div>
    );

  if (state === "signed_in" && !kept)
    return (
      <div className="harness-sign-in" aria-live="polite">
        <Banner tone="success" title="Signed in">
          polvo saved a token for {s.name}. It is used from now on and never shown again.
        </Banner>
      </div>
    );

  if (state === "failed" || state === "expired")
    return (
      <div className="harness-sign-in" aria-live="polite">
        <Banner
          tone={state === "failed" ? "danger" : "warning"}
          title={
            state === "failed" ? "The sign-in did not finish." : "The sign-in ran out of time."
          }
          action={
            <Button size="sm" onClick={begin} loading={start.isPending}>
              Start again
            </Button>
          }
        >
          {(state === "failed" && session?.error) ||
            "Nothing was saved. Start again to get a new link."}
        </Banner>
        {kept && saved ? (
          <>
            <p className="harness-sign-in__sub">The earlier {account} sign-in is still in use.</p>
            <div>{signOutButton}</div>
          </>
        ) : null}
      </div>
    );

  // A kept sign-in: said in words, with the two things to do about it.
  if (kept && saved)
    return (
      <div className="harness-sign-in" aria-live="polite">
        {signedInLine}
        <p className="harness-sign-in__sub">
          polvo keeps the sign-in on this server for {s.name} and never shows it. Agents in this
          space use it.
        </p>
        <div className="harness-sign-in__actions">
          <Button leadingIcon={<Icon icon={SignInIcon} />} onClick={begin} loading={start.isPending}>
            Log in again
          </Button>
          {signOutButton}
        </div>
      </div>
    );

  // Nothing running, or the last one was cancelled.
  return (
    <div className="harness-sign-in">
      <p className="harness-sign-in__sub">
        {saved
          ? "A token is saved. Log in again to replace it with a new one."
          : kept
            ? `Sign in with the ${account} account your agents should use. polvo keeps the sign-in on this server for ${s.name} and never shows it.`
            : `Sign in with the ${account} account your agents should use. polvo saves a token for ${s.name} and never shows it.`}
      </p>
      <div>
        <Button
          variant={saved ? "secondary" : "primary"}
          leadingIcon={<Icon icon={SignInIcon} />}
          onClick={begin}
          loading={start.isPending}
        >
          Log in with your {account} account
        </Button>
      </div>
    </div>
  );
}

/**
 * The CLI is not on this server yet: the sign-in runs it, so it is installed first, with the
 * Install button under "Is it working?". Once it is there, the sign-in is asked again.
 */
function InstallFirst({
  plugin,
  signIn: s,
  account,
}: {
  plugin: Plugin;
  signIn: SignIn;
  account: string;
}) {
  const install = useHarnessInstall(plugin.id);
  const invalidate = useInvalidateSpace();
  const installed = install.data?.installed ?? null;
  useEffect(() => {
    if (installed) void invalidate("harness-sign-in", plugin.id);
  }, [installed, invalidate, plugin.id]);
  return (
    <p className="harness-sign-in__sub">
      {install.data?.state === "installing"
        ? `${s.name} is being installed. You can log in with your ${account} account once it is done.`
        : `To log in with your ${account} account, install ${s.name} on this server first, under "Is it working?".`}
    </p>
  );
}

/** What is pasted back, by account: Claude's page shows a code, Google's lands on an address too. */
const PASTE: Record<string, { label: string; placeholder: string; missing: string }> = {
  Google: {
    label: "Code or address from the Google page",
    placeholder: "Paste the authorization code, or the full address of the page you land on",
    missing: "Paste the authorization code, or the full address of the page Google sent you to.",
  },
};

/**
 * The link to the vendor's page, to open or copy; the one-time code to type there, when the CLI
 * shows one; and the field for a code the page gives back, only when the CLI takes one.
 */
function CodeStep({
  account,
  link,
  code: oneTime,
  paste,
  opened,
  expiresAt,
  sending,
  cancelling,
  onCancel,
  onSend,
}: {
  account: string;
  link: string | null;
  /** A one-time code to type on the page (Codex); null when there is none. */
  code: string | null;
  /** Whether a code is pasted back here. */
  paste: boolean;
  /** Whether the page was opened in the click (a token sign-in). */
  opened: boolean;
  expiresAt: string;
  sending: boolean;
  cancelling: boolean;
  onCancel: () => void;
  onSend: (code: string, onError: (err: unknown) => void) => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const words = PASTE[account] ?? {
    label: `Code from the ${account} page`,
    placeholder: "Paste the code here",
    missing: `Paste the code from the ${account} page.`,
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) {
      setError(words.missing);
      return;
    }
    setError(null);
    onSend(code.trim(), (err) =>
      setError(
        pluginIssues(err).code ??
          (err instanceof ApiError ? err.message : "Couldn't send the code. Try again."),
      ),
    );
  };
  return (
    <div className="harness-sign-in" aria-live="polite">
      <p className="harness-sign-in__line">
        {paste
          ? `Sign in on the ${account} page, then paste the code it shows you.`
          : oneTime
            ? `Sign in on the ${account} page with the code below.`
            : `Sign in on the ${account} page.`}
      </p>
      {oneTime ? <OneTimeCode code={oneTime} account={account} /> : null}
      {link ? (
        <div className="harness-sign-in__link">
          <p className="harness-sign-in__sub">
            {opened
              ? "The page opened in a new tab. If it did not, open it here or copy the link."
              : "Open the page in a new tab, or copy the link to open it on another device."}
          </p>
          <CopyLine text={link} label={`Link to sign in to ${account}`} copyLabel="Copy link" />
          <div>
            <Button
              size="sm"
              variant={opened ? "secondary" : "primary"}
              leadingIcon={<Icon icon={ArrowSquareOutIcon} />}
              onClick={() => window.open(link, "_blank", "noopener,noreferrer")}
            >
              Open the {account} page
            </Button>
          </div>
        </div>
      ) : null}
      {paste ? (
        <FormStack className="harness-sign-in__code" onSubmit={submit}>
          <Input
            label={words.label}
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            placeholder={words.placeholder}
            value={code}
            error={error ?? undefined}
            onChange={(e) => {
              setCode(e.target.value);
              if (error) setError(null);
            }}
          />
          <div className="harness-sign-in__actions">
            <Button type="submit" variant="primary" loading={sending}>
              Submit
            </Button>
            <Button variant="ghost" onClick={onCancel} loading={cancelling}>
              Cancel
            </Button>
          </div>
        </FormStack>
      ) : (
        <>
          <p className="harness-sign-in__sub" role="status">
            <TypingDots label="" /> Waiting for you to finish on the {account} page. Nothing is
            pasted back here.
          </p>
          <div>
            <Button variant="ghost" onClick={onCancel} loading={cancelling}>
              Cancel
            </Button>
          </div>
        </>
      )}
      <p className="harness-sign-in__sub">
        {oneTime ? "The code works" : "The link works"} until {timeOf(expiresAt)}.
      </p>
    </div>
  );
}

/** The one-time code, large enough to read across to another screen, with Copy beside it. */
function OneTimeCode({ code, account }: { code: string; account: string }) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);
  const copy = () =>
    void copyText(code).then((ok) => {
      if (ok) setCopied(true);
      else toast({ title: "Couldn't copy. Select the code instead." });
    });
  return (
    <div className="harness-sign-in__code-step">
      <p className="harness-sign-in__sub">Enter this code on the page that opens.</p>
      <div
        className="harness-sign-in__one-time"
        role="group"
        aria-label={`One-time code for ${account}`}
      >
        <code className="harness-sign-in__one-time-text">{code}</code>
        <Button size="sm" leadingIcon={<Icon icon={copied ? CheckIcon : CopyIcon} />} onClick={copy}>
          {copied ? "Copied" : "Copy code"}
        </Button>
        <span className="polvo-sr-only" role="status">
          {copied ? "Copied" : ""}
        </span>
      </div>
    </div>
  );
}
