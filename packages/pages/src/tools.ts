/**
 * The page tools an agent calls through the tool proxy (architecture 13.1, 3.2):
 *
 * - `page_deploy` (write, no approval): packs the built site from the run's checkout, validates
 *   it, stores an immutable version and emits a page card with the preview link. The link is a
 *   bearer secret: the card (host and UI) carries it, the model's result never does.
 * - `page_publish` (outward, always approved): makes a version live. `confirm` builds the card
 *   (page, address, version, size) and binds `{ pageId, deploymentId, checksum }`; `execute`
 *   acts on the approved binding only and re-checks the bytes on disk.
 * - `page_list` (read): the space's pages, versions and live addresses.
 */
import { Redact, defineTool, type ToolCallContext, type ToolDef } from "@polvo/kernel";
import { z } from "zod";

import { DeployRejected, PagesError } from "./errors.js";
import { DEFAULT_BUILD_DIR, PAGE_NAME_RE, parseBinding, type PagesService } from "./service.js";

const name = z
  .string()
  .regex(PAGE_NAME_RE, "2 to 32 characters: lowercase letters, digits and hyphens, starting with a letter")
  .describe("The page's name, used in its address: lowercase letters, digits and hyphens, e.g. `launch-notes`.");

const pageSummary = z.strictObject({
  name: z.string(),
  title: z.string(),
  status: z.enum(["draft", "live", "unpublished"]),
  liveVersion: z.number().int().nullable(),
  latestVersion: z.number().int().nullable(),
  liveUrl: z.string().nullable(),
});

/** Text files where the engine's redactor also looks for the space's secrets (not bundles: false positives). */
const REDACTOR_TEXT = /^(?:html|css|json|webmanifest|txt|xml|svg)$/;

function secretCheck(ctx: ToolCallContext): ((text: string, ext: string) => boolean) | undefined {
  const redact = ctx.services.maybe(Redact);
  if (!redact) return undefined;
  return (text, ext) => REDACTOR_TEXT.test(ext) && redact.redact(text) !== text;
}

export function pageTools(service: PagesService): ToolDef[] {
  const deploy = defineTool({
    name: "page_deploy",
    title: "Deploy page",
    description:
      "Stores the site you built in your checkout as a new version of a page and shows the owner a private preview card in this chat. " +
      "Build first with `polvo-site build` (it writes .polvo/out/site). Creates the page when the name is new. " +
      "Always call it after every successful build: the owner opens the preview card, never a file path. " +
      "The preview link is a private secret only the card carries: you never see it, so never write a link to the preview yourself. " +
      "Deploying is not publishing and needs no approval; nothing goes live. Call page_publish only when the owner wants the page live.",
    input: z.strictObject({
      name,
      title: z.string().min(1).max(120).optional().describe("Human title of the page. Defaults to the name for a new page."),
      dir: z
        .string()
        .min(1)
        .max(200)
        .optional()
        .describe(`Build output folder, relative to your checkout. Default ${DEFAULT_BUILD_DIR}.`),
    }),
    output: z.discriminatedUnion("deployed", [
      z.strictObject({
        deployed: z.literal(true),
        name: z.string(),
        title: z.string(),
        version: z.number().int(),
        previewExpiresAt: z.string(),
        sizeBytes: z.number().int(),
        fileCount: z.number().int(),
        warnings: z.array(z.string()),
        next: z.string(),
      }),
      z.strictObject({
        deployed: z.literal(false),
        problems: z.array(z.strictObject({ reason: z.string(), message: z.string(), file: z.string().optional() })),
        next: z.string(),
      }),
    ]),
    effect: "write",
    surface: ["agent"],
    // A page maker keeps it when the main agent (which has no page tools) hands it a page.
    helperKeeps: true,
    async execute(input, ctx) {
      // A scratch session (an agent with no workspace, like Pixel) builds in its own folder.
      const checkout = ctx.run?.checkoutPath ?? ctx.run?.workdir;
      if (!checkout) throw new PagesError("unavailable", "page_deploy needs a checkout or a scratch folder: call it from an agent run.");
      const redactor = secretCheck(ctx);
      ctx.emit({ type: "progress", message: `Checking and storing ${input.name}` });
      try {
        const r = await service.deploy(ctx.space, {
          name: input.name,
          ...(input.title ? { title: input.title } : {}),
          source: { kind: "directory", base: checkout, dir: input.dir ?? DEFAULT_BUILD_DIR },
          runId: ctx.run?.runId ?? null,
          sessionId: ctx.run?.sessionId ?? null,
          signal: ctx.signal,
          ...(redactor ? { containsSecret: redactor } : {}),
        });
        // The preview link is a bearer secret: it reaches the owner only through the card (host
        // and UI), never through the model, which could not repeat an 80-hex token faithfully anyway.
        ctx.emit({
          type: "card",
          card: {
            kind: "page",
            pageName: r.page.name,
            version: r.deployment.version,
            previewUrl: r.previewUrl,
            ...(r.page.liveUrl ? { liveUrl: r.page.liveUrl } : {}),
          },
        });
        return {
          output: {
            deployed: true as const,
            name: r.page.name,
            title: r.page.title,
            version: r.deployment.version,
            previewExpiresAt: r.previewExpiresAt,
            sizeBytes: r.deployment.sizeBytes,
            fileCount: r.deployment.fileCount,
            warnings: r.warnings,
            next: `Version ${r.deployment.version} is stored as a private preview, not live. The owner sees a preview card with the link in this chat; point them to it. Don't write the link yourself, and never a file path. Call page_publish with name "${r.page.name}" only when the owner wants it live.`,
          },
        };
      } catch (err) {
        if (!(err instanceof DeployRejected)) throw err;
        return {
          output: {
            deployed: false as const,
            problems: err.issues.map((i) => ({ reason: i.reason, message: i.message, ...(i.file ? { file: i.file } : {}) })),
            next: "Nothing was stored. Fix the problems in the site source, run `polvo-site build` again, then call page_deploy again.",
          },
        };
      }
    },
  });

  const publish = defineTool({
    name: "page_publish",
    title: "Publish page",
    description:
      "Asks the owner to make a deployed version of a page live at its private address (also used to roll back to an older version). " +
      "The owner approves or declines; nothing is published without that. Without a version, the newest one is published.",
    input: z.strictObject({
      name,
      version: z.number().int().positive().optional().describe("Version to make live. Default: the newest deployed version."),
    }),
    output: z.strictObject({ name: z.string(), version: z.number().int(), liveUrl: z.string() }),
    effect: "outward",
    // Still asks the owner every time, whoever handed the work over.
    helperKeeps: true,
    confirm: (input, ctx) => service.describePublish(ctx.space, input),
    async execute(_input, ctx) {
      if (!ctx.approved) throw new PagesError("forbidden", "Publishing needs the owner's approval.");
      const binding = parseBinding(ctx.approved.binding);
      const r = await service.publish(ctx.space, binding);
      ctx.emit({
        type: "card",
        card: { kind: "page", pageName: r.page.name, version: r.deployment.version, previewUrl: r.liveUrl, liveUrl: r.liveUrl },
      });
      return { output: { name: r.page.name, version: r.deployment.version, liveUrl: r.liveUrl } };
    },
  });

  const list = defineTool({
    name: "page_list",
    title: "List pages",
    description: "Lists the space's pages with their newest version, the live version and the live address.",
    input: z.strictObject({}),
    output: z.strictObject({ pages: z.array(pageSummary) }),
    effect: "read",
    helperKeeps: true,
    async execute(_input, ctx) {
      const pages = await service.list(ctx.space);
      return {
        output: {
          pages: pages.map((p) => ({
            name: p.name,
            title: p.title,
            status: p.status,
            liveVersion: p.liveVersion,
            latestVersion: p.latestVersion,
            liveUrl: p.liveUrl,
          })),
        },
      };
    },
  });

  return [deploy, publish, list];
}
