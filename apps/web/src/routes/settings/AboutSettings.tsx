import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { Banner, Button, ConfirmDialog, Icon, NavRow, RowGroup, useToast } from "@polvo/ui";
import { useState } from "react";

import { canResetDemoData, useAbout, useResetDemoData, type About } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { hardReload, RUNNING_BUILD, shortBuild } from "../../lib/update";
import "./settings.css";

/** What where polvo runs means for safety, in plain words. */
export function safetyText(about: About | undefined): string {
  if (!about) return "";
  if (about.demo) return "This is demo data in your browser. Nothing is sent anywhere, and no agent really runs.";
  if (about.isolation === "none")
    return "Agents run on this machine as you, with your files, your logins and your network. Nothing keeps them apart. The server was started with POLVO_ISOLATION=none; remove it to run isolated.";
  if (about.isolation === "sandcrab")
    return "Each space's agents run as their own user on this machine, kept apart from your files and from each other. Each agent run also starts in a sandbox of its own, a container that sees only the run's folders.";
  return "Each space's agents run as their own user on this machine, kept apart from your files and from each other.";
}

/**
 * Route `/settings/about`: the version, where polvo runs and what that means for safety, and this
 * app's own copy. The account went to Settings › Your account, the programs to Plugins (its Harnesses) and
 * the two hard deletes to Your account and Advanced. The no-isolation banner stays here, one tap
 * from the home: a risky setting is never out of sight.
 */
export function AboutSettings() {
  const about = useAbout();
  const reset = useResetDemoData();
  const { toast } = useToast();
  const [confirmReset, setConfirmReset] = useState(false);
  const [reloading, setReloading] = useState(false);

  return (
    <PageScaffold title="About" back="/settings">
      <RowGroup title="Where polvo runs">
        <NavRow label="Runs on" value={about.data?.host ?? "…"} />
        <LinkRow to="/settings/updates" label="Version" value={about.data?.version ?? "…"} />
        {about.isError ? null : about.data?.isolation === "none" && !about.data.demo ? (
          // The unsafe option (apps/api config.ts, POLVO_UNSAFE_NO_ISOLATION): in flame, not as a lede.
          <div className="set-pad">
            <Banner tone="danger" title="No isolation. This is unsafe.">
              {safetyText(about.data)}
            </Banner>
          </div>
        ) : (
          <div className="set-pad">
            <p className="set-lede">{safetyText(about.data)}</p>
          </div>
        )}
      </RowGroup>

      <RowGroup
        title="This app"
        note="If this device still shows an old copy of polvo, Reload now throws it away and loads the newest."
        aside={
          <Button
            size="sm"
            variant="ghost"
            loading={reloading}
            onClick={() => {
              setReloading(true);
              void hardReload();
            }}
          >
            Reload now
          </Button>
        }
      >
        <NavRow label="Version" value={shortBuild(RUNNING_BUILD)} />
      </RowGroup>

      {canResetDemoData() ? (
        <RowGroup title="Demo" note="Only on the demo. A real install has no such button.">
          <NavRow
            icon={<Icon icon={ArrowCounterClockwiseIcon} />}
            tone="danger"
            label="Start over as a fresh install"
            description="Forgets everything you changed here and shows first-run setup again."
            onClick={() => setConfirmReset(true)}
          />
        </RowGroup>
      ) : null}
      <ConfirmDialog
        open={confirmReset}
        onClose={() => setConfirmReset(false)}
        title="Start over?"
        description="Every change you made in this browser is lost. You will see first-run setup again."
        confirmLabel="Start over"
        loading={reset.isPending}
        onConfirm={() =>
          reset.mutate(undefined, {
            onSuccess: () => setConfirmReset(false),
            onError: () => {
              setConfirmReset(false);
              toast({ title: "Couldn't start over. Try again.", variant: "danger" });
            },
          })
        }
      />
    </PageScaffold>
  );
}
