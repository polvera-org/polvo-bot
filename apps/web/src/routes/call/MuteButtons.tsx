import { MicrophoneIcon } from "@phosphor-icons/react/dist/csr/Microphone";
import { MicrophoneSlashIcon } from "@phosphor-icons/react/dist/csr/MicrophoneSlash";
import { SpeakerHighIcon } from "@phosphor-icons/react/dist/csr/SpeakerHigh";
import { SpeakerSlashIcon } from "@phosphor-icons/react/dist/csr/SpeakerSlash";
import { Icon, IconButton } from "@polvo/ui";

import type { CallController, CallView } from "./controller";

import "./call.css";

/** The two mute switches: the owner's microphone and the agent's voice. The call bar has them too. */
export function MuteButtons({
  call,
  view,
  agentName,
  size,
}: {
  call: CallController;
  view: CallView;
  agentName: string;
  size?: "sm";
}) {
  const muted = view.now.muted;
  const quiet = view.voiceMuted;
  return (
    <>
      <IconButton
        variant="secondary"
        className="call-mute"
        {...(size ? { size } : {})}
        icon={<Icon icon={muted ? MicrophoneSlashIcon : MicrophoneIcon} />}
        aria-label={muted ? "Unmute your microphone" : "Mute your microphone"}
        aria-pressed={muted}
        disabled={view.phase === "starting"}
        onClick={() => call.setMuted(!muted)}
      />
      <IconButton
        variant="secondary"
        className="call-mute"
        {...(size ? { size } : {})}
        icon={<Icon icon={quiet ? SpeakerSlashIcon : SpeakerHighIcon} />}
        aria-label={quiet ? `Unmute ${agentName}'s voice` : `Mute ${agentName}'s voice`}
        aria-pressed={quiet}
        disabled={view.phase === "starting"}
        onClick={() => call.setVoiceMuted(!quiet)}
      />
    </>
  );
}
