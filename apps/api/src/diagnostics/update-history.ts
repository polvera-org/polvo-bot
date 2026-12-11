// A private journal of API boots and terminal jobs reported by the update helper.
import {
  appendFileSync,
  closeSync,
  constants,
  fstatSync,
  openSync,
  readSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import type { Redactor } from "@polvo/kernel";
import type { UpdateStatusDto } from "@polvo/shared";

import { privateOpsDir, readJsonLines } from "./log-store.js";

const HISTORY_LIMIT = 100;
const PRIVATE_APPEND =
  constants.O_RDWR | constants.O_CREAT | constants.O_APPEND | constants.O_NOFOLLOW;
const PRIVATE_REWRITE =
  constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW;

interface Boot {
  kind: "boot";
  version: string;
  build: string | null;
  at: string;
}

type Update = Omit<
  UpdateStatusDto,
  "schema" | "kind" | "state" | "step" | "backup" | "log" | "updatedAt"
> & {
  kind: "update";
  updateKind: UpdateStatusDto["kind"];
  state: Exclude<UpdateStatusDto["state"], "running">;
};
type Entry = Boot | Update;

export interface UpdateHistory {
  read(): Entry[];
  recordBoot(boot: Omit<Boot, "kind">): void;
  recordStatus(status: UpdateStatusDto | null): void;
}

export function createUpdateHistory(dataDir: string, redactor?: Redactor): UpdateHistory {
  const file = join(privateOpsDir(dataDir), "update-history.jsonl");
  const read = () =>
    readJsonLines(file)
      .filter(
        (row): row is Entry =>
          row !== null &&
          typeof row === "object" &&
          "kind" in row &&
          (row.kind === "boot" || row.kind === "update"),
      )
      .slice(-HISTORY_LIMIT);
  const append = (entry: Entry, previous: Entry[]) => {
    const line = JSON.stringify(entry) + "\n";
    if (previous.length < HISTORY_LIMIT) {
      const fd = openSync(file, PRIVATE_APPEND, 0o600);
      try {
        const size = fstatSync(fd).size;
        const tail = Buffer.alloc(1);
        if (!size || (readSync(fd, tail, 0, 1, size - 1) === 1 && tail[0] === 10)) {
          appendFileSync(fd, line);
          return;
        }
      } finally {
        closeSync(fd);
      }
    }
    const tmp = file + ".tmp";
    const latest = previous
      .slice(-(HISTORY_LIMIT - 1))
      .map((row) => JSON.stringify(row) + "\n")
      .join("");
    const fd = openSync(tmp, PRIVATE_REWRITE, 0o600);
    try {
      writeFileSync(fd, latest + line);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  };
  return {
    read,
    recordBoot(boot) {
      append({ kind: "boot", ...boot }, read());
    },
    recordStatus(status) {
      if (!status || status.state === "running") return;
      const {
        id,
        kind: updateKind,
        state,
        from,
        to,
        branch,
        sha,
        verified,
        exitCode,
        startedAt,
        finishedAt,
      } = status;
      const previous = read();
      if (
        previous.some(
          (row) =>
            row.kind === "update" &&
            row.id === id &&
            row.state === state &&
            row.finishedAt === finishedAt,
        )
      )
        return;
      const message =
        status.message === null ? null : (redactor?.redact(status.message) ?? status.message);
      append(
        {
          kind: "update",
          id,
          updateKind,
          state,
          from,
          to,
          branch,
          sha,
          verified,
          message,
          exitCode,
          startedAt,
          finishedAt,
        },
        previous,
      );
    },
  };
}
