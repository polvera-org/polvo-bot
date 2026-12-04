import { SESSION_DAYS } from "@polvo/shared";
import { Banner, Button, FormStack, Input, usePolvoMotion } from "@polvo/ui";
import { useRef, useState, type FormEvent } from "react";

import { ApiError, errorMessage, useSignIn } from "../../api";
import { CopyLine } from "../../components/CopyLine";
import { Disclosure } from "../../components/Disclosure";
import { PasswordField } from "../../components/PasswordField";
import { AuthFrame, Host, type HostCue, type HostLine } from "./AuthFrame";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Exactly what the owner types on the computer polvo runs on. */
export const RESET_COMMAND = "pnpm polvo reset-password --email you@example.com";

const WELCOME_BACK: HostLine[] = [{ text: "Welcome back." }];
/** Played once, when the page opens: a wave, mouthing the greeting. */
const HELLO: HostCue = { key: "hello", say: "Welcome back.", wave: true };

/**
 * Route `/sign-in`: two fields and a button. There is one owner, so there is nothing to sign up
 * for; a forgotten password is reset on the machine itself (AUTH, out of v1: email reset).
 */
export function SignIn() {
  const signIn = useSignIn();
  const motion = usePolvoMotion();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [tried, setTried] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);

  const emailError = !tried
    ? undefined
    : email.trim() === ""
      ? "Type the email you set polvo up with."
      : !EMAIL.test(email.trim())
        ? "That doesn't look like an email. Try one like sam@example.com."
        : undefined;
  const passwordError = tried && password === "" ? "Type your password." : undefined;

  function submit(e: FormEvent) {
    e.preventDefault();
    setTried(true);
    if (email.trim() === "" || !EMAIL.test(email.trim()) || password === "") {
      requestAnimationFrame(() =>
        formRef.current?.querySelector<HTMLElement>("[aria-invalid=true]")?.focus(),
      );
      return;
    }
    signIn.mutate({ email: email.trim(), password });
  }

  const wrong = signIn.error instanceof ApiError && signIn.error.status === 401;
  // The server answered with something other than "wrong password" (too many tries, a refused
  // request): say what it said rather than claiming it is down.
  const answered = signIn.error instanceof ApiError && signIn.error.code !== "network_error";

  return (
    <AuthFrame tabTitle="Sign in">
      <div className="auth-step">
        {/* Polvo waves you in, thinks while the server answers, and says so when it didn't work. */}
        <Host
          title={WELCOME_BACK}
          lead={<p>Sign in to see your agents.</p>}
          cue={HELLO}
          expression={
            signIn.isPending
              ? "thinking"
              : signIn.isError
                ? "failed"
                : // with motion off there is no wave to play, so the still pose is the wave
                  motion
                  ? "idle"
                  : "hello"
          }
        />
        <FormStack ref={formRef} className="auth-form" onSubmit={submit} aria-label="Sign in">
          <div className="auth-form__body">
            {signIn.isError ? (
              <Banner
                tone="danger"
                title={
                  wrong
                    ? "That email and password don't match."
                    : answered
                      ? "Couldn't sign you in."
                      : "Couldn't reach polvo."
                }
              >
                {wrong
                  ? "Check both and try again. Capital letters count."
                  : errorMessage(
                      signIn.error,
                      "The server didn't answer. Check that it is running, then try again.",
                    )}
              </Banner>
            ) : null}
            <Input
              label="Email"
              type="email"
              inputMode="email"
              autoComplete="username"
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              maxLength={200}
              error={emailError}
            />
            <PasswordField
              label="Password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              maxLength={200}
              error={passwordError}
            />
          </div>
          <div className="auth-actions auth-actions--single">
            <Button
              type="submit"
              variant="sky"
              size="lg"
              className="auth-actions__wide"
              loading={signIn.isPending}
            >
              Sign in
            </Button>
          </div>
          <p className="auth-note">
            You'll stay signed in on this device for {SESSION_DAYS} days, or until you sign out.
          </p>
        </FormStack>
        <Disclosure summary="Forgot your password?" className="auth-forgot">
          <div className="auth-forgot__body">
            <p className="auth-note auth-note--start">
              polvo can't email you a new one: your account lives on the computer polvo runs on. On
              that computer, open a terminal in the polvo folder and run this, with your own email:
            </p>
            <CopyLine text={RESET_COMMAND} label="Command to reset your password" />
            <p className="auth-note auth-note--start">
              It asks for a new password, then signs every device out. Come back here and sign in
              with the new one.
            </p>
          </div>
        </Disclosure>
      </div>
    </AuthFrame>
  );
}
