import { BellIcon } from "@phosphor-icons/react/dist/csr/Bell";
import { DeviceMobileIcon } from "@phosphor-icons/react/dist/csr/DeviceMobile";
import { ExportIcon } from "@phosphor-icons/react/dist/csr/Export";
import { PaperPlaneTiltIcon } from "@phosphor-icons/react/dist/csr/PaperPlaneTilt";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { Button, Icon, IconButton, RowGroup, StatusPill, Switch, useToast } from "@polvo/ui";
import { useCallback, useEffect, useState } from "react";

import {
  errorMessage,
  usePushState,
  useRemovePushDevice,
  useSendPushTest,
  useSubscribePush,
  useUnsubscribePush,
  useUpdatePushPrefs,
  type PushDevice,
  type PushState,
} from "../../api";
import { QueryView } from "../../components/QueryView";
import { PageScaffold } from "../../components/PageScaffold";
import {
  PushSetupError,
  deviceEndpoint,
  fingerprintOf,
  readPushEnv,
  subscribeDevice,
  unsubscribeDevice,
} from "../../lib/push";
import { DEVICE_WORDS, deviceLine, deviceState, testResult } from "./notificationWords";
import "./settings.css";

/**
 * Route `/settings/notifications`: whether this device gets notifications, what may notify, and
 * every device that does. Asking the browser for permission is consent, so this screen has words,
 * switches and buttons only: no mascot, no faces. The permission prompt only ever opens from the
 * "Turn on" click (Safari refuses it otherwise).
 */
export function NotificationsSettings() {
  const state = usePushState();
  return (
    <PageScaffold title="Notifications" back="/settings">
      <QueryView
        query={state}
        label="notifications"
        isEmpty={() => false}
        empty={{ title: "" }}
      >
        {(s) => <Loaded state={s} />}
      </QueryView>
    </PageScaffold>
  );
}

/** This browser's fingerprint while it is subscribed; null when not; undefined while looking. */
function useThisDevice(): [string | null | undefined, () => void] {
  const [mine, setMine] = useState<string | null | undefined>(undefined);
  const look = useCallback(() => {
    void deviceEndpoint()
      .then((endpoint) => (endpoint ? fingerprintOf(endpoint) : null))
      .then(setMine, () => setMine(null));
  }, []);
  useEffect(look, [look]);
  return [mine, look];
}

function Loaded({ state }: { state: PushState }) {
  const [mine, relook] = useThisDevice();
  const [env, setEnv] = useState(readPushEnv);
  const subscribe = useSubscribePush();
  const unsubscribe = useUnsubscribePush();
  const remove = useRemovePushDevice();
  const { toast } = useToast();
  const [turning, setTurning] = useState(false);

  const thisDevice = state.devices.find((d) => d.fingerprint === mine) ?? null;
  const status = deviceState({ env, available: state.available, subscribed: thisDevice !== null });
  const words = DEVICE_WORDS[status];

  async function turnOn() {
    if (!state.publicKey) return;
    setTurning(true);
    try {
      const sub = await subscribeDevice(state.publicKey);
      await subscribe.mutateAsync(sub);
      toast({ title: "Notifications are on for this device", variant: "success" });
    } catch (err) {
      const title =
        err instanceof PushSetupError ? err.message : errorMessage(err, "Couldn't turn notifications on. Try again.");
      toast({ title, variant: "danger" });
    } finally {
      setEnv(readPushEnv());
      relook();
      setTurning(false);
    }
  }

  async function turnOff() {
    setTurning(true);
    try {
      const endpoint = await unsubscribeDevice();
      if (endpoint) await unsubscribe.mutateAsync(endpoint);
      else if (thisDevice) await remove.mutateAsync(thisDevice.id);
      toast({ title: "Notifications are off for this device" });
    } catch (err) {
      toast({ title: errorMessage(err, "Couldn't turn notifications off. Try again."), variant: "danger" });
    } finally {
      relook();
      setTurning(false);
    }
  }

  function removeDevice(d: PushDevice) {
    // Removing this browser's own row also ends its subscription, so it does not come back.
    if (d.id === thisDevice?.id) {
      void turnOff();
      return;
    }
    remove.mutate(d.id, {
      onSuccess: () => toast({ title: `${d.label} won't get notifications any more` }),
      onError: (err) => toast({ title: errorMessage(err, "Couldn't remove it. Try again."), variant: "danger" }),
    });
  }

  return (
    <>
      <RowGroup title="This device">
        <div className="set-row">
          <span className="set-row__lead set-tile">
            <Icon icon={DeviceMobileIcon} size={22} />
          </span>
          <div className="set-row__text">
            <span className="set-row__label">
              {thisDevice?.label ?? "This device"}
              <StatusPill tone={words.tone}>{words.label}</StatusPill>
            </span>
            <span className={`set-row__line ${status === "blocked" ? "set-row__line--bad" : ""}`}>{words.line}</span>
          </div>
        </div>
        {status === "install-first" ? (
          <ol className="set-pad notif-steps" aria-label="Add Polvo to your Home Screen">
            <li>
              Tap Share <Icon icon={ExportIcon} size={16} label="(the square with an arrow)" /> in Safari&apos;s
              bar.
            </li>
            <li>Choose Add to Home Screen, then Add.</li>
            <li>Open Polvo from the Home Screen and come back to Settings, Notifications.</li>
          </ol>
        ) : null}
        {status === "off" || status === "on" ? (
          <div className="set-pad">
            <div className="set-actions">
              {status === "off" ? (
                <Button
                  variant="primary"
                  leadingIcon={<Icon icon={BellIcon} />}
                  loading={turning}
                  disabled={mine === undefined}
                  onClick={() => void turnOn()}
                >
                  Turn on notifications
                </Button>
              ) : (
                <Button variant="secondary" loading={turning} onClick={() => void turnOff()}>
                  Turn off for this device
                </Button>
              )}
            </div>
            {status === "off" ? (
              <p className="set-lede">
                Your browser will ask first. Polvo sends a title and a line, never the content of a
                chat, and only what you choose below.
              </p>
            ) : null}
          </div>
        ) : null}
      </RowGroup>

      {state.available ? (
        <>
          <Kinds prefs={state.prefs} />
          <Devices
            devices={state.devices}
            thisDeviceId={thisDevice?.id ?? null}
            busy={remove.isPending || turning}
            onRemove={removeDevice}
          />
        </>
      ) : null}
    </>
  );
}

/** What may notify. The switches apply at once, for every device. */
function Kinds({ prefs }: { prefs: PushState["prefs"] }) {
  const update = useUpdatePushPrefs();
  return (
    <RowGroup title="Tell me when" note="For every device below. You can change this any time.">
      <div className="set-pad">
        <Switch
          label="Something needs your OK"
          description="An agent asks before a step, or a pull request needs a person. Wherever you are."
          checked={prefs.approvals}
          onCheckedChange={(v) => update.mutate({ approvals: v })}
        />
        <Switch
          label="A task is done or failed"
          description="Only when Polvo isn't open on any of your screens."
          checked={prefs.runs}
          onCheckedChange={(v) => update.mutate({ runs: v })}
        />
      </div>
    </RowGroup>
  );
}

/** Every device that gets notifications, with remove, and one test for all of them. */
function Devices(p: {
  devices: PushDevice[];
  thisDeviceId: string | null;
  busy: boolean;
  onRemove: (d: PushDevice) => void;
}) {
  const test = useSendPushTest();
  const { toast } = useToast();
  const sendTest = () =>
    test.mutate(undefined, {
      onSuccess: (r) => {
        const t = testResult(r);
        toast({
          title: t.title,
          ...(t.description ? { description: t.description } : {}),
          variant: t.ok ? "success" : "danger",
        });
      },
      onError: (err) => toast({ title: errorMessage(err, "Couldn't send the test. Try again."), variant: "danger" }),
    });
  return (
    <RowGroup
      title="Devices"
      note={
        p.devices.length
          ? "Every browser that gets notifications. Remove one you no longer use."
          : "No device gets notifications yet. Turn them on above, on each phone or computer you want them on."
      }
    >
      {p.devices.map((d) => (
        <div className="set-row" key={d.id}>
          <div className="set-row__text">
            <span className="set-row__label">
              {d.label}
              {d.id === p.thisDeviceId ? (
                <StatusPill tone="quiet" icon={null}>
                  This device
                </StatusPill>
              ) : null}
            </span>
            <span className="set-row__line">{deviceLine(d)}</span>
          </div>
          <div className="set-row__end">
            <IconButton
              variant="ghost"
              size="sm"
              icon={<Icon icon={TrashIcon} />}
              aria-label={`Remove ${d.label}`}
              disabled={p.busy}
              onClick={() => p.onRemove(d)}
            />
          </div>
        </div>
      ))}
      {p.devices.length ? (
        <div className="set-pad">
          <div className="set-actions">
            <Button
              variant="secondary"
              size="sm"
              leadingIcon={<Icon icon={PaperPlaneTiltIcon} />}
              loading={test.isPending}
              onClick={sendTest}
            >
              Send a test
            </Button>
          </div>
        </div>
      ) : null}
    </RowGroup>
  );
}
