import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react/dist/csr/ArrowCounterClockwise";
import { SignOutIcon } from "@phosphor-icons/react/dist/csr/SignOut";
import {
  Avatar,
  Badge,
  Banner,
  Button,
  ConfirmDialog,
  Icon,
  NavRow,
  RowGroup,
  useToast,
} from "@polvo/ui";
import { useState } from "react";

import {
  canResetDemoData,
  useAbout,
  useMe,
  usePrograms,
  useRecheckPrograms,
  useResetDemoData,
  useSignOut,
  type About,
  type HarnessCheck,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { hardReload, RUNNING_BUILD, shortBuild } from "../../lib/update";
import { DangerZone } from "./DangerZone";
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

/** One program's state in a word: ready, needs a sign-in, or not found. */
export function programState(h: HarnessCheck): { label: string; tone: "success" | "warning" | "neutral" } {
  if (h.ready) return { label: "Ready", tone: "success" };
  if (h.installed) return { label: "Needs you to sign in", tone: "warning" };
  return { label: "Not installed", tone: "neutral" };
}

/**
 * Route `/settings/about`: who is signed in, the version, where polvo runs and what that means
 * for safety, the programs found on this machine, the way out, and the danger zone (hard delete
 * of this space or of the whole account).
 */
export function AboutSettings() {
  const me = useMe().data;
  const about = useAbout();
  const setup = usePrograms();
  const recheck = useRecheckPrograms();
  const signOut = useSignOut();
  const reset = useResetDemoData();
  const { toast } = useToast();
  const [confirmReset, setConfirmReset] = useState(false);
  const [reloading, setReloading] = useState(false);
  const programs = setup.data ?? [];

  return (
    <PageScaffold title="About" back="/settings">
      <RowGroup title="You" note="After signing out you can sign back in with your email and password.">
        <NavRow
          icon={<Avatar name={me?.name ?? "Owner"} size="md" />}
          label={me?.name ?? "Owner"}
          description={me?.email ? `Signed in as ${me.email}` : "The owner of this polvo"}
        />
        <NavRow
          icon={<Icon icon={SignOutIcon} />}
          label="Sign out"
          disabled={signOut.isPending}
          onClick={() =>
            signOut.mutate(undefined, {
              onError: () => toast({ title: "Couldn't sign out. Try again.", variant: "danger" }),
            })
          }
        />
      </RowGroup>

      <RowGroup title="Where polvo runs">
        <NavRow label="Runs on" value={about.data?.host ?? "…"} />
        <NavRow label="Version" value={about.data?.version ?? "…"} />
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

      <RowGroup
        title="Programs on this machine"
        note="The programs your agents think with. polvo uses the ones marked ready."
        aside={
          <Button
            size="sm"
            variant="ghost"
            loading={recheck.isPending}
            onClick={() =>
              recheck.mutate(undefined, {
                onSuccess: () => toast({ title: "Checked again", variant: "success" }),
                onError: () => toast({ title: "Couldn't check. Try again.", variant: "danger" }),
              })
            }
          >
            Check again
          </Button>
        }
      >
        {setup.isError ? (
          <div className="set-pad">
            <Banner tone="danger" title="Couldn't look for programs.">
              Try again in a moment.
            </Banner>
          </div>
        ) : programs.length === 0 ? (
          <div className="set-pad">
            <p className="set-lede">{setup.isPending ? "Looking…" : "No programs found."}</p>
          </div>
        ) : (
          programs.map((h) => {
            const s = programState(h);
            return (
              <NavRow
                key={h.id}
                label={h.name}
                description={
                  h.ready
                    ? h.version
                      ? `Version ${h.version}`
                      : undefined
                    : (h.hint ?? undefined)
                }
                trailing={<Badge variant={s.tone === "neutral" ? undefined : s.tone}>{s.label}</Badge>}
              />
            );
          })
        )}
      </RowGroup>

      <DangerZone />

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
