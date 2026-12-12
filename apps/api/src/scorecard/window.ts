import { githubFullName, isoDate } from "@polvo/shared";
import { z } from "zod";

const DAY_MS = 86_400_000;
const DAYS = z.number().int().min(1).max(90);
const cursorSchema = z.tuple([
  z.literal(1),
  z.string().min(1).max(128),
  z.string().min(1).max(128),
  DAYS,
  isoDate,
  isoDate,
  githubFullName,
  z.number().int().positive().max(2_147_483_647),
]);

export interface ScorecardInput {
  days?: number;
  cursor?: string;
}
interface RowKey {
  mergedAt: string;
  repo: string;
  number: number;
}
interface Window {
  from: string;
  to: string;
  days: number;
  after: RowKey | null;
}

export class InvalidScorecardWindow extends Error {}

export function windowOf(
  spaceId: string,
  agentId: string,
  input: ScorecardInput,
  now: number,
): Window {
  const { cursor } = input;
  let days = input.days ?? 30;
  let to = new Date(now).toISOString();
  let after: RowKey | null = null;
  if (cursor !== undefined) {
    try {
      if (cursor.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(cursor))
        throw new Error("Invalid encoding");
      const decoded = Buffer.from(cursor, "base64url");
      if (decoded.toString("base64url") !== cursor) throw new Error("Invalid encoding");
      const [, space, agent, period, end, mergedAt, repo, number] = cursorSchema.parse(
        JSON.parse(decoded.toString("utf8")),
      );
      if (
        space !== spaceId ||
        agent !== agentId ||
        (input.days !== undefined && period !== input.days) ||
        Date.parse(end) > now ||
        Date.parse(mergedAt) >= Date.parse(end) ||
        Date.parse(mergedAt) < Date.parse(end) - period * DAY_MS
      )
        throw new Error("Invalid cursor scope or dates");
      days = period;
      to = end;
      after = { mergedAt, repo, number };
    } catch {
      throw new InvalidScorecardWindow("Invalid scorecard cursor.");
    }
  }
  if (!DAYS.safeParse(days).success)
    throw new InvalidScorecardWindow("Choose a period from 1 to 90 days.");
  return { from: new Date(Date.parse(to) - days * DAY_MS).toISOString(), to, days, after };
}

export function cursorOf(spaceId: string, agentId: string, window: Window, row: RowKey): string {
  return Buffer.from(
    JSON.stringify([
      1,
      spaceId,
      agentId,
      window.days,
      window.to,
      row.mergedAt,
      row.repo,
      row.number,
    ]),
  ).toString("base64url");
}

export function compareRows(a: RowKey, b: RowKey): number {
  return (
    Date.parse(b.mergedAt) - Date.parse(a.mergedAt) ||
    (a.repo < b.repo ? 1 : a.repo > b.repo ? -1 : b.number - a.number)
  );
}
