import { BookOpenTextIcon } from "@phosphor-icons/react/dist/csr/BookOpenText";
import { FileTextIcon } from "@phosphor-icons/react/dist/csr/FileText";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { ImageIcon } from "@phosphor-icons/react/dist/csr/Image";
import { ImagesIcon } from "@phosphor-icons/react/dist/csr/Images";
import { ListChecksIcon } from "@phosphor-icons/react/dist/csr/ListChecks";
import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { SquareSplitHorizontalIcon } from "@phosphor-icons/react/dist/csr/SquareSplitHorizontal";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import { StackIcon } from "@phosphor-icons/react/dist/csr/Stack";
import { TerminalWindowIcon } from "@phosphor-icons/react/dist/csr/TerminalWindow";
import { WrenchIcon } from "@phosphor-icons/react/dist/csr/Wrench";
import type { StepKind } from "@polvo/shared";
import {
  Button,
  CodeBlock,
  Diff,
  DiffCounts,
  FilePath,
  Icon,
  ToolRow,
  ToolRows,
  type IconGlyph,
} from "@polvo/ui";
import { useEffect, useState, type ReactNode } from "react";

import { useRunImage } from "../../api";
import { useOpenBeside } from "../../layout/panes/paneContext";
import { skillTitle } from "../../lib/skills";
import { changeContentId, DEFAULT_FOLDER } from "../folders/changeUrls";
import { Picture } from "./cards";
import { layoutCommand } from "./command";
import { useChatEnv } from "./env";
import type { WorkStep } from "./run";
import {
  changePathOf,
  diffFiles,
  diffTotals,
  foldMeta,
  foldWords,
  imagePathOf,
  liveTime,
  pathOf,
  pictureLabel,
  stepTime,
  type FoldEntry,
  type ImagesEntry,
  type RowEntry,
  type RowState,
  type StepEntry,
} from "./toolRows";
import { plural } from "./words";

import "./tool-calls.css";

/** The clock, once a second, only while a running call's time is on screen. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

const KIND_ICON: Record<StepKind, IconGlyph> = {
  read: FileTextIcon,
  search: MagnifyingGlassIcon,
  terminal: TerminalWindowIcon,
  edit: PencilSimpleIcon,
  web: GlobeIcon,
  skill: BookOpenTextIcon,
  app: PuzzlePieceIcon,
  other: WrenchIcon,
};

/** The kind's icon; planning (TodoWrite) has its own. */
const iconOf = (step: WorkStep): IconGlyph =>
  step.kind === "other" && step.name.toLowerCase() === "todowrite"
    ? ListChecksIcon
    : KIND_ICON[step.kind];

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
/** An input's string as it was sent: what Copy gives. */
const exactField = (step: WorkStep, key: string): string => {
  const v = isRecord(step.input) ? step.input[key] : undefined;
  return typeof v === "string" ? v : "";
};
/** An input's string to show, its outer whitespace dropped. */
const field = (step: WorkStep, key: string): string => exactField(step, key).trim();

/** What was asked for, readable: a string as it is, anything else as JSON, cut at 2,000. */
function printable(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (isRecord(value) && Object.keys(value).length === 0) return "";
  const out = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return out.length > 2000 ? `${out.slice(0, 2000)}\n…` : out;
}

const sinceStart = (step: WorkStep, now: number) =>
  Math.max(0, now - Date.parse(step.startedAt));

/** The fact on the right of a row. */
function rowMeta(step: WorkStep, state: RowState, now: number): ReactNode {
  if (state === "running") return liveTime(sinceStart(step, now));
  if (step.ok === null) return "Stopped";
  if (step.kind === "edit") {
    const totals = diffTotals(step.diff);
    if (totals) return <DiffCounts added={totals.added} removed={totals.removed} />;
  }
  return step.durationMs === null ? undefined : stepTime(step.durationMs);
}

/** A failed call's reason, one line, under its words without a tap. */
function whyOf(step: WorkStep): string | null {
  const first = (step.error ?? "").split("\n").find((l) => l.trim())?.trim();
  if (first) return first.length > 160 ? `${first.slice(0, 159)}…` : first;
  const code = step.output?.exitCode;
  return code === undefined ? null : `Exit ${code}`;
}

/* ---- the pieces details are made of ---- */

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="tool-field">
      <span className="polvo-label">{label}</span>
      <div className="tool-field__value">{children}</div>
    </div>
  );
}

/**
 * The quiet last line: "Exit 0 · 15 min · in polvo-bot · Bash". Bad facts are flame. Each dot
 * stays with the fact before it, so a line that wraps starts with a fact, not a dot.
 */
function Facts({ items }: { items: readonly (readonly [ReactNode, boolean?] | null)[] }) {
  const shown = items.filter((i): i is readonly [ReactNode, boolean?] => i !== null && i[0] !== "");
  if (shown.length === 0) return null;
  return (
    <p className="tool-facts" data-testid="tool-facts">
      {shown.map(([fact, bad], i) => (
        <span key={i}>
          <span className={bad ? "tool-facts__bad" : undefined}>{fact}</span>
          {i < shown.length - 1 ? (
            <span className="tool-facts__sep" aria-hidden="true">
              ·
            </span>
          ) : null}
        </span>
      ))}
    </p>
  );
}

const toolName = (step: WorkStep) => (step.name ? ([<code>{step.name}</code>] as const) : null);

/** How long, as the facts line says it: so far while running, else its time. */
function timeFact(step: WorkStep, state: RowState, now: number) {
  if (state === "running") return [`Running for ${stepTime(sinceStart(step, now))}`] as const;
  return step.durationMs === null ? null : ([stepTime(step.durationMs)] as const);
}

/**
 * A request the host allowed without asking, in full: only on a row of its own (no tool call
 * stands for it). A call's row already shows what the request names (its command, its diff, its
 * file), so there it is one fact (`allowedFact`).
 */
function Allowed({ step }: { step: WorkStep }) {
  return step.allowed === undefined || step.name ? null : (
    <Field label="Allowed without asking">
      <p className="tool-said">{step.allowed}</p>
    </Field>
  );
}

const allowedFact = (step: WorkStep) =>
  step.allowed !== undefined && step.name ? (["Allowed without asking"] as const) : null;

/** The words a harness uses for a non-zero exit: already said by "Exit N" in the facts line. */
const EXIT_WORDS = /^exit(?:ed)?(?: with)?(?: code)? \d+\.?$/i;

function Wrong({ step, skip }: { step: WorkStep; skip?: string | undefined }) {
  if (!step.error || step.error === skip) return null;
  if (step.output?.exitCode !== undefined && EXIT_WORDS.test(step.error.trim())) return null;
  return <CodeBlock label="What went wrong">{step.error}</CodeBlock>;
}

function Progress({ step, state }: { step: WorkStep; state: RowState }) {
  return state === "running" && step.progress ? (
    <Field label="Right now">
      <p className="tool-said">{step.progress}</p>
    </Field>
  ) : null;
}

/* ---- one renderer per kind ---- */

/** A terminal call: the command laid out, the output's tail at its end, then how it ended. */
function TerminalDetails({ step, state, now }: { step: WorkStep; state: RowState; now: number }) {
  const env = useChatEnv();
  const command = field(step, "command");
  const output = step.output;
  const code = output?.exitCode;
  const ended =
    state === "running"
      ? null
      : code !== undefined
        ? ([`Exit ${code}`, code !== 0] as const)
        : step.ok === null
          ? (["Stopped"] as const)
          : step.ok
            ? (["Done"] as const)
            : (["Didn't work", true] as const);
  return (
    <>
      <CodeBlock label="Command" size="command" copyText={exactField(step, "command")}>
        {layoutCommand(command)}
      </CodeBlock>
      <Progress step={step} state={state} />
      {output && output.text !== "" ? (
        <CodeBlock
          label={output.truncated ? "Output · last 4 KB" : "Output"}
          size="output"
          startAtEnd
          skipped={output.truncated ? "… earlier output not shown" : undefined}
        >
          {output.text}
        </CodeBlock>
      ) : null}
      <Wrong step={step} skip={output?.text} />
      <Facts
        items={[
          ended,
          timeFact(step, state, now),
          env.workspaceName ? [`in ${env.workspaceName}`] : null,
          allowedFact(step),
          toolName(step),
        ]}
      />
    </>
  );
}

/**
 * "Open beside" on an edited file: the chat's change to that file opens to the right of this chat
 * (a plain tab on a phone). Not drawn outside a pane host, nor for a path the session's diff
 * cannot list (from a root or outside the folder).
 */
function OpenBesideButton({ path }: { path: string }) {
  const openBeside = useOpenBeside();
  const { threadId, readOnly } = useChatEnv();
  const rel = changePathOf(path);
  if (!openBeside || readOnly || rel === null) return null;
  return (
    <Button
      size="sm"
      variant="ghost"
      className="tool-diff__open"
      leadingIcon={<Icon icon={SquareSplitHorizontalIcon} />}
      aria-label={`Open beside: changes in ${rel}`}
      onClick={() => openBeside(changeContentId({ threadId, folder: DEFAULT_FOLDER, path: rel }))}
    >
      Open beside
    </Button>
  );
}

/** An edit: one diff box per file, or the file it was writing while nothing is said yet. */
function EditDetails({ step, state, now }: { step: WorkStep; state: RowState; now: number }) {
  const files = step.diff ? diffFiles(step.diff) : [];
  const path = pathOf(step);
  return (
    <>
      {files.length > 0 ? (
        <div className="tool-diffs">
          {files.map((f) => (
            <div key={f.path} className="tool-diff">
              <Diff
                path={f.path}
                {...(f.hunks ? { hunks: f.hunks } : {})}
                {...(f.note ? { note: f.note } : {})}
              />
              <OpenBesideButton path={f.path} />
            </div>
          ))}
        </div>
      ) : path ? (
        <>
          <Field label="File">
            <FilePath path={path} />
          </Field>
          <OpenBesideButton path={path} />
        </>
      ) : (
        <AskedFor step={step} />
      )}
      <Progress step={step} state={state} />
      <Wrong step={step} />
      <Facts
        items={[
          files.length > 1 ? [`${files.length} files`] : null,
          timeFact(step, state, now),
          allowedFact(step),
          toolName(step),
        ]}
      />
    </>
  );
}

function AskedFor({ step }: { step: WorkStep }) {
  const asked = printable(step.input);
  return asked === "" ? null : <CodeBlock label="Asked for">{asked}</CodeBlock>;
}

const isWebAddress = (url: string) => /^https?:\/\//i.test(url);

/** What a plain call was about, by its kind; else what it was asked, as it was asked. */
function Subject({ step }: { step: WorkStep }) {
  const path = pathOf(step);
  switch (step.kind) {
    case "read":
      if (path)
        return (
          <Field label="File">
            <FilePath path={path} />
          </Field>
        );
      break;
    case "search": {
      const what = field(step, "pattern") || field(step, "query");
      if (what)
        return (
          <Field label="Looked for">
            <p className="tool-said">
              <code className="tool-q">{what}</code>
              {path ? (
                <>
                  {" in "}
                  <FilePath path={path} />
                </>
              ) : null}
            </p>
          </Field>
        );
      break;
    }
    case "web": {
      const url = field(step, "url");
      if (url)
        return (
          <Field label="Page">
            <p className="tool-said">
              {isWebAddress(url) ? (
                <a className="polvo-link tool-url" href={url} target="_blank" rel="noreferrer noopener">
                  {url}
                </a>
              ) : (
                <span className="tool-url">{url}</span>
              )}
            </p>
          </Field>
        );
      const query = field(step, "query");
      if (query)
        return (
          <Field label="Searched for">
            <p className="tool-said">
              <code className="tool-q">{query}</code>
            </p>
          </Field>
        );
      break;
    }
    case "skill": {
      const skill = field(step, "skill");
      if (skill)
        return (
          <Field label="Skill">
            <p className="tool-said">
              <strong>{skillTitle(skill.replace(/^.*:/, ""))}</strong>
            </p>
          </Field>
        );
      break;
    }
    default:
      break;
  }
  return <AskedFor step={step} />;
}

/** A short result is a fact; a longer one is printed under "Came back". */
const isShort = (s: string) => s.length <= 80 && !s.includes("\n");

/** Reading, searching, the web, a skill, an app tool, anything else. */
function PlainDetails({ step, state, now }: { step: WorkStep; state: RowState; now: number }) {
  const result = step.ok ? (step.result ?? "") : "";
  return (
    <>
      <Allowed step={step} />
      <Subject step={step} />
      <Progress step={step} state={state} />
      {result && !isShort(result) ? (
        <Field label="Came back">
          <p className="tool-said tool-said--long">{result}</p>
        </Field>
      ) : null}
      <Wrong step={step} />
      <Facts
        items={[
          result && isShort(result) ? [result] : null,
          step.ok === null && state !== "running" ? ["Stopped"] : null,
          timeFact(step, state, now),
          allowedFact(step),
          toolName(step),
        ]}
      />
    </>
  );
}

function StepDetails({ step, state, now }: { step: WorkStep; state: RowState; now: number }) {
  if (step.kind === "terminal" && field(step, "command"))
    return <TerminalDetails step={step} state={state} now={now} />;
  if (step.kind === "edit") return <EditDetails step={step} state={state} now={now} />;
  return <PlainDetails step={step} state={state} now={now} />;
}

/* ---- the rows ---- */

/**
 * Which rows of a turn are open: kept by the turn, so a row folded while open stays open. A row is
 * closed at first unless it says otherwise (`byDefault`: pictures are open at first); what is kept
 * is only the rows the owner turned the other way.
 */
export interface OpenRows {
  isOpen: (id: string, byDefault?: boolean) => boolean;
  setOpen: (id: string, open: boolean, byDefault?: boolean) => void;
}

export function useOpenRows(): OpenRows {
  const [turned, setTurned] = useState<ReadonlySet<string>>(() => new Set());
  return {
    isOpen: (id, byDefault = false) => turned.has(id) !== byDefault,
    setOpen: (id, open, byDefault = false) =>
      setTurned((now) => {
        const next = new Set(now);
        if (open !== byDefault) next.add(id);
        else next.delete(id);
        return next;
      }),
  };
}

function StepRow({ entry, now, rows }: { entry: StepEntry; now: number; rows: OpenRows }) {
  const { step, state } = entry;
  return (
    <ToolRow
      icon={iconOf(step)}
      words={step.summary}
      state={state}
      meta={rowMeta(step, state, now)}
      why={state === "failed" ? whyOf(step) : null}
      open={rows.isOpen(step.id)}
      onOpenChange={(open) => rows.setOpen(step.id, open)}
      data-testid="tool-row"
      data-kind={step.kind}
    >
      <StepDetails step={step} state={state} now={now} />
    </ToolRow>
  );
}

function FoldRow({ entry, now, rows }: { entry: FoldEntry; now: number; rows: OpenRows }) {
  const steps = entry.steps.map((s) => s.step);
  const meta = foldMeta(steps);
  const key = `fold:${entry.id}`;
  return (
    <ToolRow
      icon={StackIcon}
      words={foldWords(steps)}
      meta={
        <>
          {meta.count}
          {meta.time ? <span className="tool-fold__time"> · {meta.time}</span> : null}
        </>
      }
      group
      open={rows.isOpen(key)}
      onOpenChange={(open) => rows.setOpen(key, open)}
      data-testid="tool-fold"
    >
      <ToolRows>
        {entry.steps.map((s) => (
          <StepRow key={s.step.id} entry={s} now={now} rows={rows} />
        ))}
      </ToolRows>
    </ToolRow>
  );
}

/* ---- pictures the agent read ---- */

const fileName = (path: string): string => path.split(/[/\\]/).at(-1) ?? path;

/**
 * A picture the agent read, from its run's folders: a thumbnail that opens full size in the
 * app's dialog, with its name under it there. Words in its place when it cannot be shown.
 */
function ReadPicture({
  runId,
  step,
  label,
  className,
}: {
  runId: string;
  step: WorkStep;
  label: string;
  className?: string;
}) {
  const path = imagePathOf(step) ?? "";
  const { src, failed } = useRunImage(runId, path);
  const [broken, setBroken] = useState(false);
  if (failed || broken)
    return (
      <p className="tool-image__missing" data-testid="tool-image-missing">
        Couldn't show this picture.
      </p>
    );
  // While it comes (the mock fetches it first), a thumbnail keeps its cell's shape. A single
  // picture takes no room yet: a stand-in of another height would shrink the chat when the picture
  // replaces it, and the scroll would lose the end it was keeping.
  if (!src)
    return className ? <span className={`tool-image__wait ${className}`} aria-hidden="true" /> : null;
  return (
    <Picture
      url={src}
      alt={label}
      className={className}
      onError={() => setBroken(true)}
      details={<PictureFacts step={step} path={path} />}
    />
  );
}

/**
 * Under a picture: its name (`pictureLabel`, never the server's folders) with its full path on
 * hover, its time and the tool's name.
 */
function PictureFacts({ step, path }: { step: WorkStep; path: string }) {
  return (
    <Facts
      items={[
        [
          <span className="tool-image__name" title={path}>
            {pictureLabel(path)}
          </span>,
        ],
        step.durationMs === null ? null : [stepTime(step.durationMs)],
        toolName(step),
      ]}
    />
  );
}

/**
 * Pictures the agent read one after another, open at first: one is drawn as itself with its name
 * and time under it; more are a grid of thumbnails, each named. A tap on the row closes it like any.
 */
function ImagesRow({ entry, rows }: { entry: ImagesEntry; rows: OpenRows }) {
  const steps = entry.steps.map((s) => s.step);
  const key = `images:${entry.id}`;
  const one = steps.length === 1 ? steps[0]! : null;
  const meta = foldMeta(steps);
  return (
    <ToolRow
      icon={one ? ImageIcon : ImagesIcon}
      words={one ? `Looked at ${fileName(imagePathOf(one) ?? "")}` : `Looked at ${steps.length} pictures`}
      meta={
        one ? (
          rowMeta(one, "done", 0)
        ) : (
          <>
            {plural(steps.length, "picture")}
            {meta.time ? <span className="tool-fold__time"> · {meta.time}</span> : null}
          </>
        )
      }
      open={rows.isOpen(key, true)}
      onOpenChange={(open) => rows.setOpen(key, open, true)}
      data-testid="tool-images"
      data-count={steps.length}
    >
      {one ? (
        <div className="tool-image">
          <ReadPicture runId={entry.runId} step={one} label={fileName(imagePathOf(one) ?? "")} />
          <PictureFacts step={one} path={imagePathOf(one) ?? ""} />
        </div>
      ) : (
        <ul className="tool-images">
          {steps.map((s) => {
            const name = fileName(imagePathOf(s) ?? "");
            return (
              <li key={s.id} className="tool-images__item">
                <ReadPicture runId={entry.runId} step={s} label={name} className="tool-images__thumb" />
                <span className="tool-images__name" title={imagePathOf(s) ?? undefined}>
                  {name}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </ToolRow>
  );
}

/**
 * Tool calls made in a row, each a line of the turn; a long finished run of them folded into one
 * line (`foldRun`). Running calls tick their time once a second.
 */
export function ToolCallRows({ rows, open }: { rows: readonly RowEntry[]; open: OpenRows }) {
  const running = rows.some((r) => r.kind === "step" && r.state === "running");
  const now = useNow(running);
  return (
    <ToolRows className="tool-calls" data-testid="tool-rows">
      {rows.map((r) =>
        r.kind === "fold" ? (
          <FoldRow key={`fold:${r.id}`} entry={r} now={now} rows={open} />
        ) : r.kind === "images" ? (
          <ImagesRow key={`images:${r.id}`} entry={r} rows={open} />
        ) : (
          <StepRow key={r.step.id} entry={r} now={now} rows={open} />
        ),
      )}
    </ToolRows>
  );
}
