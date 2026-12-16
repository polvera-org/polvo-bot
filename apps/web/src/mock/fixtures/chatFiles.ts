import type { FolderFileContent } from "@polvo/shared";

/**
 * The files the mock's `files` scenario delivers to a chat (#717): one from the agent's working
 * folder, one from its memory, one from the shared folder, and a picture. Fixture content, not UI.
 */
export interface ChatFileFixture {
  key: string;
  name: string;
  mediaType: string;
  bytes: Uint8Array;
  /** What the Files screen shows (`GET .../file`). */
  content: FolderFileContent;
}

const enc = new TextEncoder();

const REPORT = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Readers report</title></head>
<body>
<h1>Readers who finish</h1>
<p>Issue three is where the pages got shorter: finishes rose from 41% to 63%.</p>
</body>
</html>
`;

const NOTES = `# Brief

- Keep issues under 1,200 words.
- One picture per section.
`;

/** A real 1x1 PNG. */
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

/** The head of a PDF, then binary bytes: shown as binary until PDF previews land. */
const PDF = Uint8Array.from([...enc.encode("%PDF-1.7\n"), 0xe2, 0xe3, 0xcf, 0xd3, 0x00, 0x0a]);

export const CHAT_FILE_FIXTURES: readonly ChatFileFixture[] = [
  {
    key: "report",
    name: "readers-report.html",
    mediaType: "text/html",
    bytes: enc.encode(REPORT),
    content: { kind: "text", text: REPORT },
  },
  {
    key: "brief",
    name: "brief.md",
    mediaType: "text/plain",
    bytes: enc.encode(NOTES),
    content: { kind: "text", text: NOTES },
  },
  {
    key: "plan",
    name: "Plan – March.pdf",
    mediaType: "application/pdf",
    bytes: PDF,
    content: { kind: "binary" },
  },
  {
    key: "chart",
    name: "chart.png",
    mediaType: "image/png",
    bytes: PNG,
    content: { kind: "image", mime: "image/png" },
  },
];

export const chatFileFixture = (key: string): ChatFileFixture | undefined =>
  CHAT_FILE_FIXTURES.find((f) => f.key === key);
