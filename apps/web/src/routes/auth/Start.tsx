import {
  Banner,
  Button,
  FormStack,
  SkeletonList,
  Textarea,
  agentAvatarSpec,
  useToast,
  type PolvoExpression,
} from "@polvo/ui";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";

import { openAgentChat, sendThreadMessage } from "../../api";
import { ConnectProgram } from "../../components/programs/ConnectProgram";
import { useProgramPlugins } from "../../components/programs/usePrograms";
import { AuthFrame, Host, type HostCue, type HostLine, type HostWho } from "./AuthFrame";
import { isPolvoLook } from "./lead";
import { clearHandoff, readHandoff, startStep } from "./start";

/** The program setup connects. The others are one link away, on Settings › AI connection. */
const SETUP_PROGRAM = "claude";

/**
 * Route `/start`: the first run after the account exists, signed in, outside the app's frame.
 * Connect a program when none is ready (skipped when one is), then say hi to the main agent.
 * Worked out from the server each time it opens: nothing about progress is stored, and a reload
 * or another device lands on what is still true. See DESIGN.md.
 */
export function Start() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const [handoff] = useState(() => readHandoff());
  const programs = useProgramPlugins();
  const [later, setLater] = useState(false);
  const [message, setMessage] = useState(handoff?.firstMessage ?? "");
  const [busy, setBusy] = useState(false);

  // Unknown until the server answers: a failed read is not "nothing is ready", so it never asks
  // to connect a program that may well be ready; it says so, with Try again.
  const step =
    programs.isPending || programs.isError
      ? null
      : startStep({ anyReady: programs.anyReady, handoff, later });

  // Nothing left to do here (set up long ago, or no one to say hi to): the app.
  useEffect(() => {
    if (step !== "done") return;
    clearHandoff();
    void navigate("/", { replace: true });
  }, [step, navigate]);

  const name = handoff?.agentName ?? "Your main agent";
  const seed = handoff?.avatarSeed ?? "";
  const spec = useMemo(() => agentAvatarSpec(seed || "polvo"), [seed]);
  const who: HostWho =
    handoff && seed && !isPolvoLook(seed)
      ? { name, spec, look: seed }
      : { name: handoff ? name : "Polvo" };

  /** Its chat, with the first message sent when asked; the app either way. */
  async function open(send: boolean) {
    if (busy) return;
    setBusy(true);
    const agentId = handoff?.agentId ?? null;
    let threadId: string | null = null;
    try {
      if (agentId) threadId = (await openAgentChat(agentId)).id;
    } catch {
      threadId = null;
    }
    const text = message.trim();
    if (send && threadId && text) {
      try {
        await sendThreadMessage(threadId, text);
      } catch {
        toast({
          title: "Your first message didn't go out.",
          description: "Everything else is set up. Send it again from the chat.",
          variant: "danger",
        });
      }
    }
    clearHandoff();
    void navigate(threadId ? `/chat/${threadId}` : "/", { replace: true });
  }

  if (step === null || step === "done")
    return (
      <AuthFrame tabTitle="Set up polvo">
        {programs.isError ? (
          <Banner
            tone="danger"
            title="Can't reach polvo."
            action={
              <Button size="sm" onClick={programs.refetch}>
                Try again
              </Button>
            }
          >
            The server didn't answer. Check that it is running.
          </Banner>
        ) : (
          <SkeletonList rows={3} />
        )}
      </AuthFrame>
    );

  let title: HostLine[];
  let expression: PolvoExpression;
  let body;
  if (step === "connect") {
    title = [
      { text: "Almost there." },
      {
        text: handoff
          ? `${name} needs a program to think with.`
          : "Your agents need a program to think with.",
        quiet: true,
      },
    ];
    expression = "needs";
    body = (
      <>
        {/* A consent surface: words, fields and buttons; the host above is the frame's title. */}
        <ConnectProgram pluginId={SETUP_PROGRAM} />
        <div className="auth-actions">
          <Button variant="ghost" onClick={() => void navigate("/settings/ai", { replace: true })}>
            Use another program
          </Button>
          <div className="auth-actions__go">
            <Button variant="secondary" onClick={() => setLater(true)}>
              Do this later
            </Button>
          </div>
        </div>
      </>
    );
  } else {
    const canThink = programs.anyReady;
    title = [{ text: `${name} is ready to meet you.` }];
    expression = busy ? "thinking" : "happy";
    const submit = (e: FormEvent) => {
      e.preventDefault();
      void open(canThink);
    };
    body = (
      <FormStack className="auth-form" onSubmit={submit} aria-label={title[0]!.text}>
        <div className="auth-form__body">
          {canThink ? (
            <Textarea
              label="Your first message"
              hint="Send it as it is, or make it yours."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              autosize
              rows={3}
              maxLength={4000}
            />
          ) : (
            <Banner tone="info" title={`${name}'s chat will be waiting.`}>
              It answers once a program is ready. Connect one any time in Settings, AI connection.
            </Banner>
          )}
        </div>
        <div className="auth-actions">
          <div className="auth-actions__go">
            {canThink ? (
              <Button variant="ghost" disabled={busy} onClick={() => void open(false)}>
                Open the chat without sending
              </Button>
            ) : null}
            <Button type="submit" variant="sky" loading={busy}>
              {canThink ? `Say hi to ${name}` : `Open ${name}'s chat`}
            </Button>
          </div>
        </div>
      </FormStack>
    );
  }

  const said = title.map((line) => line.text).join(" ");
  const cue: HostCue = {
    key: `${step}|${said}`,
    say: said,
    ...(step === "hi" ? { hop: true } : {}),
  };

  return (
    <AuthFrame tabTitle="Set up polvo">
      <div className="auth-step" data-dir="forward">
        <Host
          size="companion"
          cue={cue}
          expression={expression}
          who={who}
          wordsKey={step}
          title={title}
        />
        {body}
      </div>
    </AuthFrame>
  );
}
