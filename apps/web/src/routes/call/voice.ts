// The call's voice: the one module that knows the ElevenLabs browser SDK (`@elevenlabs/client`,
// MIT). It joins the conversation the server asked a token for, over WebRTC, and turns the SDK's
// callbacks into the call screen's `CallVoiceEvents`. The SDK is loaded when a call starts, so it
// is not in the app's first download. On the mock the transport switch hands over a scripted
// voice instead (`mockCallVoice`), and tests put in their own (`setMockCallVoice`).
//
// Ported from the spike's `apps/web/src/live.ts`, without its text-only fallback and without any
// override: the server's ElevenLabs agent is the whole configuration.
import { CallVoiceError, mockCallVoice, type CallVoiceLink, type CallVoiceStart } from "../../api";

/** What the page sends when handed-off work came back and the agent is quiet. The plugin's `POLVO_DONE`. */
export const POLVO_DONE = "[[polvo-done]]";

/** Whether a failure to start was the browser refusing the microphone. */
const isMicRefusal = (err: unknown): boolean =>
  err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");

/** Asks for the microphone first, so a refusal is told apart from a connection that failed. */
async function checkMicrophone(): Promise<void> {
  if (!navigator.mediaDevices?.getUserMedia)
    throw new CallVoiceError("mic_denied", "This browser gives the page no microphone.");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const t of stream.getTracks()) t.stop();
  } catch (err) {
    if (isMicRefusal(err))
      throw new CallVoiceError("mic_denied", "The browser refused the microphone.");
    throw new CallVoiceError("connect_failed", "No microphone could be opened.");
  }
}

async function startElevenLabs(start: CallVoiceStart): Promise<CallVoiceLink> {
  await checkMicrophone();
  const { Conversation, VoiceConversation, stripAudioTags } = await import("@elevenlabs/client");
  let over = false;
  const { events } = start;
  try {
    const conv = await Conversation.startSession({
      conversationToken: start.token,
      connectionType: "webrtc",
      clientTools: start.clientTools,
      onConnect: ({ conversationId }) => events.onConnect(conversationId),
      onModeChange: ({ mode }) => events.onMode(mode === "speaking" ? "speaking" : "listening"),
      onMessage: ({ role, message }) => {
        if (message.includes(POLVO_DONE)) return;
        // The agent's lines can carry delivery marks for the voice, like [warmly]: not for reading.
        const text = (role === "agent" ? stripAudioTags(message) : message)
          .replace(/\s+/g, " ")
          .trim();
        if (text) events.onLine(role === "agent" ? "agent" : "owner", text);
      },
      onDisconnect: (d) => {
        if (over || d.reason === "user") return;
        events.onDisconnect(
          d.reason === "agent" ? "agent" : "error",
          d.reason === "error" ? d.message : undefined,
        );
      },
      onError: (message) => console.warn("[call] voice:", message),
      onUnhandledClientToolCall: (call) =>
        console.warn(
          "[call] the agent called a screen tool this page does not have:",
          call.tool_name,
        ),
    });
    // `textOnly` is left unset on purpose: the SDK sends it as an override, and the agents allow none.
    if (!(conv instanceof VoiceConversation)) {
      void conv.endSession();
      throw new CallVoiceError("connect_failed", "The call connected without its voice.");
    }
    return {
      setMuted: (muted) => conv.setMicMuted(muted),
      setVolume: (volume) => conv.setVolume({ volume }),
      level: () => conv.getOutputVolume(),
      nudge: () => conv.sendUserMessage(POLVO_DONE),
      end() {
        if (over) return;
        over = true;
        void conv.endSession();
      },
    };
  } catch (err) {
    if (err instanceof CallVoiceError) throw err;
    if (isMicRefusal(err))
      throw new CallVoiceError("mic_denied", "The browser refused the microphone.");
    throw new CallVoiceError(
      "connect_failed",
      err instanceof Error ? err.message : "The call could not connect.",
    );
  }
}

/** Joins the call's conversation: the mock's scripted voice on the mock, else ElevenLabs. */
export async function startVoice(start: CallVoiceStart): Promise<CallVoiceLink> {
  const scripted = await mockCallVoice();
  return scripted ? scripted(start) : startElevenLabs(start);
}
