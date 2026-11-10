import {
  credentialCreateInput,
  credentialUpdateInput,
  workspaceCreateInput,
  workspacePatchInput,
} from "@polvo/shared";

import { parse, route } from "../http";
import { strip, T, type AgentRow, type CredentialRow, type WorkspaceRow } from "../types";
import { byNewest, getInSpace, inSpace, items } from "./util";

/** Workspaces and credentials: the Settings domain. */
export const routes = [
  route("GET", "/workspaces", (ctx) =>
    items(inSpace<WorkspaceRow>(ctx, T.workspaces).sort((a, b) => a.name.localeCompare(b.name))),
  ),

  route(
    "POST",
    "/workspaces",
    (ctx) => {
      const v = parse(workspaceCreateInput, ctx.body);
      const now = ctx.now();
      const row = ctx.db.table<WorkspaceRow>(T.workspaces).insert({
        ...v,
        id: ctx.uuid(),
        spaceId: ctx.space(),
        status: v.source.kind === "clone" ? "cloning" : "ready",
        createdAt: now,
        updatedAt: now,
      });
      if (row.status === "cloning")
        ctx.later(2500, () =>
          ctx.db
            .table<WorkspaceRow>(T.workspaces)
            .update(row.id, { status: "ready", updatedAt: ctx.now() }),
        );
      return strip(row);
    },
    201,
  ),

  route("PATCH", "/workspaces/:id", (ctx) => {
    const ws = getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
    const v = parse(workspacePatchInput, ctx.body);
    return strip(
      ctx.db.table<WorkspaceRow>(T.workspaces).update(ws.id, { ...v, updatedAt: ctx.now() }) ?? ws,
    );
  }),

  route("DELETE", "/workspaces/:id", (ctx) => {
    const ws = getInSpace<WorkspaceRow>(ctx, T.workspaces, ctx.params.id ?? "", "Workspace");
    ctx.db.table<WorkspaceRow>(T.workspaces).remove(ws.id);
    const agents = ctx.db.table<AgentRow>(T.agents);
    for (const a of inSpace<AgentRow>(ctx, T.agents))
      if (a.defaultWorkspaceId === ws.id) agents.update(a.id, { defaultWorkspaceId: null });
    return undefined;
  }),

  route("GET", "/credentials", (ctx) =>
    items(inSpace<CredentialRow>(ctx, T.credentials).sort(byNewest)),
  ),

  route(
    "POST",
    "/credentials",
    (ctx) => {
      // The secret is validated like the real API, then dropped: the mock never keeps it.
      const { secret: _secret, ...v } = parse(credentialCreateInput, ctx.body);
      const now = ctx.now();
      return strip(
        ctx.db.table<CredentialRow>(T.credentials).insert({
          ...v,
          id: ctx.uuid(),
          spaceId: ctx.space(),
          lastUsedAt: null,
          createdAt: now,
          updatedAt: now,
        }),
      );
    },
    201,
  ),

  route("PATCH", "/credentials/:id", (ctx) => {
    const cred = getInSpace<CredentialRow>(ctx, T.credentials, ctx.params.id ?? "", "Credential");
    const { secret: _secret, ...v } = parse(credentialUpdateInput, ctx.body);
    return strip(
      ctx.db.table<CredentialRow>(T.credentials).update(cred.id, { ...v, updatedAt: ctx.now() }) ??
        cred,
    );
  }),

  route("DELETE", "/credentials/:id", (ctx) => {
    const cred = getInSpace<CredentialRow>(ctx, T.credentials, ctx.params.id ?? "", "Credential");
    ctx.db.table<CredentialRow>(T.credentials).remove(cred.id);
    return undefined;
  }),
];
