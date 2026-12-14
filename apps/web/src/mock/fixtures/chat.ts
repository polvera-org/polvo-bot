import type { RunEvent, RunEventBody, SegmentReason } from "@polvo/shared";

import type { SessionRowX } from "../domains/chat";
import { fid } from "../ids";
import type { Step } from "../player";
import { buildLongScript, buildScript, materialize, rng, type ScriptKind } from "../scripts";
import type { DiffRow, EventRow, MessageRow, PlaybackRow, RunRow, SessionRow } from "../types";
import { AGENT, ago, K, SPACE, threadOf, WORKSPACE } from "./ids";

interface PastPrompt {
  text: string;
  kind: ScriptKind;
  /** Minutes before now the prompt was sent. */
  minutesAgo: number;
  decision?: "approve" | "deny";
  /** A canned answer said in one go, instead of a scripted run (bulk history). */
  reply?: string;
  /**
   * Leave the run unfinished: `working` is a long run already under way, `approval` is paused on
   * its approval card. Only on the last prompt of a session.
   */
  live?: "working" | "approval";
  /** The run's script, written out by hand (a lead's run that starts children). */
  steps?: Step[];
  /** Leave the run waiting for a slot, with this many queued runs ahead of it. */
  queuedAhead?: number;
}

interface PastSession {
  n: number;
  spaceId: string;
  agentId: string;
  agentName: string;
  title: string;
  workspaceId: string | null;
  workspaceName?: string;
  /** The workspace has somewhere to push to (it was added by address). */
  canOpenPr?: boolean;
  harness: string;
  model: string;
  pickedBy?: SessionRow["pickedBy"];
  changes?: SessionRow["changes"];
  parentSessionId?: string | null;
  /** Position in the agent's thread. Omitted for delegated work (no thread). */
  segment?: number;
  /** Why this segment began (segments after the first). Default: `/new`. */
  reason?: SegmentReason;
  delegate?: { agentId: string; name: string; childSessionId: string; childRunId: string };
  /** The chat this segment belongs to. Default: the agent's default chat. */
  threadId?: string;
  /** Who wrote the prompts. Default: the owner, or another agent for delegated work. */
  author?: MessageRow["author"];
  prompts: PastPrompt[];
}

export const sid = (n: number) => fid(K.session, n);
/** Run and message ids of a fixture session: room for a thousand prompts each. */
export const rid = (n: number, i: number) => fid(K.run, n * 1000 + i);
export const mid = (n: number, i: number) => fid(K.message, n * 1000 + i);

export interface ChatSeed {
  sessions: SessionRow[];
  messages: MessageRow[];
  runs: RunRow[];
  events: EventRow[];
  diffs: DiffRow[];
  playback: PlaybackRow[];
}

/** Events up to and including the approval card, and what is left to play after the answer. */
function pauseOnApproval(runId: string, steps: Step[], startAt: string) {
  const at = steps.findIndex((s) => s.branch && s.body.type === "approval.requested");
  const card = steps[at];
  if (!card?.branch || card.body.type !== "approval.requested") return null;
  const events = materialize(runId, steps.slice(0, at), { startAt });
  const last = events[events.length - 1];
  const shown = last ? Date.parse(last.at) + card.delay : Date.parse(startAt);
  events.push({
    runId,
    seq: events.length + 1,
    at: new Date(shown).toISOString(),
    ...card.body,
    // Fifteen minutes from now, so the fixture card is always still answerable.
    expiresAt: ago(0, 0, -15),
  });
  return {
    events,
    rest: steps.slice(at + 1),
    awaiting: { approvalId: card.body.approvalId, branch: card.branch },
  };
}

export function past(s: PastSession, out: ChatSeed): void {
  let counter = 0;
  const id = () => fid(K.misc, s.n * 100_000 + ++counter);
  const created = ago(0, 0, s.prompts[0]?.minutesAgo ?? 0);
  let last = created;
  let changes = s.changes ?? "none";
  let status: SessionRow["status"] = "idle";
  const threadId = s.segment === undefined ? null : (s.threadId ?? threadOf(s.agentId));
  s.prompts.forEach((p, i) => {
    const runId = rid(s.n, i);
    const at = ago(0, 0, p.minutesAgo);
    out.messages.push({
      id: mid(s.n, i),
      spaceId: s.spaceId,
      sessionId: sid(s.n),
      author: s.author ?? (s.parentSessionId ? "agent" : "owner"),
      status: "sent",
      runId,
      text: p.text,
      attachments: [],
      createdAt: at,
    });

    // Every log opens the same way as a live one: queued, the divider, the pick.
    const preamble: Step[] = [{ delay: 0, body: { type: "run.status", status: "queued" } }];
    if (i === 0 && threadId) {
      if (s.segment)
        preamble.push({
          delay: 0,
          body: {
            type: "segment.started",
            threadId,
            segmentIndex: s.segment,
            reason: s.reason ?? "new",
            previousSessionId: null,
            ...(s.reason === "compact"
              ? { summary: "Issue plans, page order and the house style so far." }
              : {}),
          },
        });
      const source = (s.pickedBy ?? "router") === "owner" ? "owner" : "router";
      preamble.push({
        delay: source === "router" ? 380 : 0,
        body: {
          type: "router.picked",
          harness: s.harness,
          model: s.model,
          source,
          reason:
            source === "owner"
              ? "You chose this for the agent."
              : "A short, clear request, so the quick model is enough.",
        } satisfies RunEventBody,
      });
    }

    let events: RunEvent[];
    let runStatus: RunRow["status"] = "succeeded";
    if (p.queuedAhead !== undefined) {
      // Waiting for a slot: nothing has started, and the run says how many go first.
      events = materialize(
        runId,
        [...preamble.slice(0, 1), { delay: 200, body: { type: "run.queue", ahead: p.queuedAhead } }],
        { startAt: at },
      );
      runStatus = "queued";
      status = "running";
      last = at;
    } else if (p.steps) {
      events = materialize(runId, [...preamble, ...p.steps], { startAt: at });
      const end = events[events.length - 1];
      if (end?.type === "run.status") runStatus = end.status;
      last = end?.at ?? at;
    } else if (p.live === "working") {
      const long = buildLongScript({ prompt: p.text, seed: runId, id });
      events = materialize(runId, [...preamble, ...long.steps.slice(0, long.played)], {
        startAt: at,
      });
      out.playback.push({
        id: runId,
        spaceId: s.spaceId,
        steps: long.steps.slice(long.played),
        awaiting: null,
      });
      runStatus = "running";
      status = "running";
      last = ago(0);
    } else {
      const script = buildScript({
        kind: p.kind,
        prompt: p.text,
        seed: runId,
        id,
        agentName: s.agentName,
        workspaceName: s.workspaceName ?? null,
        delegate: s.delegate ?? null,
        ...(p.kind === "page"
          ? {
              page: {
                name: "zine-001",
                title: "How a model reads a prompt",
                version: 3,
                previewUrl: "http://pages.local/zine-001?v=3",
              },
            }
          : {}),
        ...(p.reply !== undefined ? { reply: p.reply } : {}),
      });
      const steps = [...preamble, ...script.steps];
      const paused = p.live === "approval" ? pauseOnApproval(runId, steps, at) : null;
      if (paused) {
        events = paused.events;
        out.playback.push({
          id: runId,
          spaceId: s.spaceId,
          steps: paused.rest,
          awaiting: paused.awaiting,
        });
        runStatus = "running";
        status = "awaiting_approval";
        last = at;
      } else {
        events = materialize(runId, steps, {
          startAt: at,
          ...(p.decision ? { decision: p.decision } : {}),
        });
        const end = events[events.length - 1];
        if (end?.type === "run.status") runStatus = end.status;
        last = end?.at ?? at;
      }
      if (script.diffFiles) {
        out.diffs.push({
          id: sid(s.n),
          spaceId: s.spaceId,
          sessionId: sid(s.n),
          branch: `agent/${s.title
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .slice(0, 30)}`,
          base: "main",
          files: script.diffFiles,
          additions: script.diffFiles.reduce((n, f) => n + f.additions, 0),
          deletions: script.diffFiles.reduce((n, f) => n + f.deletions, 0),
        });
        if (!s.changes) changes = "uncommitted";
      }
    }
    const finished = runStatus !== "running" && runStatus !== "queued";
    const usage = [...events].reverse().find((e) => e.type === "usage");
    out.runs.push({
      id: runId,
      spaceId: s.spaceId,
      sessionId: sid(s.n),
      agentId: s.agentId,
      status: runStatus,
      endReason: null,
      error: null,
      lastSeq: events.length,
      costUsd: usage?.type === "usage" ? usage.costMicrousd / 1_000_000 : null,
      memory: null,
      startedAt: at,
      finishedAt: finished ? last : null,
      createdAt: at,
    });
    for (const e of events)
      out.events.push({ id: `${runId}:${e.seq}`, spaceId: s.spaceId, event: e });
  });
  const row: SessionRowX = {
    id: sid(s.n),
    spaceId: s.spaceId,
    title: s.title,
    agentId: s.agentId,
    workspaceId: s.workspaceId,
    harness: s.harness,
    model: s.model,
    pickedBy: s.pickedBy ?? "router",
    branch: s.workspaceId
      ? `agent/${s.title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .slice(0, 30)}`
      : null,
    status,
    changes,
    prUrl: null,
    canOpenPr: s.canOpenPr ?? false,
    parentSessionId: s.parentSessionId ?? null,
    threadId,
    segmentIndex: s.segment ?? 0,
    segmentReason: s.segment ? (s.reason ?? "new") : null,
    createdAt: created,
    updatedAt: last,
  };
  out.sessions.push(row);
}

const H = 60;
const DAY = 24 * H;

/* ---- the long thread: six weeks of zine work, to prove the scroll pages ---- */

const TOPICS = [
  "tokenizers",
  "context windows",
  "embeddings",
  "attention",
  "temperature",
  "system prompts",
  "evals",
  "tool calls",
];

/** Everyday exchanges between an owner and a zine editor. `{t}` topic, `{n}` issue, `{p}` page. */
const EXCHANGES: [ask: string, answer: string][] = [
  [
    "What's the one idea for the issue on {t}?",
    "One idea: **{t} are a trade, not a trick.** Every page should show what you give up and what you get. If a page doesn't show a trade, it belongs in another issue.",
  ],
  [
    "Give me a page order for issue {n}.",
    "Eight pages, one idea each:\n\n1. Cover: the question in six words\n2. The everyday version (a kitchen, a queue, a map)\n3. The exact picture\n4. Where the everyday version stops being true\n5. A worked example, by hand\n6. The mistake everyone makes\n7. You decide: a small scenario\n8. Back cover: one line to remember\n\nPage 4 is the one people skip and the one that matters.",
  ],
  [
    "Page {p} feels crowded.",
    "It is. It carries two ideas: the definition and the exception. I'd move the exception to page {p}+1 and let this page breathe. That costs us the pull quote, which I won't miss.",
  ],
  [
    "Shorter caption for the drawing on page {p}?",
    'Try: "Same words, different pieces." Seven syllables, and it says what the drawing shows instead of repeating it.',
  ],
  [
    "Is the cover line too clever?",
    "A little. A cover line has one job: make someone open it. Yours makes them admire it. Plainer option: \"Why does it forget what I said?\"",
  ],
  [
    "Cut page {p} by a third.",
    "Done in my head; here is what goes:\n\n- the second example (the first one lands)\n- the sentence that starts with \"In other words\"\n- the footnote, which is really an apology\n\nThat takes it from 96 words to 61.",
  ],
  [
    "Does issue {n} need a glossary?",
    "No. A glossary says \"we used words we didn't explain\". Three terms carry this issue; each gets its plain meaning the first time it shows up, in the margin.",
  ],
  [
    "What should the back cover say?",
    "One line, and it should be the thing you would tell a friend on the bus: \"It doesn't read words. It reads pieces of words.\" Nothing else on the page.",
  ],
  [
    "Check the reading level of page {p}.",
    "Around a twelve year old's reading level, which is right for this. Two sentences run past 25 words; I'd split both. One word needs swapping: \"heuristic\" → \"rule of thumb\".",
  ],
  [
    "Which page should the web post open with?",
    "Page 3, the exact picture. On paper you earn it over two pages; on the web you have about four seconds, so lead with the strongest drawing and tell the story after.",
  ],
  [
    "Draft three carousel slides from issue {n}.",
    "Slide 1: the question, big.\nSlide 2: the everyday version in one drawing.\nSlide 3: \"Here is where that stops being true\" and a pointer to the issue.\n\nI'd stop at three. The fourth slide is always the one that explains the joke.",
  ],
  [
    "Anything in issue {n} we can't back up?",
    "One claim: \"most models\" on page 5. We checked three. Either say \"the three we tried\" or I ask the Researcher for two more sources before it goes out.",
  ],
  [
    "Is the scenario on page 7 too easy?",
    "Yes: there's an obviously right answer. A good scenario has two defensible choices. Make the cheap option slightly wrong in a way that only shows up later.",
  ],
  [
    "Thoughts on a recurring character?",
    "polvera already is one. A second character would need a reason to exist on every page, and I can't think of one for {t}. I'd keep it to the octopus and the reader.",
  ],
  [
    "Tighten the intro of issue {n}.",
    "Before: 54 words. After: 31.\n\n> You typed a sentence. It saw something else: a row of small pieces, some of them not even words. This issue is about those pieces, and why they explain half of what surprises you.",
  ],
  [
    "Can page {p} lose the diagram?",
    "It can't. The diagram is the page; the words are its caption. If space is the problem, lose the heading instead.",
  ],
  [
    "What did we decide about footnotes?",
    "No footnotes in the zine. Sources live on the web post, one line each, next to the claim they support.",
  ],
  [
    "How long is issue {n} to read?",
    "About four minutes: 870 words across eight pages. The web version runs closer to six because of the worked example.",
  ],
  [
    "Suggest a title for the {t} issue.",
    "Three, from plain to playful:\n\n1. *How it reads*\n2. *Pieces of words*\n3. *It never saw your sentence*\n\nI'd print the second.",
  ],
  [
    "Page {p}: active or passive voice?",
    "Active, everywhere a person does something. Passive only where nobody did it (\"the text is split\"). Right now page {p} has it the other way round.",
  ],
  [
    "Is the worked example correct?",
    "The steps are right; the last number isn't. Five pieces, not six: the space belongs to the following word. Small, but it's exactly what the issue is about.",
  ],
  [
    "What's left before issue {n} can go out?",
    "Three things:\n\n- [x] page order settled\n- [x] captions cut to one line\n- [ ] the claim on page 5 backed up\n- [ ] a last read out loud\n\nThe read-aloud catches more than any tool I have.",
  ],
  ["Thanks, that works.", "Good. I've noted the house rule so I use it next time without asking."],
  [
    "Remind me why page 4 exists.",
    "It's where the everyday version breaks. Without it the reader leaves with a tidy picture that is wrong at the edges, and the edges are where they'll get burned.",
  ],
];

function longThread(out: ChatSeed): void {
  const r = rng("zine-history");
  // Oldest first: four conversations over six weeks, eight messages or so a working day.
  const plan: { n: number; segment: number; reason?: SegmentReason; days: [number, number] }[] = [
    { n: 250, segment: 0, days: [42, 31] },
    { n: 251, segment: 1, reason: "new", days: [30, 17] },
    { n: 252, segment: 2, reason: "compact", days: [16, 6] },
    { n: 253, segment: 3, reason: "new", days: [5, 3] },
  ];
  let turn = 0;
  const today = new Date();
  const sinceMidnight = today.getHours() * 60 + today.getMinutes();
  for (const part of plan) {
    const prompts: PastPrompt[] = [];
    for (let day = part.days[0]; day >= part.days[1]; day--) {
      const count = 6 + Math.floor(r() * 4);
      for (let slot = 0; slot < count; slot++) {
        const [ask, answer] = EXCHANGES[turn % EXCHANGES.length]!;
        const fill = (text: string) =>
          text
            .replaceAll("{t}", TOPICS[Math.floor(turn / 9) % TOPICS.length]!)
            .replaceAll("{n}", String(1 + Math.floor(turn / 40)))
            .replaceAll("{p}", String(2 + (turn % 6)));
        // Spread across that day's working hours, from 09:00 on, in the owner's own time.
        const minutesAgo = day * DAY + sinceMidnight - (9 * H + slot * 65 + Math.floor(r() * 20));
        prompts.push({
          text: fill(ask),
          kind: "default",
          minutesAgo,
          reply: fill(answer),
        });
        turn += 1;
      }
    }
    // A few richer turns, so the history is not only talk.
    if (part.segment === 1) {
      prompts[Math.floor(prompts.length / 2)] = {
        text: "Go through the three drafts of issue 2 and tell me which to keep",
        kind: "steps",
        minutesAgo: prompts[Math.floor(prompts.length / 2)]!.minutesAgo,
      };
      prompts[prompts.length - 4] = {
        text: "Where are we on issue 2? Tidy up what we decided",
        kind: "compact",
        minutesAgo: prompts[prompts.length - 4]!.minutesAgo,
      };
    }
    if (part.segment === 2) {
      prompts[prompts.length - 6] = {
        text: "Build the web page for the first issue",
        kind: "page",
        minutesAgo: prompts[prompts.length - 6]!.minutesAgo,
      };
    }
    past(
      {
        n: part.n,
        spaceId: SPACE.polvera,
        agentId: AGENT.polZine,
        agentName: "Zine Editor",
        title: `Zine issues, part ${part.segment + 1}`,
        workspaceId: WORKSPACE.polBook,
        workspaceName: "book",
        harness: "claude",
        model: "sonnet",
        pickedBy: "owner",
        segment: part.segment,
        ...(part.reason ? { reason: part.reason } : {}),
        prompts,
      },
      out,
    );
  }
}

/**
 * Sessions behind the fixture threads. Each one is a segment of its agent's thread (`segment`),
 * except delegated work, which has no thread and hangs off its parent session.
 *
 * polvera, the space the app opens on, shows every state: the Lesson Writer waits on an approval
 * card, the Researcher is in the middle of a long run, the Zine Editor has an unread answer on
 * top of six weeks of history.
 */
export function chat(): ChatSeed {
  const out: ChatSeed = {
    sessions: [],
    messages: [],
    runs: [],
    events: [],
    diffs: [],
    playback: [],
  };

  /* ---- COBU ---- */
  past(
    {
      n: 101,
      spaceId: SPACE.cobu,
      agentId: AGENT.cobuShop,
      agentName: "Shop Assistant",
      title: "Listings for the new mugs",
      workspaceId: WORKSPACE.cobuSite,
      workspaceName: "shop-site",
      canOpenPr: true,
      harness: "claude",
      model: "sonnet",
      segment: 0,
      prompts: [
        { text: "How should I list the new stoneware mugs?", kind: "default", minutesAgo: 26 * H },
        // A run that worked without asking: what it may do is behind "About this run".
        { text: "Check the repository from your own computer", kind: "computer", minutesAgo: 25 * H },
      ],
    },
    out,
  );
  past(
    {
      n: 102,
      spaceId: SPACE.cobu,
      agentId: AGENT.cobuCopy,
      agentName: "Copywriter",
      title: "Spring newsletter ideas",
      workspaceId: null,
      harness: "claude",
      model: "sonnet",
      pickedBy: "owner",
      segment: 0,
      prompts: [{ text: "Ideas for the spring newsletter", kind: "default", minutesAgo: 3 * H }],
    },
    out,
  );

  /* ---- polvera ---- */
  // Lesson Writer: an older conversation, then a new one that now waits for the owner's OK.
  past(
    {
      n: 203,
      spaceId: SPACE.polvera,
      agentId: AGENT.polLesson,
      agentName: "Lesson Writer",
      title: "Context window lesson outline",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "opus",
      pickedBy: "owner",
      segment: 0,
      prompts: [
        { text: "Outline the lesson on context windows", kind: "default", minutesAgo: 30 * H },
        { text: "Shorter, please. Three beats max.", kind: "default", minutesAgo: 29 * H },
      ],
    },
    out,
  );
  past(
    {
      n: 202,
      spaceId: SPACE.polvera,
      agentId: AGENT.polResearch,
      agentName: "Researcher",
      title: "Sources on tokenizers",
      workspaceId: null,
      harness: "claude",
      model: "sonnet",
      pickedBy: "agent",
      parentSessionId: sid(201),
      prompts: [
        {
          text: "Find two or three solid sources on: how tokenizers split words",
          kind: "steps",
          minutesAgo: 5 * H - 1,
        },
      ],
    },
    out,
  );
  past(
    {
      n: 201,
      spaceId: SPACE.polvera,
      agentId: AGENT.polLesson,
      agentName: "Lesson Writer",
      title: "Tokenizer lesson research",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "opus",
      pickedBy: "owner",
      segment: 1,
      delegate: {
        agentId: AGENT.polResearch,
        name: "Researcher",
        childSessionId: sid(202),
        childRunId: rid(202, 0),
      },
      prompts: [
        {
          text: "Research how tokenizers split words, for the next lesson",
          kind: "delegation",
          minutesAgo: 5 * H,
        },
        {
          text: "Good. Now deploy the draft to the preview page",
          kind: "approval",
          minutesAgo: 12,
          live: "approval",
        },
      ],
    },
    out,
  );
  // Researcher: yesterday's answers (the second tidied up its context), then a long run going.
  past(
    {
      n: 204,
      spaceId: SPACE.polvera,
      agentId: AGENT.polResearch,
      agentName: "Researcher",
      title: "Agent tooling this week",
      workspaceId: null,
      harness: "claude",
      model: "sonnet",
      segment: 0,
      prompts: [
        { text: "Which sources do you trust most on evals?", kind: "default", minutesAgo: 27 * H },
        { text: "And which ones should I stop reading?", kind: "compact", minutesAgo: 26 * H },
        {
          text: "Collect what changed in agent tooling this week",
          kind: "default",
          minutesAgo: 3,
          live: "working",
        },
      ],
    },
    out,
  );
  // Zine Editor: six weeks of history in four conversations, then the one going on now, whose
  // last answer the owner has not read yet.
  longThread(out);
  past(
    {
      n: 205,
      spaceId: SPACE.polvera,
      agentId: AGENT.polZine,
      agentName: "Zine Editor",
      title: "Zine issue on tokenizers",
      workspaceId: WORKSPACE.polBook,
      workspaceName: "book",
      harness: "claude",
      model: "sonnet",
      pickedBy: "owner",
      changes: "committed",
      segment: 4,
      prompts: [
        {
          text: "Plan an eight page zine from the tokenizer lesson",
          kind: "default",
          minutesAgo: 50 * H,
        },
        {
          text: "Tighten page three, it says the same thing twice",
          kind: "default",
          minutesAgo: 2 * H,
        },
      ],
    },
    out,
  );

  /* ---- Mavu ---- */
  past(
    {
      n: 302,
      spaceId: SPACE.mavu,
      agentId: AGENT.mavuBuilder,
      agentName: "Builder",
      title: "Deploy the preview build",
      workspaceId: WORKSPACE.mavuApp,
      workspaceName: "mavu-app",
      harness: "cursor",
      model: "auto",
      pickedBy: "owner",
      segment: 0,
      prompts: [{ text: "Deploy the preview build", kind: "approval", minutesAgo: 50 * H }],
    },
    out,
  );
  past(
    {
      n: 301,
      spaceId: SPACE.mavu,
      agentId: AGENT.mavuBuilder,
      agentName: "Builder",
      title: "Fix date formatting on history",
      workspaceId: WORKSPACE.mavuApp,
      workspaceName: "mavu-app",
      harness: "cursor",
      model: "auto",
      pickedBy: "owner",
      segment: 1,
      // The engine summed this chat up (the harness could not compact itself): see `threads.ts`.
      reason: "compact",
      prompts: [
        {
          text: "Fix the date formatting bug on the history screen",
          kind: "diff",
          minutesAgo: 45,
        },
        // Pictures the agent read (#343): one shown open, then five in a row as one grid.
        {
          text: "Take a screenshot of the history screen",
          kind: "screenshot",
          minutesAgo: 40,
        },
        {
          text: "Now screenshots at every size, light and dark",
          kind: "screenshots",
          minutesAgo: 35,
        },
      ],
    },
    out,
  );
  return out;
}
