import { CurrencyDollarIcon } from "@phosphor-icons/react/dist/csr/CurrencyDollar";
import { PercentIcon } from "@phosphor-icons/react/dist/csr/Percent";
import { TreeStructureIcon } from "@phosphor-icons/react/dist/csr/TreeStructure";
import { Button, Icon, Input, RowGroup, Switch } from "@polvo/ui";
import { CREDENTIAL_PROXY_SPECS, matchCredentialProxyProvider } from "@polvo/shared";

import {
  useAgentEditorOptions,
  useBudget,
  useCredentials,
  useHarnesses,
  useWorkspaces,
  type Credential,
} from "../../../api";
import { AdvancedDisclosure } from "../../../components/Disclosure";
import { LinkRow } from "../../../components/LinkRow";
import { WarnLine } from "../../../components/WarnLine";
import { FolderPicker } from "./FolderPicker";
import { MainAgentRow } from "./MainAgentRow";
import { AUTONOMY_GUARANTEE, autonomyBlock, inheritedCompactAt, takesCompactTarget } from "./form";
import type { EditorForm, FormErrors } from "./form";

/**
 * Where a key may go, and for an inference key the names its runs get from polvo's proxy (#330):
 * a per-run token, never the key. Some harnesses keep those names to themselves
 * (`Harness.reservedEnv`, #394): Codex its own OpenAI sign-in (owner, 2026-12-08), crabagent on
 * its own sandbox both, and on polvo's the provider it uses itself; pi keeps none (its gate lets
 * the proxy's token through, #417). Said for that harness, and as a caveat while none is chosen.
 */
function keyLine(c: Credential, harness: string): string {
  const where = `Only for ${c.allowedHosts.join(", ")}`;
  const provider = matchCredentialProxyProvider(c);
  if (!provider) return where;
  const { baseUrlVars, apiKeyVar } = CREDENTIAL_PROXY_SPECS[provider];
  if (provider === "openai" && harness === "codex") return `${where}. Codex runs don't get OPENAI_* yet.`;
  const line = `${where}. Its runs get ${baseUrlVars[0]} and ${apiKeyVar}: a token, never the key.`;
  if (harness === "crabagent")
    return `${line} Not on crabagent's own sandbox, or when crabagent uses this provider itself.`;
  if (harness !== "") return line;
  const crabagent = "crabagent runs on their own sandbox or on this provider";
  return provider === "openai"
    ? `${line} Codex runs don't get them yet, nor ${crabagent}.`
    : `${line} ${crabagent} don't get them yet.`;
}

/**
 * Long conversations (#644): the agent's own compaction target. Shown for a harness that takes one
 * (its models carry a target), or while one is saved, so it can be cleared; the hint says what an
 * empty field stands for.
 */
function CompactAtRow({
  program,
  harnessName,
  form,
  errors,
  onChange,
}: {
  program: Parameters<typeof takesCompactTarget>[0];
  harnessName: string | undefined;
  form: EditorForm;
  errors: FormErrors;
  onChange: (patch: Partial<EditorForm>) => void;
}) {
  const takesTarget = takesCompactTarget(program);
  if (!takesTarget && form.compactAt.trim() === "") return null;
  return (
    <RowGroup
      title="Long conversations"
      note={
        takesTarget
          ? `When a conversation fills this share of the model's context window, ${harnessName ?? "the harness"} compacts it: the older part becomes a summary so the work can go on. Lower keeps each request smaller; 100 waits until it no longer fits.`
          : `${harnessName ?? "The harness polvo picks"} compacts on its own and takes no target, so this is not used. Clear it, or pick an engine that takes one, like crabagent.`
      }
    >
      <div className="agent-editor__compact">
        <Input
          label="Compact at (% of the context window)"
          hint={inheritedCompactAt(program, form.model)}
          inputMode="numeric"
          leadingIcon={<Icon icon={PercentIcon} />}
          value={form.compactAt}
          error={errors.compactAt}
          onChange={(e) => onChange({ compactAt: e.target.value })}
        />
      </div>
      {form.compactAt.trim() !== "" ? (
        <div className="agent-editor__aside">
          <Button variant="ghost" size="sm" onClick={() => onChange({ compactAt: "" })}>
            Use the model's default
          </Button>
        </div>
      ) : null}
    </RowGroup>
  );
}

/**
 * Advanced, closed unless asked for. Every row has a default that works and one line of help.
 * The engine and model are first on the page, not here. Tools and logins live only here.
 */
export function AdvancedSection({
  form,
  errors,
  defaultOpen,
  canManageDiagnostics,
  onChange,
  onLeaveTo,
  agentId,
}: {
  /** The agent being edited; absent while making a new one. */
  agentId?: string;
  form: EditorForm;
  errors: FormErrors;
  defaultOpen: boolean;
  canManageDiagnostics: boolean;
  onChange: (patch: Partial<EditorForm>) => void;
  /** Go somewhere else (add a folder or a key) without losing this draft. */
  onLeaveTo: (path: string) => void;
}) {
  const workspaces = useWorkspaces().data ?? [];
  const harnesses = useHarnesses().data ?? [];
  const credentials = useCredentials().data ?? [];
  const budget = useBudget().data;
  const options = useAgentEditorOptions().data;
  const tools = options?.tools ?? [];
  // Harnesses as this machine has them; the space's list is the fallback while those load.
  const programs =
    options?.programs && options.programs.length > 0
      ? options.programs.filter((p) => p.enabled || p.id === form.harness)
      : harnesses.map((h) => ({ ...h, enabled: true, ready: true, reason: null }));
  const harness = programs.find((h) => h.id === form.harness);
  const program = options?.programs.find((p) => p.id === form.harness);
  const autonomyBlocked = autonomyBlock(program, options?.autonomy);
  const toggle = (list: string[], id: string, on: boolean) =>
    on ? [...list, id] : list.filter((x) => x !== id);
  const spaceLimit = (n: number | null | undefined) =>
    n == null ? "Leave empty for no limit." : `Leave empty to use the space's limit ($${n}).`;

  return (
    <AdvancedDisclosure defaultOpen={defaultOpen}>
      <div className="agent-editor__advanced">
        <RowGroup
          title="Where it works"
          note={
            harness &&
            "manyFolders" in harness &&
            harness.manyFolders === false &&
            form.extraWorkspaceIds.length > 0
              ? `${harness.name} works in the default folder only. The other folders are used with a harness that can reach more than one, like Claude Code.`
              : "Folders or code projects the agent may use. Each chat starts in the default one; the agent picks the folder the conversation is about. Scratch, an empty folder per chat, is always there and is the default until you pick another."
          }
        >
          <FolderPicker
            workspaces={workspaces}
            defaultId={form.workspaceId}
            extras={form.extraWorkspaceIds}
            onChange={(workspaceId, extraWorkspaceIds) =>
              onChange({ workspaceId, extraWorkspaceIds })
            }
          />
          <div className="agent-editor__aside">
            <Button variant="ghost" size="sm" onClick={() => onLeaveTo("/settings/workspaces")}>
              Add a folder
            </Button>
          </div>
        </RowGroup>

        <RowGroup title="Spending" note="When a limit is reached the agent stops and asks you.">
          <div className="agent-editor__money">
            <Input
              label="Most for one run"
              hint={spaceLimit(budget?.perRunLimitUsd)}
              inputMode="decimal"
              leadingIcon={<Icon icon={CurrencyDollarIcon} />}
              value={form.perRunLimit}
              error={errors.perRunLimit}
              onChange={(e) => onChange({ perRunLimit: e.target.value })}
            />
            <Input
              label="Most per month"
              hint="Leave empty to use the space's limit."
              inputMode="decimal"
              leadingIcon={<Icon icon={CurrencyDollarIcon} />}
              value={form.monthlyLimit}
              error={errors.monthlyLimit}
              onChange={(e) => onChange({ monthlyLimit: e.target.value })}
            />
          </div>
        </RowGroup>

        <CompactAtRow
          program={program}
          harnessName={harness?.name}
          form={form}
          errors={errors}
          onChange={onChange}
        />

        <RowGroup
          title="What it may use"
          note="Anything not switched on is not offered to it at all."
        >
          {tools.map((t) =>
            t.alwaysOn ? (
              // Every agent has it: shown on, and not something to switch off per agent.
              <Switch key={t.id} label={t.label} description={t.description} checked disabled />
            ) : (
              <Switch
                key={t.id}
                label={t.label}
                description={t.description}
                checked={form.tools.includes(t.id)}
                onCheckedChange={(on) => onChange({ tools: toggle(form.tools, t.id, on) })}
              />
            ),
          )}
          {canManageDiagnostics ? (
            <Switch
              label="Can read Polvo's diagnostics"
              description="Read-only snapshots of server logs, this space's runs and chats, automation and review records, updates, plugin health and per-request usage. Secrets are redacted. Only this space's records are visible."
              checked={form.canReadDiagnostics}
              onCheckedChange={(on) => onChange({ canReadDiagnostics: on })}
            />
          ) : null}
        </RowGroup>

        <RowGroup
          title="Keys & logins it may use"
          note="polvo's tools and proxy use these for it. It never sees the secret itself."
        >
          {credentials.length === 0 ? (
            <p className="agent-editor__muted agent-editor__pad">No keys or logins saved yet.</p>
          ) : (
            credentials.map((c) => (
              <Switch
                key={c.id}
                label={c.name}
                description={keyLine(c, form.harness)}
                checked={form.credentialIds.includes(c.id)}
                onCheckedChange={(on) =>
                  onChange({ credentialIds: toggle(form.credentialIds, c.id, on) })
                }
              />
            ))
          )}
          <div className="agent-editor__aside">
            <Button variant="ghost" size="sm" onClick={() => onLeaveTo("/settings/credentials")}>
              Add a key
            </Button>
          </div>
        </RowGroup>

        <RowGroup
          title="Asking first"
          note={
            autonomyBlocked && !form.autonomy
              ? `Not available. ${autonomyBlocked}`
              : autonomyBlocked
                ? `On, but its runs ask as usual for now. ${autonomyBlocked}`
                : form.autonomy && !form.harness
                  ? "Each run decides once polvo picks its harness: on Claude Code it works without asking, on a harness that cannot it asks as usual and says so in the chat."
                  : form.autonomy
                    ? "Each run says in the chat whether it worked without asking."
                    : "Off: it asks before commands and edits that its harness would ask about."
          }
        >
          <Switch
            label="Work without asking"
            description={AUTONOMY_GUARANTEE}
            checked={form.autonomy}
            // Off is always allowed; on only where the harness and this server can.
            disabled={!form.autonomy && autonomyBlocked !== null}
            onCheckedChange={(on) => onChange({ autonomy: on })}
          />
          {/* A harness that holds the space's sign-in while it works without asking: said on or off. */}
          {program?.autonomyWarning ? (
            <div className="agent-editor__aside">
              <WarnLine>{program.autonomyWarning}</WarnLine>
            </div>
          ) : null}
        </RowGroup>

        <RowGroup title="Who it works with">
          <Switch
            label="Show it in my chats"
            description="Off: only other agents can ask it for help."
            checked={form.directChat}
            onCheckedChange={(on) => onChange({ directChat: on })}
          />
          <Switch
            label="Can lead"
            description="Starts helper chats in the background and merges their work, within the limits in Settings, Advanced, Helpers and merging."
            checked={form.canLead}
            onCheckedChange={(on) => onChange({ canLead: on })}
          />
          {/* A new agent is not saved yet, so it cannot be the main agent: no row. */}
          {agentId ? <MainAgentRow agentId={agentId} form={form} onChange={onChange} /> : null}
          {/* The team screen opens on this agent. A new one is not there yet, so no row. */}
          {agentId ? (
            <LinkRow
              to={`/team?agent=${agentId}`}
              icon={<Icon icon={TreeStructureIcon} />}
              label="Who it can hand work to"
              description="Set on the team screen, where you see everyone at once."
            />
          ) : null}
        </RowGroup>
      </div>
    </AdvancedDisclosure>
  );
}
