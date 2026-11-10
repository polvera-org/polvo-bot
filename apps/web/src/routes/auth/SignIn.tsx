import { Button, Card, CardBody, Input } from "@polvo/ui";
import { useState, type FormEvent } from "react";

import { useSignIn } from "../../api";

/** Route `/sign-in`. Works, plainly; `ui-onboarding` designs it. */
export function SignIn() {
  const signIn = useSignIn();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    signIn.mutate({ email, password });
  }

  return (
    <main className="auth">
      <div className="auth__head">
        <h1 className="auth__title">Welcome back</h1>
        <p className="auth__subtitle">Sign in to see your agents.</p>
      </div>
      <Card className="auth-card">
        <CardBody>
          <form className="stack" onSubmit={submit} noValidate>
            <Input
              label="Email"
              type="email"
              autoComplete="username"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
            <Input
              label="Password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              error={signIn.isError ? "That didn't work. Check both and try again." : undefined}
            />
            <Button
              type="submit"
              variant="primary"
              className="auth__submit"
              loading={signIn.isPending}
            >
              Sign in
            </Button>
          </form>
        </CardBody>
      </Card>
    </main>
  );
}
