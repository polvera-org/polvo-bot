import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { GlobeIcon } from "@phosphor-icons/react/dist/csr/Globe";
import { KeyIcon } from "@phosphor-icons/react/dist/csr/Key";
import { LockIcon } from "@phosphor-icons/react/dist/csr/Lock";
import { PathIcon } from "@phosphor-icons/react/dist/csr/Path";
import { SlidersHorizontalIcon } from "@phosphor-icons/react/dist/csr/SlidersHorizontal";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import { UsersIcon } from "@phosphor-icons/react/dist/csr/Users";
import {
  AgentAvatar,
  Button,
  Checkbox,
  ConfirmDialog,
  FormField,
  FormStack,
  Icon,
  IconButton,
  Input,
  Menu,
  MenuItem,
  RowGroup,
  Select,
  Sheet,
  Textarea,
  useToast,
} from "@polvo/ui";
import {
  CREDENTIAL_PROXY_DEFAULTS,
  CREDENTIAL_PROXY_SPECS,
  CREDENTIAL_TYPES,
  matchCredentialProxyProvider,
  type CredentialProxyConfig,
  type CredentialProxyProvider,
  type CredentialType,
  type CredentialUpdateInput,
} from "@polvo/shared";
import { useState, type FormEvent } from "react";

import {
  ApiError,
  useAgents,
  useCreateCredential,
  useCredentials,
  useDeleteCredential,
  useUpdateAgent,
  useUpdateCredential,
  type Agent,
  type Credential,
} from "../../api";
import { AdvancedDisclosure } from "../../components/Disclosure";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { agentSeed } from "../../lib/agents";
import { money } from "./shared";
import "./settings.css";

/** The one key an owner is likely to want first. */
export const ROUTER_HOST = "openrouter.ai";
const ROUTER_UNLOCKS =
  "Lets polvo pick the best program for each job, helps write instructions, and lets every agent ask the web.";

/** The key behind every agent's "Search the web". */
export const SEARCH_HOST = "api.tavily.com";
const SEARCH_UNLOCKS = "Lets every agent search the web and cite what it finds.";

const TYPE_LABEL: Record<CredentialType, string> = {
  api_key: "A key (API key)",
  bearer: "A token",
  basic: "A username and password",
  oauth: "A sign-in token",
};

const PLUGIN_LABEL: Record<string, string> = {
  slack: "Slack",
  research: "Research",
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
  antigravity: "Antigravity",
  pi: "pi",
  crabagent: "crabagent",
  github: "GitHub",
  elevenlabs: "ElevenLabs",
};

type Kind = "router" | "search" | "openai" | "slack" | "other";
/** The words of the two optional extras' rows and sheets. */
export const ROUTER_LABEL =
  "Better answers about the web, and help writing instructions (OpenRouter)";
export const SEARCH_LABEL = "Web search (Tavily)";
const KINDS: Record<Kind, { label: string; name: string; host: string; type: CredentialType }> = {
  router: { label: ROUTER_LABEL, name: "OpenRouter", host: ROUTER_HOST, type: "api_key" },
  search: { label: SEARCH_LABEL, name: "Tavily", host: SEARCH_HOST, type: "api_key" },
  openai: {
    label: "OpenAI",
    name: "OpenAI",
    host: CREDENTIAL_PROXY_SPECS.openai.hosts[0]!,
    type: "api_key",
  },
  slack: { label: "Slack", name: "Slack", host: "slack.com", type: "bearer" },
  other: { label: "Another website or service", name: "", host: "", type: "api_key" },
};

/**
 * How to get a key of a known kind, as numbered steps: the account, the key, and pasting it. The
 * sheet then asks for that one field; everything else is fixed by the kind.
 */
const STEPS: Partial<Record<Kind, { site: string; url: string; copy: string }>> = {
  router: {
    site: "openrouter.ai",
    url: "https://openrouter.ai",
    copy: "Open Keys there and create a key. Copy it.",
  },
  search: {
    site: "tavily.com",
    url: "https://tavily.com",
    copy: "Copy the API key on its dashboard.",
  },
  openai: {
    site: "platform.openai.com",
    url: "https://platform.openai.com/api-keys",
    copy: "Create a secret key under API keys there. Copy it.",
  },
};

/** The kinds whose key goes through polvo's proxy: it may only ever name that provider's hosts. */
const KIND_PROVIDER: Partial<Record<Kind, CredentialProxyProvider>> = {
  router: "openrouter",
  openai: "openai",
};

/**
 * The other known kinds' own domain: their key may name it or its subdomains, never another
 * website, so a slip like api.tavly.com cannot send it elsewhere (#393).
 */
const KIND_DOMAIN: Partial<Record<Kind, string>> = {
  search: "tavily.com",
  slack: "slack.com",
};

/** A known kind's key naming a website outside its own domain, in words, or undefined. */
function domainProblem(hosts: string[], k: Kind): string | undefined {
  const domain = KIND_DOMAIN[k];
  if (!domain) return undefined;
  const inside = (h: string) => {
    const bare = h.replace(/^\*\./, "");
    return bare === domain || bare.endsWith(`.${domain}`);
  };
  return hosts.every(inside) ? undefined : `A ${KINDS[k].name} key goes only to ${domain}.`;
}

const credsOf = (a: Agent): string[] => a.credentialIds ?? [];

/** A key for OpenRouter (or a subdomain), the host the web tools match too. */
export const isRouterKey = (c: Pick<Credential, "allowedHosts">) =>
  c.allowedHosts.some((h) => /(^|\.)openrouter\.ai$/.test(h.toLowerCase().replace(/^\*\./, "")));
/** A Tavily key not tied to a plugin: the one the web search tool uses. */
export const isSearchKey = (c: Pick<Credential, "allowedHosts" | "pluginId">) =>
  !c.pluginId && !isRouterKey(c) && c.allowedHosts.some((h) => /(^|\.)tavily\.com$/.test(h));

/** What a key is for, in plain words. */
export function purposeOf(c: Credential): string {
  if (isRouterKey(c)) return "OpenRouter. " + ROUTER_UNLOCKS;
  if (isSearchKey(c)) return "Web search. " + SEARCH_UNLOCKS;
  const provider = matchCredentialProxyProvider(c);
  if (provider) {
    const { label } = CREDENTIAL_PROXY_SPECS[provider];
    return `${label}. Lets ticked agents' own code call ${label} without ever holding the key.`;
  }
  const plugin = c.pluginId ? (PLUGIN_LABEL[c.pluginId] ?? c.pluginId) : null;
  const where = c.allowedHosts.join(", ");
  return plugin ? `For the ${plugin} plugin, on ${where}` : `${TYPE_LABEL[c.type]} for ${where}`;
}

/** "3 hours ago" / "Never used". */
export function lastUsed(iso: string | null, now: number = Date.now()): string {
  if (!iso) return "Never used";
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  // The sentence around it is English, so the count is too: "3 hours ago", never "hace 3 horas".
  const ago = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  if (mins < 2) return "Last used just now";
  if (mins < 60) return `Last used ${ago(mins, "minute")}`;
  if (mins < 60 * 24) return `Last used ${ago(Math.round(mins / 60), "hour")}`;
  const days = Math.round(mins / 60 / 24);
  return days === 1 ? "Last used yesterday" : `Last used ${ago(days, "day")}`;
}

/**
 * What an agent never gets (AGT-5, docs/security.md "Keys granted to an agent"): the key itself.
 * polvo's own tools use it for the agent's runs, and for an inference key polvo's proxy attaches it
 * host-side to a run's requests (#330). No run holds it, under any name, in env or on disk.
 */
export const KEY_NOT_IN_RUNS =
  "An agent never sees a key you tick for it: no run holds it, in a variable or a file.";

/**
 * Plugins whose tools check an agent's grant before they use the key (their tools declare
 * `credentialSlots`). Every other plugin's key is the plugin's own, whoever is ticked.
 */
const GRANTED_TOOL_PLUGINS = new Set(["github", "research", "slack"]);

/** A key's place in the proxy: the provider it is attached for, or null for every other key. */
type KeyShape = Pick<Credential, "allowedHosts" | "pluginId" | "type">;

/** "OPENAI_BASE_URL (also OPENAI_API_BASE) and OPENAI_API_KEY", from the provider table. */
function proxyNames(provider: CredentialProxyProvider): string {
  const { baseUrlVars, apiKeyVar } = CREDENTIAL_PROXY_SPECS[provider];
  const [first, ...also] = baseUrlVars;
  return `${first}${also.length > 0 ? ` (also ${also.join(", ")})` : ""} and ${apiKeyVar}`;
}

/**
 * What ticking agents for this key gives them, in plain words, and that their runs never hold it.
 * An inference key (OpenRouter, OpenAI) also reaches their runs' own code through polvo's proxy,
 * under the names of the provider table: a per-run token, never the key.
 */
export function howAgentsGetIt(c: KeyShape): string {
  if (c.pluginId && !GRANTED_TOOL_PLUGINS.has(c.pluginId))
    return `The ${PLUGIN_LABEL[c.pluginId] ?? c.pluginId} plugin uses it itself; ticking agents changes nothing.`;
  const provider = matchCredentialProxyProvider(c);
  if (provider) {
    const { apiKeyVar } = CREDENTIAL_PROXY_SPECS[provider];
    const runs = `runs can call ${c.allowedHosts.join(", ")} through polvo's proxy with ${proxyNames(provider)}, from their next message.`;
    const lead = isRouterKey(c)
      ? `Ticked agents' web questions and calls use it, and their ${runs}`
      : `Ticked agents' ${runs}`;
    // The harnesses that keep these names to themselves (`Harness.reservedEnv`, #394): Codex its
    // own OpenAI sign-in (owner, 2026-12-08); crabagent on its own sandbox runs commands away from
    // the proxy, and on polvo's keeps the key variable of the provider it uses itself. pi's gate
    // lets the proxy's token through (#417).
    const crabagent = "crabagent runs on their own sandbox or on this provider";
    const caveat =
      provider === "openai"
        ? ` Codex runs don't get them yet, nor ${crabagent}.`
        : ` ${crabagent} don't get them yet.`;
    // The loopback proxy is a way out even with the network off (owner, 2026-12-08).
    const offline = " Runs with the network off still reach these domains through the proxy.";
    return `${lead} ${apiKeyVar} holds a token for that one run, never the key: an agent never sees the key itself.${offline}${caveat}`;
  }
  const use = c.pluginId
    ? `The ${PLUGIN_LABEL[c.pluginId] ?? c.pluginId} plugin's tools use it for the agents ticked here, from their next message.`
    : isRouterKey(c)
      ? "Ticked agents' web questions and calls use it, from their next message."
      : isSearchKey(c)
        ? "Ticked agents' web searches use it, from their next message."
        : "No tool uses a key for another website yet, so ticking agents gives them nothing for now.";
  return `${use} ${KEY_NOT_IN_RUNS}`;
}

/**
 * A proxied key's limits in words ("Up to 200 requests a run and 60 a minute"), defaults filled
 * in; null for a key the proxy never attaches.
 */
export function limitsOf(c: KeyShape & Pick<Credential, "proxy">): string | null {
  const provider = matchCredentialProxyProvider(c);
  if (!provider) return null;
  const p = c.proxy ?? {};
  const perRun = p.maxRequestsPerRun ?? CREDENTIAL_PROXY_DEFAULTS.maxRequestsPerRun;
  const perMinute = p.maxRequestsPerMinute ?? CREDENTIAL_PROXY_DEFAULTS.maxRequestsPerMinute;
  const requests = `Up to ${perRun} requests a run and ${perMinute} a minute`;
  if (!CREDENTIAL_PROXY_SPECS[provider].parseUsage) return requests;
  return p.maxRunSpendMicrousd
    ? `${requests}, and ${money(p.maxRunSpendMicrousd / 1_000_000)} a run`
    : `${requests}; spend counts against the run's budget`;
}

/** The hostname pattern of `@polvo/shared` (`credentialCreateInput.allowedHosts`). */
const HOST = /^(\*\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/;
const MAX_HOSTS = 20;

/** The addresses an owner typed, one per line or comma-separated: lower-cased, each once. */
export function parseHosts(text: string): string[] {
  return [
    ...new Set(
      text
        .split(/[\s,]+/)
        .map((h) => h.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}

/** What is wrong with a key's addresses, in words, or undefined. */
function hostsProblem(
  hosts: string[],
  provider: CredentialProxyProvider | null,
): string | undefined {
  if (hosts.length === 0) return "Write at least one address, like api.example.com.";
  const bad = hosts.find((h) => !HOST.test(h));
  if (bad !== undefined) return `Write addresses like api.example.com: "${bad}" is not one.`;
  if (hosts.length > MAX_HOSTS) return `At most ${MAX_HOSTS} addresses.`;
  if (!provider) return undefined;
  const spec = CREDENTIAL_PROXY_SPECS[provider];
  if (
    matchCredentialProxyProvider({ pluginId: null, type: "api_key", allowedHosts: hosts }) ===
    provider
  )
    return undefined;
  const plain = spec.hosts.find((h) => !h.startsWith("*."));
  const outside = hosts.some(
    (h) =>
      matchCredentialProxyProvider({
        pluginId: null,
        type: "api_key",
        allowedHosts: [h, plain ?? h],
      }) !== provider,
  );
  const an = /^[aeiou]/i.test(spec.label) ? "An" : "A";
  return outside
    ? `${an} ${spec.label} key goes only to ${spec.hosts.join(", ")}.`
    : `Add one plain address too, like ${plain}.`;
}

/** Who may use it: the agents that hold it, or the plugin that owns it. */
export function whoMayUse(c: Credential, agents: Agent[]): string {
  const names = agents.filter((a) => credsOf(a).includes(c.id)).map((a) => a.name);
  const parts: string[] = [];
  if (c.pluginId) parts.push(`the ${PLUGIN_LABEL[c.pluginId] ?? c.pluginId} plugin`);
  if (isRouterKey(c)) parts.push("polvo itself");
  // A web key is shared by every agent's web tools only while no agent holds it; once ticked, only
  // the agents that hold it use it (their web tools included).
  if (names.length === 0 && isSearchKey(c)) parts.push("every agent's web search");
  if (names.length === 0 && isRouterKey(c) && !c.pluginId) parts.push("every agent's web questions");
  if (names.length > 0) parts.push(names.join(", "));
  return parts.length > 0 ? `Who may use it: ${parts.join(" and ")}` : "No agent may use it yet";
}

/**
 * Route `/settings/credentials` ("Keys & logins"). Reassures first, offers the two optional
 * extras (OpenRouter, web search) as ready-made rows, then lists the rest by what each is for. A secret is write-only: once
 * saved it is gone from the screen and from this page's memory.
 */
export function CredentialsSettings() {
  const credentials = useCredentials();
  const agents = useAgents();
  const remove = useDeleteCredential();
  const { toast } = useToast();
  const [adding, setAdding] = useState<Kind | null>(null);
  const [replacing, setReplacing] = useState<Credential | null>(null);
  const [sharing, setSharing] = useState<Credential | null>(null);
  const [limiting, setLimiting] = useState<Credential | null>(null);
  const [removing, setRemoving] = useState<Credential | null>(null);

  const allAgents = agents.data ?? [];

  return (
    <PageScaffold
      title="Keys & logins"
      back="/settings"
      primaryAction={{ label: "Add a key", onClick: () => setAdding("other") }}
    >
      <p className="set-lede">
        <Icon icon={LockIcon} size={14} className="set-lede__icon" />
        Kept encrypted on this machine and never shown again once you save them. Agents only use the
        ones you allow, through polvo&apos;s own tools and proxy. {KEY_NOT_IN_RUNS}
      </p>
      <QueryView query={credentials} label="keys" isEmpty={() => false} empty={{ title: "" }}>
        {(list) => {
          const router = list.filter(isRouterKey);
          const search = list.filter(isSearchKey);
          const plugins = list.filter((c) => !isRouterKey(c) && c.pluginId);
          const tools = list.filter((c) => !isRouterKey(c) && !isSearchKey(c) && !c.pluginId);
          const row = (c: Credential) => (
            <div className="set-row" key={c.id}>
              <span className="set-row__lead">
                <span className="set-tile">
                  <Icon
                    icon={isRouterKey(c) ? PathIcon : isSearchKey(c) ? GlobeIcon : KeyIcon}
                    size={22}
                  />
                </span>
              </span>
              <div className="set-row__text">
                <span className="set-row__label">{c.name}</span>
                <span className="set-row__line">{purposeOf(c)}</span>
                {limitsOf(c) ? <span className="set-row__line">{limitsOf(c)}</span> : null}
                <span className="set-row__line">{whoMayUse(c, allAgents)}</span>
                <span className="set-row__line">{lastUsed(c.lastUsedAt)}</span>
              </div>
              <div className="set-row__end">
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setReplacing(c)}
                  aria-label={`Replace the secret of ${c.name}`}
                >
                  Replace
                </Button>
                <Menu
                  aria-label={`Actions for ${c.name}`}
                  trigger={(p) => (
                    <IconButton
                      {...p}
                      variant="ghost"
                      icon={<Icon icon={DotsThreeIcon} />}
                      aria-label={`More for ${c.name}`}
                    />
                  )}
                >
                  <MenuItem icon={<Icon icon={UsersIcon} />} onSelect={() => setSharing(c)}>
                    Who may use it
                  </MenuItem>
                  {c.pluginId ? null : (
                    <MenuItem
                      icon={<Icon icon={SlidersHorizontalIcon} />}
                      onSelect={() => setLimiting(c)}
                    >
                      Domains &amp; limits
                    </MenuItem>
                  )}
                  <MenuItem icon={<Icon icon={TrashIcon} />} danger onSelect={() => setRemoving(c)}>
                    Remove…
                  </MenuItem>
                </Menu>
              </div>
            </div>
          );
          return (
            <>
              <RowGroup title="Optional extras">
                {router.length > 0 ? (
                  router.map(row)
                ) : (
                  <div className="set-row">
                    <span className="set-row__lead">
                      <span className="set-tile">
                        <Icon icon={PathIcon} size={22} />
                      </span>
                    </span>
                    <div className="set-row__text">
                      <span className="set-row__label">{ROUTER_LABEL}</span>
                      <span className="set-row__line">{ROUTER_UNLOCKS}</span>
                      <span className="set-row__line">Not set up yet. Optional.</span>
                    </div>
                    <div className="set-row__end">
                      {/* An edged pill: the bar's "Add a key" is this screen's one ink button. */}
                      <Button size="sm" variant="secondary" onClick={() => setAdding("router")}>
                        Add key
                      </Button>
                    </div>
                  </div>
                )}
                {search.length > 0 ? (
                  search.map(row)
                ) : (
                  <div className="set-row">
                    <span className="set-row__lead">
                      <span className="set-tile">
                        <Icon icon={GlobeIcon} size={22} />
                      </span>
                    </span>
                    <div className="set-row__text">
                      <span className="set-row__label">{SEARCH_LABEL}</span>
                      <span className="set-row__line">{SEARCH_UNLOCKS}</span>
                      <span className="set-row__line">
                        Not set up yet. Without it, agents can't look things up online.
                      </span>
                    </div>
                    <div className="set-row__end">
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label="Add a web search key"
                        onClick={() => setAdding("search")}
                      >
                        Add key
                      </Button>
                    </div>
                  </div>
                )}
              </RowGroup>
              {plugins.length > 0 ? (
                <RowGroup title="For plugins">{plugins.map(row)}</RowGroup>
              ) : null}
              <RowGroup title="For agents' tools">
                {tools.length > 0 ? (
                  tools.map(row)
                ) : (
                  <div className="set-pad">
                    <p className="set-lede">
                      Nothing here yet. An OpenAI key here lets ticked agents&apos; own code call
                      OpenAI through polvo&apos;s proxy. No tool uses a key for another website yet:
                      such a key waits for one.
                    </p>
                    <div className="set-actions">
                      <Button variant="secondary" onClick={() => setAdding("other")}>
                        Add a key
                      </Button>
                    </div>
                  </div>
                )}
              </RowGroup>
            </>
          );
        }}
      </QueryView>

      <AddKeySheet kind={adding} onClose={() => setAdding(null)} agents={allAgents} />
      <ReplaceSheet credential={replacing} onClose={() => setReplacing(null)} />
      <ShareSheet credential={sharing} agents={allAgents} onClose={() => setSharing(null)} />
      <LimitsSheet credential={limiting} onClose={() => setLimiting(null)} />

      <ConfirmDialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={`Remove ${removing?.name ?? "this key"}?`}
        description={
          removing
            ? `${
                isRouterKey(removing)
                  ? "polvo will stop picking a program for each job, can't help write instructions, and agents can't ask the web. "
                  : isSearchKey(removing)
                    ? "Agents can no longer search the web. "
                    : removing.pluginId
                      ? `The ${PLUGIN_LABEL[removing.pluginId] ?? removing.pluginId} plugin stops working until you add a new key. `
                      : !allAgents.some((a) => credsOf(a).includes(removing.id))
                        ? "No agent uses it right now. "
                        : matchCredentialProxyProvider(removing)
                          ? `Ticked agents' runs can no longer call ${removing.allowedHosts.join(", ")}. `
                          : "No tool uses it yet, so no agent loses anything. "
              }The secret is deleted and can't be shown again.`
            : undefined
        }
        confirmLabel="Remove"
        irreversible
        loading={remove.isPending}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(removing.id, {
            onSuccess: () => {
              toast({ title: `${removing.name} removed`, variant: "success" });
              setRemoving(null);
            },
            onError: () => {
              toast({ title: "Couldn't remove it. Try again.", variant: "danger" });
              setRemoving(null);
            },
          });
        }}
      />
    </PageScaffold>
  );
}

/** Which agents may use a key: a short checklist, agents shown as themselves. */
function AgentChecks({
  agents,
  chosen,
  onChange,
}: {
  agents: Agent[];
  chosen: Set<string>;
  onChange: (next: Set<string>) => void;
}) {
  if (agents.length === 0)
    return <p className="set-lede">No agents yet. You can allow some later.</p>;
  return (
    <div className="set-checks">
      {agents.map((a) => (
        <Checkbox
          key={a.id}
          checked={chosen.has(a.id)}
          label={
            <span className="set-row__label">
              <AgentAvatar seed={agentSeed(a)} size="xs" /> {a.name}
            </span>
          }
          onChange={(e) => {
            const next = new Set(chosen);
            if (e.target.checked) next.add(a.id);
            else next.delete(a.id);
            onChange(next);
          }}
        />
      ))}
    </div>
  );
}

function AddKeySheet({
  kind,
  onClose,
  agents,
}: {
  kind: Kind | null;
  onClose: () => void;
  agents: Agent[];
}) {
  const create = useCreateCredential();
  const updateAgent = useUpdateAgent();
  const { toast } = useToast();
  const [picked, setPicked] = useState<Kind | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [hosts, setHosts] = useState<string | null>(null);
  const [type, setType] = useState<CredentialType | null>(null);
  const [secret, setSecret] = useState("");
  const [who, setWho] = useState<Set<string>>(new Set());
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);

  const k = picked ?? kind ?? "other";
  const preset = KINDS[k];
  // Opened from an extra's own row: the steps and one field. "Add a key" keeps every field.
  const fromRow = kind !== null && kind !== "other";
  const steps = STEPS[k];
  const nameV = name ?? preset.name;
  // A known kind starts on its own website; more may be added, and an inference key may only ever
  // name its provider's hosts, and any other known key only its own domain (#393).
  const hostsV = hosts ?? preset.host;
  const hostList = parseHosts(hostsV);
  const typeV = type ?? preset.type;
  const problems = {
    name: nameV.trim() === "",
    host: hostsProblem(hostList, KIND_PROVIDER[k] ?? null) ?? domainProblem(hostList, k),
    secret: secret === "",
  };

  const close = () => {
    setSecret("");
    setPicked(null);
    setName(null);
    setHosts(null);
    setType(null);
    setWho(new Set());
    setTried(false);
    onClose();
  };

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    setTried(true);
    if (problems.name || problems.host || problems.secret) return;
    setBusy(true);
    try {
      const made = await create.mutateAsync({
        name: nameV.trim(),
        type: typeV,
        allowedHosts: hostList,
        pluginId: k === "slack" ? "slack" : null,
        secret,
      });
      for (const a of agents.filter((x) => who.has(x.id)))
        await updateAgent.mutateAsync({
          id: a.id,
          patch: { credentialIds: [...credsOf(a), made.id] },
        });
      toast({
        title: `${made.name} saved`,
        description: "It won't be shown again.",
        variant: "success",
      });
      close();
    } catch (err) {
      toast({
        title:
          err instanceof ApiError
            ? err.message
            : "Couldn't save the key. Nothing was lost; try again.",
        variant: "danger",
      });
    } finally {
      setBusy(false);
    }
  }

  const nameField = (
    <Input
      label="Name"
      hint="So you can tell it apart later."
      value={nameV}
      error={tried && problems.name ? "Give it a name." : undefined}
      onChange={(e) => setName(e.target.value)}
    />
  );
  const whoField = (
    <FormField
      label="Who may use it?"
      optional
      description={howAgentsGetIt({
        allowedHosts: hostList,
        pluginId: k === "slack" ? "slack" : null,
        type: typeV,
      })}
    >
      <AgentChecks agents={agents} chosen={who} onChange={setWho} />
    </FormField>
  );

  return (
    <Sheet
      open={kind !== null}
      onClose={close}
      title={k === "other" ? "Add a key" : `Add the ${preset.name} key`}
      description="Kept encrypted on this machine. You won't see it again once saved."
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void submit()}>
            Save key
          </Button>
        </>
      }
    >
      <FormStack onSubmit={(e) => void submit(e)}>
        {fromRow ? null : (
          <Select
            label="What is it for?"
            options={(Object.keys(KINDS) as Kind[]).map((v) => ({ value: v, label: KINDS[v].label }))}
            value={k}
            onChange={(v) => {
              setPicked(v as Kind);
              setName(null);
              setHosts(null);
              setType(null);
            }}
          />
        )}
        {k === "router" ? <p className="set-lede">{ROUTER_UNLOCKS}</p> : null}
        {steps ? (
          <ol className="set-steps">
            <li>
              Make an account at{" "}
              <a href={steps.url} target="_blank" rel="noreferrer">
                {steps.site}
              </a>
              .
            </li>
            <li>{steps.copy}</li>
            <li>Paste it here.</li>
          </ol>
        ) : null}
        {fromRow ? null : nameField}
        {k === "other" ? (
          <Input
            label="Which website or service?"
            hint="Its address, like api.example.com; several with commas. The key is only ever used there."
            placeholder="api.example.com"
            value={hostsV}
            error={tried ? problems.host : undefined}
            onChange={(e) => setHosts(e.target.value)}
          />
        ) : null}
        <Input
          label="The secret"
          type="password"
          autoComplete="off"
          hint="Paste it here. Once saved, it is never shown again."
          value={secret}
          error={tried && problems.secret ? "Paste the key or token." : undefined}
          onChange={(e) => setSecret(e.target.value)}
        />
        {fromRow ? null : whoField}
        <AdvancedDisclosure
          changed={
            fromRow
              ? Number(nameV.trim() !== preset.name) + Number(hostList.join() !== preset.host)
              : undefined
          }
        >
          <div className="stack">
            {fromRow ? nameField : null}
            {fromRow ? whoField : null}
            {k === "other" ? null : (
              <Input
                label="Only on these websites"
                hint="Set by the kind of key; add more of its own with commas. It is only ever sent there."
                value={hostsV}
                error={tried ? problems.host : undefined}
                onChange={(e) => setHosts(e.target.value)}
              />
            )}
            <Select
              label="What kind of secret is it?"
              options={CREDENTIAL_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] }))}
              value={typeV}
              onChange={(v) => setType(v as CredentialType)}
            />
          </div>
        </AdvancedDisclosure>
      </FormStack>
    </Sheet>
  );
}

function ReplaceSheet({
  credential,
  onClose,
}: {
  credential: Credential | null;
  onClose: () => void;
}) {
  const update = useUpdateCredential();
  const { toast } = useToast();
  const [secret, setSecret] = useState("");
  const [tried, setTried] = useState(false);
  const close = () => {
    setSecret("");
    setTried(false);
    onClose();
  };
  function submit(e?: FormEvent) {
    e?.preventDefault();
    setTried(true);
    if (!credential || secret === "") return;
    update.mutate(
      { id: credential.id, patch: { secret } },
      {
        onSuccess: () => {
          toast({
            title: `${credential.name} replaced`,
            description: "The old secret is gone.",
            variant: "success",
          });
          close();
        },
        onError: (err) =>
          toast({
            title: err instanceof ApiError ? err.message : "Couldn't replace it. Try again.",
            variant: "danger",
          }),
      },
    );
  }
  return (
    <Sheet
      open={credential !== null}
      onClose={close}
      title={`Replace ${credential?.name ?? "the secret"}`}
      description="Paste the new secret. The old one stops working here as soon as you save."
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={update.isPending} onClick={() => submit()}>
            Replace
          </Button>
        </>
      }
    >
      <FormStack onSubmit={submit}>
        <Input
          label="The new secret"
          type="password"
          autoComplete="off"
          value={secret}
          error={tried && secret === "" ? "Paste the new key or token." : undefined}
          onChange={(e) => setSecret(e.target.value)}
        />
      </FormStack>
    </Sheet>
  );
}

function ShareSheet({
  credential,
  agents,
  onClose,
}: {
  credential: Credential | null;
  agents: Agent[];
  onClose: () => void;
}) {
  const updateAgent = useUpdateAgent();
  const { toast } = useToast();
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const [busy, setBusy] = useState(false);
  const current = new Set(
    credential ? agents.filter((a) => credsOf(a).includes(credential.id)).map((a) => a.id) : [],
  );
  const value = chosen ?? current;
  const close = () => {
    setChosen(null);
    onClose();
  };
  async function save() {
    if (!credential) return;
    setBusy(true);
    try {
      for (const a of agents) {
        const had = credsOf(a).includes(credential.id);
        const wants = value.has(a.id);
        if (had === wants) continue;
        await updateAgent.mutateAsync({
          id: a.id,
          patch: {
            credentialIds: wants
              ? [...credsOf(a), credential.id]
              : credsOf(a).filter((id) => id !== credential.id),
          },
        });
      }
      toast({ title: "Saved", variant: "success" });
      close();
    } catch {
      toast({ title: "Couldn't save that. Try again.", variant: "danger" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet
      open={credential !== null}
      onClose={close}
      title="Who may use it"
      description={
        credential
          ? howAgentsGetIt(credential) +
            (isSearchKey(credential) || (isRouterKey(credential) && !credential.pluginId)
              ? " While no agent is ticked, every agent's web tools share this key; tick some and only their web tools use it."
              : "")
          : undefined
      }
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <AgentChecks agents={agents} chosen={value} onChange={setChosen} />
    </Sheet>
  );
}

/** What is wrong with a typed cap, or undefined; blank is the default. */
function capProblem(text: string, ceiling: number, fallback: number): string | undefined {
  if (text.trim() === "") return undefined;
  const n = Number(text);
  return Number.isInteger(n) && n >= 1 && n <= ceiling
    ? undefined
    : `A whole number from 1 to ${ceiling}, or blank for ${fallback}.`;
}

/** What is wrong with a typed spend cap in dollars, or undefined; blank is no cap of its own. */
function spendProblem(text: string): string | undefined {
  if (text.trim() === "") return undefined;
  const micro = Math.round(Number(text) * 1_000_000);
  const ceiling = CREDENTIAL_PROXY_DEFAULTS.maxRunSpendMicrousdCeiling;
  return Number.isFinite(micro) && micro >= 1 && micro <= ceiling
    ? undefined
    : `An amount up to ${money(ceiling / 1_000_000)}, or blank to stay within the run's budget.`;
}

/**
 * "Domains & limits" of a key that belongs to no plugin: the addresses it may be sent to and, for
 * an inference key, the proxy's caps (#393). Caps left blank are the defaults; routes set through
 * the API are kept as they are. The API's own refusal is shown as it comes.
 */
function LimitsSheet({
  credential,
  onClose,
}: {
  credential: Credential | null;
  onClose: () => void;
}) {
  const update = useUpdateCredential();
  const { toast } = useToast();
  const [hosts, setHosts] = useState<string | null>(null);
  const [perRun, setPerRun] = useState<string | null>(null);
  const [perMinute, setPerMinute] = useState<string | null>(null);
  const [spend, setSpend] = useState<string | null>(null);
  const [tried, setTried] = useState(false);
  const provider = credential ? matchCredentialProxyProvider(credential) : null;
  const saved = credential?.proxy ?? {};
  const text = (n: number | null | undefined) => (n == null ? "" : String(n));
  const hostsV = hosts ?? credential?.allowedHosts.join("\n") ?? "";
  const perRunV = perRun ?? text(saved.maxRequestsPerRun);
  const perMinuteV = perMinute ?? text(saved.maxRequestsPerMinute);
  const spendV =
    spend ?? (saved.maxRunSpendMicrousd ? String(saved.maxRunSpendMicrousd / 1_000_000) : "");
  const metered = provider !== null && CREDENTIAL_PROXY_SPECS[provider].parseUsage;
  const D = CREDENTIAL_PROXY_DEFAULTS;
  const problems = {
    hosts: hostsProblem(parseHosts(hostsV), provider),
    perRun: capProblem(perRunV, D.maxRequestsPerRunCeiling, D.maxRequestsPerRun),
    perMinute: capProblem(perMinuteV, D.maxRequestsPerMinuteCeiling, D.maxRequestsPerMinute),
    spend: metered ? spendProblem(spendV) : undefined,
  };

  const close = () => {
    setHosts(null);
    setPerRun(null);
    setPerMinute(null);
    setSpend(null);
    setTried(false);
    onClose();
  };

  /** The key's proxy settings with the caps as typed; every other setting kept. */
  function proxyOf(): CredentialProxyConfig | null {
    const {
      maxRequestsPerRun: _run,
      maxRequestsPerMinute: _minute,
      maxRunSpendMicrousd: _spend,
      ...kept
    } = saved;
    const next: CredentialProxyConfig = { ...kept };
    if (perRunV.trim() !== "") next.maxRequestsPerRun = Number(perRunV);
    if (perMinuteV.trim() !== "") next.maxRequestsPerMinute = Number(perMinuteV);
    if (metered && spendV.trim() !== "")
      next.maxRunSpendMicrousd = Math.round(Number(spendV) * 1_000_000);
    return Object.keys(next).length > 0 ? next : null;
  }

  function submit(e?: FormEvent) {
    e?.preventDefault();
    setTried(true);
    if (!credential || Object.values(problems).some(Boolean)) return;
    const patch: CredentialUpdateInput = { allowedHosts: parseHosts(hostsV) };
    if (provider) patch.proxy = proxyOf();
    update.mutate(
      { id: credential.id, patch },
      {
        onSuccess: () => {
          toast({ title: `${credential.name} saved`, variant: "success" });
          close();
        },
        onError: (err) =>
          toast({
            title: err instanceof ApiError ? err.message : "Couldn't save that. Try again.",
            variant: "danger",
          }),
      },
    );
  }

  return (
    <Sheet
      open={credential !== null}
      onClose={close}
      title="Domains & limits"
      description={
        credential
          ? provider
            ? howAgentsGetIt(credential)
            : "The key is only ever sent to these addresses."
          : undefined
      }
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button variant="primary" loading={update.isPending} onClick={() => submit()}>
            Save
          </Button>
        </>
      }
    >
      <FormStack onSubmit={submit}>
        <Textarea
          label="Allowed domains"
          hint="One per line, or separated by commas."
          rows={3}
          autosize
          value={hostsV}
          error={tried ? problems.hosts : undefined}
          onChange={(e) => setHosts(e.target.value)}
        />
        {provider ? (
          <>
            <Input
              label="Most requests in one run"
              type="number"
              inputMode="numeric"
              min={1}
              max={D.maxRequestsPerRunCeiling}
              placeholder={String(D.maxRequestsPerRun)}
              hint={`Blank: ${D.maxRequestsPerRun}.`}
              value={perRunV}
              error={tried ? problems.perRun : undefined}
              onChange={(e) => setPerRun(e.target.value)}
            />
            <Input
              label="Most requests in a minute"
              type="number"
              inputMode="numeric"
              min={1}
              max={D.maxRequestsPerMinuteCeiling}
              placeholder={String(D.maxRequestsPerMinute)}
              hint={`Blank: ${D.maxRequestsPerMinute}.`}
              value={perMinuteV}
              error={tried ? problems.perMinute : undefined}
              onChange={(e) => setPerMinute(e.target.value)}
            />
            {metered ? (
              <Input
                label="Most spend in one run (USD)"
                type="number"
                inputMode="decimal"
                min={0.01}
                step={0.01}
                hint="Blank: only the run's own budget."
                value={spendV}
                error={tried ? problems.spend : undefined}
                onChange={(e) => setSpend(e.target.value)}
              />
            ) : null}
          </>
        ) : null}
      </FormStack>
    </Sheet>
  );
}
