import {
  Badge,
  Button,
  Dialog,
  IconButton,
  Input,
  ListGroup,
  ListRow,
  Select,
  useToast,
} from "@polvo/ui";
import { CREDENTIAL_TYPES, type CredentialType } from "@polvo/shared";
import { KeyRound, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";

import { ApiError, useCreateCredential, useCredentials, useDeleteCredential } from "../../api";
import { QueryView } from "../../components/QueryView";
import { relativeDay } from "../../lib/dates";
import { PageScaffold } from "../../components/PageScaffold";

import "./settings.css";

const TYPE_LABEL: Record<CredentialType, string> = {
  api_key: "API key",
  bearer: "Bearer token",
  basic: "Username and password",
  oauth: "OAuth",
};

/**
 * Route `/settings/credentials`: secrets agents may use, by host. Only metadata comes back from
 * the server; the secret is write-only and never shown again.
 */
export function CredentialsSettings() {
  const credentials = useCredentials();
  const remove = useDeleteCredential();
  const [adding, setAdding] = useState(false);
  return (
    <PageScaffold
      title="Keys & logins"
      back="/settings"
      description="What your agents sign in with: API keys, tokens, passwords. Agents never see them; polvo attaches them only to the sites you allow."
      primaryAction={{ label: "Add a key", onClick: () => setAdding(true) }}
    >
      <QueryView
        query={credentials}
        label="credentials"
        empty={{ icon: <KeyRound />, title: "No credentials yet" }}
      >
        {(list) => (
          <ListGroup sticky={false}>
            {list.map((c) => (
              <ListRow
                key={c.id}
                title={c.name}
                subtitle={c.allowedHosts.join(", ")}
                signals={[<Badge key="t">{TYPE_LABEL[c.type]}</Badge>]}
                trailing={
                  <>
                    <span className="text-muted">
                      {c.lastUsedAt
                        ? `Used ${relativeDay(c.lastUsedAt).toLowerCase()}`
                        : "Never used"}
                    </span>
                    <IconButton
                      size="sm"
                      variant="ghost"
                      icon={<Trash2 />}
                      aria-label={`Remove ${c.name}`}
                      onClick={() => remove.mutate(c.id)}
                    />
                  </>
                }
              />
            ))}
          </ListGroup>
        )}
      </QueryView>
      <AddCredentialDialog open={adding} onClose={() => setAdding(false)} />
    </PageScaffold>
  );
}

function AddCredentialDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const create = useCreateCredential();
  const toast = useToast();
  const [name, setName] = useState("");
  const [type, setType] = useState<CredentialType>("api_key");
  const [hosts, setHosts] = useState("");
  const [secret, setSecret] = useState("");

  function submit(e: FormEvent) {
    e.preventDefault();
    create.mutate(
      {
        name: name.trim(),
        type,
        allowedHosts: hosts.split(/[\s,]+/).filter(Boolean),
        secret,
      },
      {
        onSuccess: () => {
          setName("");
          setHosts("");
          setSecret("");
          onClose();
        },
        onError: (err) =>
          toast.toast({
            title: err instanceof ApiError ? err.message : "Couldn't save the credential.",
            variant: "danger",
          }),
      },
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Add credential"
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="add-credential"
            variant="primary"
            loading={create.isPending}
            disabled={name.trim() === "" || hosts.trim() === "" || secret === ""}
          >
            Save
          </Button>
        </>
      }
    >
      <form id="add-credential" className="stack" onSubmit={submit}>
        <Input label="Name" value={name} onChange={(e) => setName(e.target.value)} required />
        <Select
          label="Type"
          options={CREDENTIAL_TYPES.map((t) => ({ value: t, label: TYPE_LABEL[t] }))}
          value={type}
          onChange={(v) => setType(v as CredentialType)}
        />
        <Input
          label="Allowed hosts"
          hint="Comma separated, e.g. api.example.com"
          value={hosts}
          onChange={(e) => setHosts(e.target.value)}
          required
        />
        <Input
          label="Secret"
          type="password"
          autoComplete="off"
          hint="Stored by the host. It is never shown again."
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          required
        />
      </form>
    </Dialog>
  );
}
