// The composer's microphone (issue #64, dictation), on the mock with a fake `MediaRecorder` and a
// fake `getUserMedia`: record, stop, the words land at the caret; cancel drops the recording; the
// plugin off or without a key points to its settings; a refused microphone, a failed upload and a
// silent recording say so; switching chat, or a call starting, drops a recording. Nothing is ever
// sent as a message by the microphone.
import { MAX_DICTATION_MS } from "@polvo/shared";
import { ToastProvider } from "@polvo/ui";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { spaceKey } from "../src/api/queryClient";
import { AGENT, SPACE, threadOf } from "../src/mock/fixtures/ids";
import { MOCK_TRANSCRIPT, setDictationMock } from "../src/mock/domains/calls";
import { Composer, NOTHING_HEARD, VOICE_UNAVAILABLE } from "../src/routes/chat/Composer";
import { MIC_ON_CALL, MIC_PROBLEMS, VOICE_PLUGIN_PATH } from "../src/routes/chat/dictation";
import { WRITING_OUT } from "../src/routes/chat/composerStatus";
import { readDraft } from "../src/routes/chat/drafts";
import { box, composer, user } from "./chat-helpers";
import { renderApp } from "./helpers";

const THREAD = threadOf(AGENT.caciShop);
const OTHER = threadOf(AGENT.caciCopy);

/** A `MediaRecorder` that records nothing and hands over `FakeRecorder.audio` when stopped. */
class FakeRecorder {
  static made: FakeRecorder[] = [];
  /** What the next recording holds. Empty: the browser heard nothing worth a chunk. */
  static audio: BlobPart[] = [new Uint8Array([1, 2, 3, 4])];
  static isTypeSupported = (type: string) => type.startsWith("audio/webm");
  state: "inactive" | "recording" = "inactive";
  readonly mimeType: string;
  readonly options: MediaRecorderOptions;
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(_stream: unknown, options: MediaRecorderOptions = {}) {
    this.options = options;
    this.mimeType = options.mimeType ?? "audio/webm";
    FakeRecorder.made.push(this);
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    const data = new Blob(FakeRecorder.audio, { type: this.mimeType });
    if (data.size > 0) this.ondataavailable?.({ data });
    this.onstop?.();
  }
}

let track: { stop: ReturnType<typeof vi.fn> };
let getUserMedia: ReturnType<typeof vi.fn>;

beforeEach(() => {
  FakeRecorder.made = [];
  FakeRecorder.audio = [new Uint8Array([1, 2, 3, 4])];
  track = { stop: vi.fn() };
  getUserMedia = vi.fn(() => Promise.resolve({ getTracks: () => [track] }));
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia },
  });
});
afterEach(() => {
  setDictationMock("on");
  Reflect.deleteProperty(navigator, "mediaDevices");
});

/** The Shop Assistant's chat, with the dictation answer known, and a spy on every request. */
async function open() {
  const app = renderApp(`/chat/${THREAD}`, { spaceId: SPACE.caci });
  const real = app.server.fetch;
  const requests = vi.spyOn(app.server, "fetch");
  const input = await box();
  await waitFor(() =>
    expect(app.queryClient.getQueryData(spaceKey(SPACE.caci, "dictation"))).toBeDefined(),
  );
  return { ...app, input: input as HTMLTextAreaElement, requests, real };
}

const mic = async () => (await composer()).getByRole("button", { name: "Voice input" });

type Requests = Awaited<ReturnType<typeof open>>["requests"];
type Fetch = Awaited<ReturnType<typeof open>>["real"];

/** Requests made with this method to a path containing `part`. */
const sent = (requests: Requests, method: string, part: string) =>
  requests.mock.calls.filter(
    ([url, init]) => String(url).includes(part) && (init?.method ?? "GET") === method,
  );

const noMessageSent = (requests: Requests) => {
  expect(sent(requests, "POST", "/messages")).toEqual([]);
  expect(
    screen.queryAllByTestId("message").some((m) => m.textContent.includes(MOCK_TRANSCRIPT)),
  ).toBe(false);
};

const isUpload = (url: string, init?: RequestInit) =>
  url.includes("/dictation") && init?.method === "POST";

/** `POST /dictation` answers `answer` instead of the mock; everything else is the mock. */
function answerUpload(requests: Requests, real: Fetch, answer: () => Promise<Response>) {
  requests.mockImplementation((url, init) => (isUpload(url, init) ? answer() : real(url, init)));
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Holds `POST /dictation` until `release` is called; the answer is the mock's own. */
function holdUpload(requests: Requests, real: Fetch) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  requests.mockImplementation(async (url, init) => {
    if (isUpload(url, init)) await gate;
    return real(url, init);
  });
  return release;
}

describe("the composer's microphone", () => {
  it("records, then puts the words after what is typed, keeps the box editable meanwhile, and sends nothing", async () => {
    const u = user();
    const { input, requests, real } = await open();
    await u.type(input, "Check this:");
    const button = await mic();
    expect(button).toHaveAttribute("aria-pressed", "false");

    await u.click(button);
    const line = await screen.findByTestId("recording");
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button).toHaveClass("polvo-button--sky");
    expect(line).toHaveTextContent("Listening");
    expect(line).toHaveTextContent("0:00");
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(FakeRecorder.made[0]!.options).toMatchObject({ mimeType: "audio/webm;codecs=opus" });

    // Pressed again: stop and write it out. The upload is held to look at the busy state.
    const release = holdUpload(requests, real);
    await u.click(button);
    await waitFor(() => expect(button).toHaveAttribute("aria-busy", "true"));
    expect(screen.queryByTestId("recording")).toBeNull();
    // It says so in the box's placeholder, not in a line under it, and aloud for a screen reader.
    expect(input).toHaveAttribute("placeholder", WRITING_OUT);
    expect(screen.queryByText(WRITING_OUT, { ignore: ".chat-sr" })).toBeNull();
    expect(screen.getByTestId("composer-status")).toHaveTextContent(WRITING_OUT);
    expect(track.stop).toHaveBeenCalled();
    expect(input).toBeEnabled();
    await u.type(input, " see");
    release();

    await waitFor(() => expect(input).toHaveValue(`Check this: see ${MOCK_TRANSCRIPT}`));
    expect(button).not.toHaveAttribute("aria-busy");
    expect(input).toHaveFocus();
    expect(input.selectionStart).toBe(input.value.length);
    expect(readDraft(THREAD)).toBe(`Check this: see ${MOCK_TRANSCRIPT}`);

    const uploads = sent(requests, "POST", "/dictation");
    expect(uploads).toHaveLength(1);
    const body = (uploads[0]![1] as RequestInit).body as Blob;
    expect(body).toBeInstanceOf(Blob);
    expect(body.type).toBe("audio/webm;codecs=opus");
    expect(
      ((uploads[0]![1] as RequestInit).headers as Record<string, string>)["content-type"],
    ).toBe("audio/webm;codecs=opus");
    noMessageSent(requests);
  });

  it("puts the words at the caret, spaced from the words on each side", async () => {
    const u = user();
    const { input, requests } = await open();
    await u.type(input, "first last");
    input.setSelectionRange(5, 5);

    await u.click(await mic());
    await screen.findByTestId("recording");
    await u.click(screen.getByRole("button", { name: "Add to message" }));

    await waitFor(() => expect(input).toHaveValue(`first ${MOCK_TRANSCRIPT} last`));
    // The caret was before the space: the words go in front of it, and the caret right after them.
    expect(input.selectionStart).toBe(`first ${MOCK_TRANSCRIPT}`.length);
    noMessageSent(requests);
  });

  it("an empty box gets the words alone", async () => {
    const u = user();
    const { input } = await open();
    await u.click(await mic());
    await screen.findByTestId("recording");
    await u.click(await mic());
    await waitFor(() => expect(input).toHaveValue(MOCK_TRANSCRIPT));
  });

  it("cancel drops the recording: nothing is uploaded and the box is as it was", async () => {
    const u = user();
    const { input, requests } = await open();
    await u.type(input, "keep me");
    await u.click(await mic());
    await screen.findByTestId("recording");

    await u.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByTestId("recording")).toBeNull();
    expect(await mic()).toHaveAttribute("aria-pressed", "false");
    expect(track.stop).toHaveBeenCalled();
    expect(input).toHaveFocus();
    expect(input).toHaveValue("keep me");
    expect(sent(requests, "POST", "/dictation")).toEqual([]);
    noMessageSent(requests);
  });

  it("counts the time recorded and stops by itself at the longest recording", async () => {
    const u = user();
    const { input } = await open();
    vi.useFakeTimers({ toFake: ["Date"] });
    await u.click(await mic());
    const line = await screen.findByTestId("recording");
    vi.setSystemTime(Date.now() + 65_000);
    await waitFor(() => expect(line).toHaveTextContent("1:05"));
    vi.setSystemTime(Date.now() + MAX_DICTATION_MS);
    await waitFor(() => expect(input).toHaveValue(MOCK_TRANSCRIPT));
    expect(screen.queryByTestId("recording")).toBeNull();
  });

  it("with the plugin off: says it needs the Voice calls plugin, links to its settings, and asks for no microphone", async () => {
    setDictationMock("off");
    const u = user();
    const { router } = await open();
    await u.click(await mic());

    expect(await screen.findByText(VOICE_UNAVAILABLE.off.title)).toBeInTheDocument();
    expect(screen.getByText(VOICE_UNAVAILABLE.off.description)).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.queryByTestId("recording")).toBeNull();

    await u.click(screen.getByRole("button", { name: "Open settings" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(VOICE_PLUGIN_PATH));
  });

  it("with no key, found out at upload: says a key is needed and asks the server again", async () => {
    const u = user();
    const { input, queryClient } = await open();
    await u.type(input, "draft");
    await u.click(await mic());
    await screen.findByTestId("recording");
    setDictationMock("no_api_key");
    await u.click(await mic());

    expect(await screen.findByText(VOICE_UNAVAILABLE.no_api_key.title)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open settings" })).toBeInTheDocument();
    expect(input).toHaveValue("draft");
    // Known now: the next press says so at once, without the microphone.
    await waitFor(() =>
      expect(queryClient.getQueryData(spaceKey(SPACE.caci, "dictation"))).toEqual({
        available: false,
        reason: "no_api_key",
        calls: false,
      }),
    );
    getUserMedia.mockClear();
    await u.click(await mic());
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(screen.queryByTestId("recording")).toBeNull();
  });

  it("a refused or missing microphone is said in plain words", async () => {
    const u = user();
    await open();
    getUserMedia.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
    await u.click(await mic());
    expect(await screen.findByText(MIC_PROBLEMS.denied)).toBeInTheDocument();
    expect(await mic()).toHaveAttribute("aria-pressed", "false");

    getUserMedia.mockRejectedValueOnce(new DOMException("none", "NotFoundError"));
    await u.click(await mic());
    expect(await screen.findByText(MIC_PROBLEMS.no_mic)).toBeInTheDocument();
    expect(screen.queryByTestId("recording")).toBeNull();
  });

  it("a failed upload says so and keeps the box", async () => {
    const u = user();
    const { input, requests, real } = await open();
    await u.type(input, "mine");
    answerUpload(requests, real, () =>
      Promise.resolve(
        json(502, {
          error: {
            code: "upstream_error",
            message: "ElevenLabs could not be reached. Try again in a minute.",
          },
        }),
      ),
    );
    await u.click(await mic());
    await screen.findByTestId("recording");
    await u.click(await mic());

    expect(
      await screen.findByText("ElevenLabs could not be reached. Try again in a minute."),
    ).toBeInTheDocument();
    expect(input).toHaveValue("mine");
    expect(await mic()).not.toHaveAttribute("aria-busy");
  });

  it("nothing heard: says so, uploads nothing for an empty recording, and leaves the box", async () => {
    const u = user();
    const { input, requests, real } = await open();
    FakeRecorder.audio = [];
    await u.click(await mic());
    await screen.findByTestId("recording");
    await u.click(await mic());
    expect(await screen.findByText(NOTHING_HEARD)).toBeInTheDocument();
    expect(sent(requests, "POST", "/dictation")).toEqual([]);
    expect(input).toHaveValue("");

    // A recording ElevenLabs found no words in.
    FakeRecorder.audio = [new Uint8Array([9, 9])];
    answerUpload(requests, real, () => Promise.resolve(json(200, { text: "  " })));
    await u.click(await mic());
    await screen.findByTestId("recording");
    await u.click(await mic());
    await waitFor(() => expect(sent(requests, "POST", "/dictation")).toHaveLength(1));
    await waitFor(() => expect(screen.getAllByText(NOTHING_HEARD).length).toBeGreaterThan(0));
    expect(input).toHaveValue("");
  });

  it("switching to another chat drops the recording, lets the microphone go and shows nothing there", async () => {
    const u = user();
    const { router, requests } = await open();
    await u.click(await mic());
    await screen.findByTestId("recording");

    await act(() => router.navigate(`/chat/${OTHER}`));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/chat/${OTHER}`));
    const input = (await box()) as HTMLTextAreaElement;
    expect(track.stop).toHaveBeenCalled();
    expect(screen.queryByTestId("recording")).toBeNull();
    expect(await mic()).toHaveAttribute("aria-pressed", "false");
    expect(input).toHaveValue("");
    expect(sent(requests, "POST", "/dictation")).toEqual([]);
    noMessageSent(requests);
  });

  it("a write-out still on its way when the chat changes lands in neither chat", async () => {
    const u = user();
    const { router, requests, real } = await open();
    await u.click(await mic());
    await screen.findByTestId("recording");
    const release = holdUpload(requests, real);
    await u.click(await mic());
    await waitFor(() => expect(screen.getByTestId("composer-status")).toHaveTextContent(WRITING_OUT));

    await act(() => router.navigate(`/chat/${OTHER}`));
    const input = (await box()) as HTMLTextAreaElement;
    release();
    await waitFor(() => expect(sent(requests, "POST", "/dictation")).toHaveLength(1));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(input).toHaveValue("");
    expect(input).not.toHaveAttribute("placeholder", WRITING_OUT);
    expect(screen.getByTestId("composer-status")).toBeEmptyDOMElement();
    expect(readDraft(THREAD)).not.toContain(MOCK_TRANSCRIPT);
    expect(readDraft(OTHER)).not.toContain(MOCK_TRANSCRIPT);
  });
});

describe("the composer's microphone when its chat changes under it", () => {
  /** The box alone, as a chat would draw it, with `transcribe` in the test's hands. */
  function box1(threadId: string, transcribe: (audio: Blob) => Promise<string>, busy: string | null = null) {
    return (
      <ToastProvider>
        <Composer
          threadId={threadId}
          agentName="Shop Assistant"
          running={false}
          commands={{
            running: false,
            hasChanges: false,
            hasKept: false,
            canOpenPr: false,
            hasConversation: false,
            hasHistory: false,
          }}
          onSend={() => Promise.resolve()}
          onCommand={vi.fn()}
          onStop={vi.fn()}
          upload={() => Promise.reject(new Error("not in this test"))}
          onUploadError={vi.fn()}
          voice={{ status: null, transcribe, openSettings: vi.fn(), busy }}
        />
      </ToastProvider>
    );
  }

  it("a call that starts while it records drops the recording and lets the microphone go", async () => {
    const transcribe = vi.fn(() => Promise.resolve(MOCK_TRANSCRIPT));
    const view = render(box1("thread-dictation-a", transcribe));
    const input = (await box()) as HTMLTextAreaElement;
    await user().click(await mic());
    await screen.findByTestId("recording");

    view.rerender(box1("thread-dictation-a", transcribe, MIC_ON_CALL));
    await waitFor(() => expect(screen.queryByTestId("recording")).toBeNull());
    expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.made[0]!.state).toBe("inactive");
    expect(transcribe).not.toHaveBeenCalled();
    expect(input).toHaveValue("");
    expect(await mic()).toHaveAttribute("aria-pressed", "false");
    expect(await mic()).toHaveAttribute("aria-disabled", "true");
  });

  it("a new thread id without a remount drops the recording and the words still coming", async () => {
    const u = user();
    let answer!: (words: string) => void;
    const transcribe = vi.fn(() => new Promise<string>((r) => (answer = r)));
    const view = render(box1("thread-dictation-a", transcribe));
    const input = (await box()) as HTMLTextAreaElement;

    // Recording, then the chat changes: the microphone is let go and the button is idle again.
    await u.click(await mic());
    await screen.findByTestId("recording");
    view.rerender(box1("thread-dictation-b", transcribe));
    await waitFor(() => expect(screen.queryByTestId("recording")).toBeNull());
    expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.made[0]!.state).toBe("inactive");
    expect(await mic()).toHaveAttribute("aria-pressed", "false");
    expect(transcribe).not.toHaveBeenCalled();

    // Writing out, then the chat changes back: the words that arrive go nowhere.
    await u.click(await mic());
    await screen.findByTestId("recording");
    await u.click(await mic());
    await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    view.rerender(box1("thread-dictation-a", transcribe));
    await act(async () => {
      answer(MOCK_TRANSCRIPT);
      await Promise.resolve();
    });
    expect(input).toHaveValue("");
    expect(await mic()).not.toHaveAttribute("aria-busy");
  });
});

describe("the composer's microphone while a message waits for the call's write-up", () => {
  it("says it is writing out, in the placeholder and aloud, beside the held message", async () => {
    const u = user();
    let writtenUp!: () => void;
    const writingUp = new Promise<void>((r) => (writtenUp = r));
    let answer!: (words: string) => void;
    const transcribe = vi.fn(() => new Promise<string>((r) => (answer = r)));
    const onSend = vi.fn(() => Promise.resolve());
    render(
      <ToastProvider>
        <Composer
          threadId="thread-dictation-held"
          agentName="Shop Assistant"
          running={false}
          commands={{
            running: false,
            hasChanges: false,
            hasKept: false,
            canOpenPr: false,
            hasConversation: false,
            hasHistory: false,
          }}
          onSend={onSend}
          onCommand={vi.fn()}
          onStop={vi.fn()}
          upload={() => Promise.reject(new Error("not in this test"))}
          onUploadError={vi.fn()}
          voice={{ status: null, transcribe, openSettings: vi.fn() }}
          writingUp={writingUp}
        />
      </ToastProvider>,
    );
    const input = (await box()) as HTMLTextAreaElement;
    await u.type(input, "Go ahead.{Enter}");
    await screen.findByTestId("writing-up");
    expect(onSend).not.toHaveBeenCalled();

    // The message is held; the microphone is free, and the recording is written out meanwhile.
    await u.click(await mic());
    await screen.findByTestId("recording");
    await u.click(await mic());
    await waitFor(() => expect(transcribe).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("writing-up")).toBeInTheDocument();
    expect(input).toHaveAttribute("placeholder", WRITING_OUT);
    expect(screen.getByTestId("composer-status")).toHaveTextContent(WRITING_OUT);

    // Written out: the words are in the box, and the box has nothing more to say.
    await act(async () => {
      answer(MOCK_TRANSCRIPT);
      await Promise.resolve();
    });
    await waitFor(() => expect(input).toHaveValue(MOCK_TRANSCRIPT));
    expect(input).toHaveAttribute("placeholder", "Message Shop Assistant");
    expect(screen.getByTestId("composer-status")).toBeEmptyDOMElement();

    // The call is written up: the held message goes, and the dictated words stay in the box.
    await act(async () => {
      writtenUp();
      await Promise.resolve();
    });
    await waitFor(() => expect(onSend).toHaveBeenCalledWith("Go ahead.", []));
    expect(input).toHaveValue(MOCK_TRANSCRIPT);
  });
});
