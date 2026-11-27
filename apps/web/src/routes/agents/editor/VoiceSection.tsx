import { PlayIcon } from "@phosphor-icons/react/dist/csr/Play";
import { StopIcon } from "@phosphor-icons/react/dist/csr/Stop";
import { Banner, Button, Icon, Select, SkeletonList, type SelectOption } from "@polvo/ui";
import { useEffect, useRef, useState, type ReactNode } from "react";

import type { CallVoice, CallVoices } from "../../../api";
import { Section } from "../../../components/Section";
import { StyleRow } from "./StyleRow";

/** ElevenLabs' kind of voice ("premade") as the list's second line ("Premade"). */
const kindOf = (category: string | null) =>
  category ? category[0]!.toUpperCase() + category.slice(1) : undefined;

/** The options: the default voice first, then the account's voices by name. */
export function voiceOptions(voices: CallVoices, chosen: string): SelectOption[] {
  const def = voices.items.find((v) => v.voiceId === voices.defaultVoiceId);
  const first: SelectOption = {
    value: "",
    label: def
      ? `Default voice (${def.name})`
      : voices.defaultVoiceId
        ? "Default voice"
        : "Default voice (none set)",
  };
  const rest = [...voices.items]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((v) => ({ value: v.voiceId, label: v.name, description: kindOf(v.category) }));
  // A voice saved earlier that this list does not have (removed on ElevenLabs, or past the cut).
  const lost =
    chosen && !voices.items.some((v) => v.voiceId === chosen)
      ? [{ value: chosen, label: chosen, description: "Not in this account's list" }]
      : [];
  return [first, ...lost, ...rest];
}

export interface VoicesQuery {
  data: CallVoices | undefined;
  isPending: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => unknown;
}

/**
 * Its look, and its voice on a call. The look (a character style) is always here. The voice row
 * (one of the ElevenLabs account's voices, or the Voice calls plugin's default) is shown only
 * while the plugin can reach ElevenLabs: the editor passes `voice` then, and null otherwise.
 */
export function LookAndVoiceSection({
  look,
  voice,
}: {
  look: { style: string; seed: string; name: string; onChange: (style: string) => void };
  voice: { voices: VoicesQuery; voiceId: string; onChange: (voiceId: string) => void } | null;
}) {
  return (
    <Section
      id="agent-voice"
      title={voice ? "Its voice and look" : "Its look"}
      description={
        voice ? "How it sounds when you call it, and how it is drawn." : "How it is drawn."
      }
    >
      <div className="agent-editor__traits">
        <StyleRow value={look.style} seed={look.seed} name={look.name} onChange={look.onChange} />
        {voice ? <VoiceRow {...voice} /> : null}
      </div>
    </Section>
  );
}

/** The voice row: the picker, then its sample. */
function VoiceRow({
  voices,
  voiceId,
  onChange,
}: {
  voices: VoicesQuery;
  /** "" = the default voice. */
  voiceId: string;
  onChange: (voiceId: string) => void;
}): ReactNode {
  const data = voices.data;
  const playing = data
    ? data.items.find((v) => v.voiceId === (voiceId || data.defaultVoiceId))
    : undefined;

  return voices.isPending ? (
    <SkeletonList rows={1} label="Loading voices" />
  ) : voices.isError || !data ? (
    <Banner
      tone="warning"
      title="Couldn't load the voices."
      action={
        <Button size="sm" onClick={() => void voices.refetch()}>
          Try again
        </Button>
      }
    >
      {voices.error?.message || "Try again in a moment."}
    </Banner>
  ) : data.items.length === 0 ? (
    <Banner
      tone="info"
      title="No voices in this ElevenLabs account."
      action={
        <Button size="sm" onClick={() => void voices.refetch()}>
          Try again
        </Button>
      }
    >
      Add a voice on ElevenLabs, then try again. Until then it speaks with the default voice.
    </Banner>
  ) : (
    <div className="agent-editor__voice">
      <Select
        label="Voice"
        searchable
        searchLabel="Search voices"
        searchPlaceholder="Search by name or kind"
        noMatches="No voice matches."
        options={voiceOptions(data, voiceId)}
        value={voiceId}
        onChange={onChange}
        hint={hintOf(data, voiceId)}
      />
      <VoiceSample key={playing?.voiceId ?? "none"} voice={playing} />
    </div>
  );
}

function hintOf(data: CallVoices, voiceId: string): string | undefined {
  const lines: string[] = [];
  if (!voiceId && !data.defaultVoiceId)
    lines.push(
      "No default voice is set in the Voice calls plugin. Pick one here, or set one there, before you call it.",
    );
  if (data.truncated)
    lines.push(`Showing the first ${data.items.length} voices. Search finds only these.`);
  return lines.length > 0 ? lines.join(" ") : undefined;
}

/**
 * Play and stop the voice's sample, ElevenLabs' public preview, straight from its address: no key
 * is needed for it, and none is sent. One sample at a time: there is one player, for the voice
 * chosen. It stops when the voice changes (a new player) and when the screen goes.
 */
function VoiceSample({ voice }: { voice: CallVoice | undefined }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const live = useRef(false);

  useEffect(() => {
    const el = audio.current;
    return () => {
      if (live.current) el?.pause();
    };
  }, []);

  if (!voice?.previewUrl)
    return voice ? <p className="agent-editor__muted">No sample for this voice.</p> : null;

  const stop = () => {
    live.current = false;
    setPlaying(false);
    audio.current?.pause();
  };
  const play = () => {
    const el = audio.current;
    if (!el) return;
    setFailed(false);
    setPlaying(true);
    live.current = true;
    el.currentTime = 0;
    el.play().catch(() => {
      live.current = false;
      setPlaying(false);
      setFailed(true);
    });
  };

  return (
    <div className="agent-editor__sample">
      <Button
        size="sm"
        variant="ghost"
        leadingIcon={<Icon icon={playing ? StopIcon : PlayIcon} />}
        aria-label={playing ? `Stop the sample of ${voice.name}` : `Play a sample of ${voice.name}`}
        onClick={playing ? stop : play}
      >
        {playing ? "Stop" : "Play sample"}
      </Button>
      <audio
        ref={audio}
        src={voice.previewUrl}
        preload="none"
        onEnded={() => {
          live.current = false;
          setPlaying(false);
        }}
      />
      {failed ? (
        <p className="agent-editor__muted" role="status">
          The sample could not play.
        </p>
      ) : null}
    </div>
  );
}
