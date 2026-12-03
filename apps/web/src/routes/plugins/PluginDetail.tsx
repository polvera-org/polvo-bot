import { PuzzlePieceIcon } from "@phosphor-icons/react/dist/csr/PuzzlePiece";
import {
  Banner,
  Button,
  EmptyState,
  FormField,
  Icon,
  RowGroup,
  SkeletonList,
  Switch,
  useToast,
} from "@polvo/ui";
import { useState } from "react";
import { useParams } from "react-router";

import {
  ApiError,
  canPretendPluginStates,
  pluginIssues,
  useAgents,
  useAutomations,
  useMarket,
  usePlugins,
  useSpaces,
  useUpdatePlugin,
  type Plugin,
} from "../../api";
import { LeaveGuard } from "../../components/LeaveGuard";
import { PageScaffold } from "../../components/PageScaffold";
import { HarnessInstall } from "../../components/programs/HarnessInstall";
import { HarnessSignIn, useSignInFor } from "../../components/programs/HarnessSignIn";
import { Section } from "../../components/Section";
import { useActiveSpaceId } from "../../state/activeSpace";
import { Brought } from "./Brought";
import { DemoStates } from "./DemoStates";
import { SwitchOffDialog } from "./Dialogs";
import { hasImpact, impactOf, joinNames, markOf, PluginIcon, Rich, type Impact } from "./model";
import { SchemaForm } from "./SchemaForm";
import { SetupGuide } from "./SetupGuide";
import { useSchemaForm } from "./formState";
import { StatusPanel } from "./StatusPanel";
import "./plugins.css";

/** Route `/plugins/:pluginId`: what a plugin adds, whether it works, and what it needs. */
export function PluginDetail() {
  const { pluginId = "" } = useParams();
  // Live: a setting the server switches off shows off here without a reload.
  const plugins = usePlugins({ live: true });
  const plugin = plugins.data?.find((p) => p.id === pluginId);

  if (plugin && plugins.data) return <Loaded key={plugin.id} plugin={plugin} all={plugins.data} />;
  return (
    <PageScaffold title="Plugin" back="/plugins">
      {plugins.isPending ? (
        <SkeletonList label="Loading the plugin" />
      ) : plugins.isError ? (
        <Banner
          tone="danger"
          title="Couldn't load this plugin."
          action={
            <Button size="sm" onClick={() => void plugins.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <EmptyState
          icon={<Icon icon={PuzzlePieceIcon} size={40} weight="regular" />}
          title="That plugin is not part of polvo"
          description="Plugins come with the app. Go back to the list to see the ones there are."
        />
      )}
    </PageScaffold>
  );
}

function Loaded({ plugin, all }: { plugin: Plugin; all: Plugin[] }) {
  const { toast } = useToast();
  const update = useUpdatePlugin();
  const agents = useAgents();
  const automations = useAutomations();
  const market = useMarket();
  const spaces = useSpaces();
  const spaceId = useActiveSpaceId();
  const spaceName = spaces.data?.find((s) => s.id === spaceId)?.name ?? "this space";
  const form = useSchemaForm(plugin);
  // Where the server can sign the CLI in, that leads; pasting a token is tucked away below it.
  const signIn = useSignInFor(plugin);
  const [saving, setSaving] = useState(false);
  const [confirmOff, setConfirmOff] = useState<Impact | null>(null);
  const m = markOf(plugin);
  const on = plugin.state.enabled;

  const apply = (next: boolean) => {
    const toAdd = next
      ? plugin.contributes.bundles
          .map((id) => market.data?.find((e) => e.id === id))
          .filter((e) => e && !e.installed)
          .map((e) => e?.name ?? "")
      : [];
    update.mutate(
      { id: plugin.id, patch: { enabled: next } },
      {
        onSuccess: (dto) => {
          setConfirmOff(null);
          if (!next) {
            const lost = impactOf(
              plugin,
              all,
              agents.data ?? [],
              automations.data ?? [],
            ).automations;
            toast({
              title: `${plugin.name} is off`,
              description:
                lost.length > 0
                  ? `${lost.length === 1 ? "1 automation was" : `${lost.length} automations were`} switched off with it.`
                  : "Your settings are kept.",
              action: { label: "Undo", onClick: () => apply(true) },
            });
            return;
          }
          const health = dto.status.health;
          const added = toAdd.length > 0 ? ` Added ${joinNames(toAdd)}.` : "";
          if (health && health.status !== "ok")
            toast({
              title: `${plugin.name} is on, but it needs attention`,
              description: `${health.message}${added}`,
              variant: "warning",
              duration: 8000,
            });
          else
            toast({
              title: `${plugin.name} is on`,
              description: added.trim() || undefined,
              variant: "success",
            });
        },
        onError: (err) => {
          setConfirmOff(null);
          toast({
            title: err instanceof ApiError ? err.message : `Couldn't change ${plugin.name}.`,
            description: "Nothing changed.",
            variant: "danger",
          });
        },
      },
    );
  };

  const toggle = (next: boolean) => {
    if (!next) {
      const impact = impactOf(plugin, all, agents.data ?? [], automations.data ?? []);
      if (hasImpact(impact)) {
        setConfirmOff(impact);
        return;
      }
    }
    apply(next);
  };

  const focusProblem = () =>
    requestAnimationFrame(() =>
      document.querySelector<HTMLElement>(".schema-form [aria-invalid='true']")?.focus(),
    );

  const save = async () => {
    const { patch, issues } = form.build();
    if (Object.keys(issues).length > 0) {
      form.setIssues(issues);
      focusProblem();
      return;
    }
    setSaving(true);
    try {
      const dto = await update.mutateAsync({ id: plugin.id, patch });
      form.afterSave();
      toast({
        title: "Saved",
        description: on ? dto.status.health?.message : undefined,
        variant: "success",
      });
    } catch (err) {
      const found = pluginIssues(err);
      if (Object.keys(found).length > 0) {
        form.setIssues(found);
        toast({
          title: "Some settings need another look",
          description: "They are marked below. What you typed is still there.",
          variant: "danger",
        });
        focusProblem();
      } else {
        toast({
          title: err instanceof ApiError ? err.message : "Couldn't save the settings.",
          description: "What you typed is still there.",
          variant: "danger",
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const footer = form.dirty ? (
    <div className="plugin__footer">
      <span className="plugin__footer-note">You have unsaved changes.</span>
      <Button variant="ghost" onClick={form.discard} disabled={saving}>
        Discard changes
      </Button>
      <Button variant="primary" loading={saving} onClick={() => void save()}>
        Save settings
      </Button>
    </div>
  ) : undefined;

  const subtitle = m.label;

  return (
    <PageScaffold
      title={plugin.name}
      back="/plugins"
      subtitle={subtitle}
      media={<PluginIcon id={plugin.id} icon={plugin.icon} />}
      footer={footer}
    >
      <div className="plugin">
        <p className="plugin__intro">{plugin.description}</p>

        <RowGroup>
          <FormField
            layout="row"
            label={on ? `Switched on in ${spaceName}` : `Switched off in ${spaceName}`}
            description={
              on
                ? m.mark === "attention"
                  ? "It is on, but it is not working yet. See below."
                  : "Your agents here can use it."
                : plugin.contributes.bundles.length > 0
                  ? "Switch it on to give your agents these abilities. Ready-made things come with it."
                  : "Switch it on to give your agents these abilities."
            }
          >
            {(ids) => (
              <Switch
                aria-label={plugin.name}
                aria-describedby={ids.describedBy}
                checked={on}
                disabled={update.isPending && update.variables?.patch.enabled !== undefined}
                onCheckedChange={toggle}
              />
            )}
          </FormField>
        </RowGroup>

        <Section title="What it adds" id="adds">
          {plugin.abilities.length > 0 ? (
            <div>
              <p className="plugin__lead-in">Your agents can:</p>
              <ul className="plugin__abilities">
                {plugin.abilities.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <Brought plugin={plugin} />
        </Section>

        <Section title="Is it working?" id="status">
          <HarnessInstall plugin={plugin} />
          <StatusPanel plugin={plugin} />
        </Section>

        <Section
          title="What it needs from you"
          id="needs"
          description={
            plugin.needs.length > 0 ? (
              <ul className="plugin__needs">
                {plugin.needs.map((n) => (
                  <li key={n}>
                    <Rich text={n} />
                  </li>
                ))}
              </ul>
            ) : undefined
          }
        >
          <SetupGuide plugin={plugin} />
          {signIn ? <HarnessSignIn plugin={plugin} signIn={signIn} /> : null}
          {plugin.settings.fields.length > 0 ? (
            <SchemaForm
              plugin={plugin}
              form={form}
              onSubmit={() => void save()}
              tucked={
                // A sign-in kept as a login file (Codex, Antigravity) fills no field: the API key
                // beside it is another way to pay, so it stays in the open.
                signIn?.available && signIn.slot
                  ? { keys: [signIn.slot], summary: "Paste a token instead" }
                  : undefined
              }
            />
          ) : (
            <p className="plugin__quiet">Nothing to set up. It works as soon as it is on.</p>
          )}
        </Section>

        {canPretendPluginStates() ? <DemoStates plugin={plugin} /> : null}

        <p className="plugin__about">Comes with polvo. Version {plugin.version}.</p>
      </div>

      <SwitchOffDialog
        plugin={plugin}
        impact={confirmOff}
        busy={update.isPending}
        onClose={() => setConfirmOff(null)}
        onConfirm={() => apply(false)}
      />
      <LeaveGuard
        dirty={form.dirty}
        description="The changes you made to these settings will be lost. Keys you typed are not kept anywhere."
      />
    </PageScaffold>
  );
}
