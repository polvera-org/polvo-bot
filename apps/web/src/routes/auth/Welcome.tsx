import { Button, Card, CardBody, Input } from "@polvo/ui";
import { useState, type FormEvent } from "react";

import { useRunSetup } from "../../api";

/**
 * Route `/welcome`: first run on a fresh install. This stand-in asks only for what the server
 * needs to create the owner and a first space; `ui-onboarding` designs the real flow (harness
 * check, first agent). Data: `useSetupStatus`, `useRunSetup`.
 */
export function Welcome() {
  const setup = useRunSetup();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [spaceName, setSpaceName] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    setup.mutate({ name, email, password, spaceName: spaceName.trim() || "Home" });
  }

  return (
    <main className="auth">
      <div className="auth__head">
        <h1 className="auth__title">Welcome to polvo</h1>
        <p className="auth__subtitle">A minute of setup, then you meet your first agent.</p>
      </div>
      <Card className="auth-card">
        <CardBody>
          <form className="stack" onSubmit={submit} noValidate>
            <Input label="Your name" value={name} onChange={(e) => setName(e.target.value)} />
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
              autoComplete="new-password"
              hint="At least 8 characters."
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
            <Input
              label="Name your space"
              hint="A space is one team of agents. You can add more later."
              placeholder="Home"
              value={spaceName}
              onChange={(e) => setSpaceName(e.target.value)}
              error={setup.isError ? "Check the fields above and try again." : undefined}
            />
            <Button
              type="submit"
              variant="primary"
              className="auth__submit"
              loading={setup.isPending}
            >
              Get started
            </Button>
          </form>
        </CardBody>
      </Card>
    </main>
  );
}
