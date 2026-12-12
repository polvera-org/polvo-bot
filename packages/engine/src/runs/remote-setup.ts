// A computer run's ties to its remotes (agent's computer design 3.4, 4.2): the broker's token, the
// commit author, each checkout's `origin`, and which runs are computer runs.
import type { RunComputer, RunRequest, SpaceRef } from "@polvo/kernel";
import { getCredentialBySlot } from "@polvo/db";
import type { Agent } from "@polvo/db";
// The GitHub plugin's identity row, for the computer run's commit author (design 3.4).
import { getGhIdentity } from "@polvo/db/github";
import { parseGithubRemote } from "@polvo/workspaces";
import type { CheckoutRef } from "@polvo/workspaces";

import { GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT } from "../sessions/actions.js";
import type { Workdir } from "../sessions/workdir.js";
import { childPushGrant } from "../computer/index.js";
import { brokerReposOf, lendBrokerToken } from "./computer.js";
import type { Active, RunCtx, RunOps } from "./ctx.js";

export function createRemoteSetupOps(
  c: RunCtx,
): Pick<RunOps, "issueBrokerToken" | "gitUserOf" | "configureRemotes" | "noteComputer"> {
  const { r, deps, log, computerRuns } = c;
  const { proxy } = r;
  const { workspaces } = deps;
  /** The broker's endpoint, on the tool proxy's listener (design 4.2). */
  const brokerUrl = (): string => new URL(proxy.url()).origin;

  /** The run's broker token (design 4.2), for its folders' GitHub repositories. */
  async function issueBrokerToken(o: {
    a: Pick<Active, "space" | "rt" | "agent">;
    runId: string;
    runDir: string;
    workdir: Workdir;
    extras: Workdir["extras"];
    computer: RunComputer;
    threadId?: string | null;
    ownBranches?: readonly string[];
  }): Promise<{ env: { url: string; tokenFile: string }; close: () => void } | null> {
    const { a, runId, runDir, workdir, extras, computer } = o;
    const broker = r.broker;
    if (!broker) return null;
    const slot = await getCredentialBySlot(a.space, GITHUB_PLUGIN_ID, GITHUB_TOKEN_SLOT).then(
      (c) => c?.id ?? null,
      (err: unknown) => {
        log.warn({ err, runId }, "could not read the space's GitHub credential: the broker lends none");
        return null;
      },
    );
    const child = await childPushGrant({ workspaces, credentials: deps.credentials }, a.space, {
      threadId: o.threadId ?? null,
      folder: workdir.workspace,
      own: o.ownBranches ?? [],
    });
    return lendBrokerToken({
      broker,
      grant: {
        space: a.space,
        runId,
        agentId: a.agent.id,
        computer,
        untrusted: false,
        repos: brokerReposOf([workdir.workspace, ...extras.map((e) => e.workspace)], slot),
        // gh names no repository: the space's GitHub token. Git names the repository in the URL.
        defaultCredentialId: slot,
        child,
        cwd: workdir.path,
      },
      runDir,
      runAs: a.rt.runAs,
      url: brokerUrl(),
    });
  }

  /**
   * Commits as the bot account when one is connected (design 3.4), else as the agent. The email
   * of the agent's fallback is in a reserved domain, so it never reaches anyone.
   */
  async function gitUserOf(
    space: SpaceRef,
    agent: Pick<Agent, "name" | "slug">,
  ): Promise<{ name: string; email: string }> {
    const id = await getGhIdentity(space).catch((err: unknown) => {
      log.warn({ err, spaceId: space.id }, "could not read the GitHub identity: commits are the agent's");
      return null;
    });
    if (id?.login && id.userId)
      return { name: id.login, email: `${id.userId}+${id.login}@users.noreply.github.com` };
    return { name: agent.name, email: `${agent.slug}@agents.polvo.invalid` };
  }

  /**
   * Points each checkout's `origin` at its folder's real remote, as the run user (design 3.4). A
   * folder with no remote is left alone; one that cannot be set is logged, and the run goes on
   * without a working push there.
   */
  async function configureRemotes(
    runId: string,
    workdir: Workdir,
    extras: Workdir["extras"],
  ): Promise<void> {
    const folders: { checkout: CheckoutRef | null; remoteUrl: string | null }[] = [
      { checkout: workdir.checkout, remoteUrl: workdir.workspace?.remoteUrl ?? null },
      ...extras.map((e) => ({ checkout: e.checkout, remoteUrl: e.workspace.remoteUrl })),
    ];
    for (const f of folders) {
      if (!f.checkout || !f.remoteUrl) continue;
      // An ssh remote on GitHub becomes https: only https leaves a computer run.
      const gh = parseGithubRemote(f.remoteUrl);
      const remoteUrl = gh ? `https://github.com/${gh.owner}/${gh.repo}.git` : f.remoteUrl;
      try {
        await workspaces.configureRemote(f.checkout, { remoteUrl });
      } catch (err) {
        log.warn(
          { runId, err },
          "could not point a computer run's checkout at its remote",
        );
      }
    }
  }

  /** The run's computer grants, from its built request: kept on the run and for its children. */
  function noteComputer(a: Active, req: RunRequest): void {
    a.computer = req.computer?.box ? { ...req.computer } : null;
    if (a.scope) a.scope.computer = a.computer;
    if (a.computer) computerRuns.remember(a.run.id, a.computer);
    else computerRuns.forget(a.run.id);
  }

  return { issueBrokerToken, gitUserOf, configureRemotes, noteComputer };
}
