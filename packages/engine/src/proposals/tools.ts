// The guide of the `proposals` extension for the runs that may still propose: the owner's
// "Open a pull request…" card (`pullRequests`) and the lead's merge of an independent child
// (`requestChildPr`) do the work, and no agent tool does it any more (#647). So this is what an
// agent is told about pull requests now: nothing it can do itself, and what to do instead.
//
// An agent without a computer leaves its work uncommitted in its copy, and the owner opens the
// pull request from the Changes sheet of the chat (`apps/web/src/routes/chat/sheets.tsx`, its own
// API step). A computer run gets `COMPUTER_LINES` instead (`runs/instructions.ts`): it pushes and
// opens its own pull request with git and gh.
import type { RunScope } from "../tools/scope.js";

const GUIDE = `## Pull requests

You have no tool to open a pull request: none is offered to any agent run.
- Leave your work uncommitted in your folder. The owner reviews the diff in the Changes sheet of this chat and opens the pull request from there, or keeps the changes.
- Never run git push, never ask the owner for a token, and never say you cannot open a pull request: say the work is ready and that the owner sends it from the app.
- If your work is a child's: your lead merges it, or sets up its pull request for the owner to approve. Say in your report that it is ready for one.`;

/** What a run that may still propose is told about pull requests. */
export function proposalsGuide(): string {
  return GUIDE;
}

/** The guide for a run that may still propose (a lead or a root chat); a computer run gets none. */
export function proposalsGuideFor(scope: RunScope): Promise<string | null> {
  // A computer run pushes and opens its own pull request (agent's computer design 7): no guide.
  return Promise.resolve(scope.computer?.box ? null : GUIDE);
}
