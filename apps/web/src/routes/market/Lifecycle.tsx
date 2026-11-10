import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import {
  Badge,
  Banner,
  Button,
  Checkbox,
  ConfirmDialog,
  Icon,
  NavRow,
  RowGroup,
  Sheet,
  useToast,
} from "@polvo/ui";
import { useState } from "react";

import {
  ApiError,
  useRemoveMarketEntry,
  useUpdateMarketEntry,
  type MarketEntryDetail,
} from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { keepVersion, keptVersion } from "../skills/store";
import { recordPath } from "./lib";
import { useSayHello } from "./useAdd";

/**
 * Once it is in the space: what state it is in (added, you changed it, a newer version), the way
 * to open it, and what to do about an update. Words match the skills and agent screens.
 */
export function StatePanel({ entry, spaceName }: { entry: MarketEntryDetail; spaceName: string }) {
  const hello = useSayHello();
  const [sheet, setSheet] = useState(false);
  const [kept, setKept] = useState(() =>
    entry.installedId ? keptVersion(entry.installedId, entry.version) : false,
  );
  const id = entry.installedId ?? "";
  const status = entry.updateAvailable
    ? `Added as version ${entry.installedVersion}. Version ${entry.version} is out.`
    : `Added as version ${entry.installedVersion ?? entry.version}.`;

  return (
    <div className="mk-state">
      {entry.updateAvailable && !kept ? (
        <Banner
          tone="info"
          title="A newer version is available"
          action={
            <span className="mk-actions">
              <Button size="sm" variant="primary" onClick={() => setSheet(true)}>
                Look at version {entry.version}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  keepVersion(id, entry.version);
                  setKept(true);
                }}
              >
                Keep mine
              </Button>
            </span>
          }
        >
          {entry.whatChanged ?? "It has small improvements."}{" "}
          {entry.edited
            ? "You changed your copy, so taking the new one would replace your changes."
            : "You haven't changed yours, so nothing of yours would be lost."}
        </Banner>
      ) : null}
      <RowGroup title={`In ${spaceName}`}>
        <div className="mk-status">
          <Badge variant="success" dot>
            Added
          </Badge>
          {entry.edited ? <Badge variant="accent">You changed it</Badge> : null}
          <span className="mk-status__text">
            {status} {entry.edited ? "You have changed it since." : "You haven't changed it."}
          </span>
        </div>
        {entry.kind === "agent" ? (
          <NavRow
            icon={<Icon icon={ChatCircleIcon} />}
            label={`Say hello to ${entry.name}`}
            description="Open your conversation with it."
            onClick={() => void hello(id)}
          />
        ) : null}
        <LinkRow
          to={recordPath(entry.kind, id)}
          label={
            entry.kind === "agent"
              ? `Open ${entry.name}'s page`
              : entry.kind === "skill"
                ? "Open the skill"
                : "Open the routine"
          }
          description={
            entry.kind === "agent"
              ? "Change how it behaves, who it works with and what it may spend."
              : entry.kind === "skill"
                ? "See who has it, give it to an agent, or edit it."
                : "Switch it on, run it once, or change its steps."
          }
        />
        {entry.updateAvailable && kept ? (
          <div className="mk-status">
            <span className="mk-status__text">
              Version {entry.version} is out. You are keeping yours.
            </span>
            <Button size="sm" variant="ghost" onClick={() => setSheet(true)}>
              Look at it again
            </Button>
          </div>
        ) : null}
      </RowGroup>
      <UpdateSheet
        entry={entry}
        open={sheet}
        onClose={() => setSheet(false)}
        onKept={() => {
          keepVersion(id, entry.version);
          setKept(true);
        }}
      />
    </div>
  );
}

/** Take the newer version (replacing yours, with a warning and a copy offered) or keep yours. */
function UpdateSheet({
  entry,
  open,
  onClose,
  onKept,
}: {
  entry: MarketEntryDetail;
  open: boolean;
  onClose: () => void;
  onKept: () => void;
}) {
  const update = useUpdateMarketEntry();
  const { toast } = useToast();
  const [copy, setCopy] = useState(true);
  if (!entry.updateAvailable) return null;

  async function take() {
    try {
      const res = await update.mutateAsync({ id: entry.id, keepCopy: entry.edited && copy });
      onClose();
      toast({
        title: `${entry.name} is on version ${res.entry.version}`,
        description: res.copyId ? "Your version was kept as a copy." : undefined,
        variant: "success",
      });
    } catch (err) {
      toast({
        title: `Couldn't update ${entry.name}`,
        description: err instanceof ApiError ? err.message : "Nothing was changed.",
        variant: "danger",
      });
    }
  }

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Take version ${entry.version} of ${entry.name}?`}
      description={entry.whatChanged ?? "It has small improvements."}
      footer={
        <>
          <Button
            variant="ghost"
            onClick={() => {
              onKept();
              onClose();
              toast({ title: `Keeping your ${entry.name}`, variant: "info" });
            }}
          >
            Keep mine
          </Button>
          <Button variant="primary" loading={update.isPending} onClick={() => void take()}>
            {entry.edited ? "Replace mine" : "Take the new version"}
          </Button>
        </>
      }
    >
      {entry.edited ? (
        <div className="mk-sheet">
          <Banner tone="warning" title="You changed your copy">
            Taking the new version replaces your changes with the ready-made text.
          </Banner>
          <Checkbox
            checked={copy}
            onChange={(e) => setCopy(e.target.checked)}
            label="Keep my version as a copy"
            hint="It stays next to the new one, with “(my version)” in its name, so you can compare or go back."
          />
        </div>
      ) : (
        <p className="mk-muted">You haven't changed yours, so nothing of yours is lost.</p>
      )}
    </Sheet>
  );
}

/** The last row of the page: take an added entry out, after saying what goes and what stays. */
export function RemoveRow({ entry, spaceName }: { entry: MarketEntryDetail; spaceName: string }) {
  const [asking, setAsking] = useState(false);
  const remove = useRemoveMarketEntry();
  const { toast } = useToast();
  const removal = entry.removal;

  async function confirm() {
    try {
      await remove.mutateAsync(entry.id);
      setAsking(false);
      toast({ title: `${entry.name} was taken out of ${spaceName}`, variant: "success" });
    } catch (err) {
      setAsking(false);
      toast({
        title: `Couldn't take out ${entry.name}`,
        description: err instanceof ApiError ? err.message : "Nothing was changed.",
        variant: "danger",
      });
    }
  }

  return (
    <>
      <RowGroup>
        <NavRow
          tone="danger"
          icon={<Icon icon={TrashIcon} />}
          label={`Take ${entry.name} out of ${spaceName}`}
          description="It asks first and says what goes and what stays."
          onClick={() => setAsking(true)}
        />
      </RowGroup>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => void confirm()}
        loading={remove.isPending}
        title={`Take ${entry.name} out of ${spaceName}?`}
        description="This can't be undone from here. You can add it again from the marketplace."
        confirmLabel="Take out"
        irreversible
      >
        {removal ? (
          <div className="mk-removal">
            <p className="mk-removal__title">What goes</p>
            <ul>
              {removal.goes.map((g) => (
                <li key={g}>{g}</li>
              ))}
            </ul>
            <p className="mk-removal__title">What stays</p>
            <ul>
              {removal.stays.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        ) : null}
      </ConfirmDialog>
    </>
  );
}
