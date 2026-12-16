import { ChatCircleIcon } from "@phosphor-icons/react/dist/csr/ChatCircle";
import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { DotsThreeIcon } from "@phosphor-icons/react/dist/csr/DotsThree";
import { PencilSimpleIcon } from "@phosphor-icons/react/dist/csr/PencilSimple";
import { SparkleIcon } from "@phosphor-icons/react/dist/csr/Sparkle";
import { TrashIcon } from "@phosphor-icons/react/dist/csr/Trash";
import {
  AgentAvatar,
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  Icon,
  IconButton,
  Menu,
  MenuItem,
  MenuSeparator,
  NavRow,
  Sheet,
  SkeletonList,
  Banner,
  Markdown,
  useToast,
} from "@polvo/ui";
import { useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";

import {
  ApiError,
  useDuplicateSkill,
  useInvalidateSpace,
  useDeleteSkill,
  useMarket,
  useSkill,
  useSkills,
  type Agent,
  type Skill,
} from "../../api";
import { PageScaffold } from "../../components/PageScaffold";
import { agentSeed } from "../../lib/agents";
import { formatStamp, relativeDay } from "../../lib/dates";
import { useMessageAgent } from "../../lib/messageAgent";
import { skillTitle } from "../../lib/skills";
import { useFailureToast } from "../../lib/toasts";
import { listingPath } from "../market/lib";
import {
  copyName,
  headingsOf,
  listingOf,
  nameList,
  ORIGIN_LABEL,
  originOf,
  updateFor,
  wantsOutline,
} from "./lib";
import { Outline } from "./Outline";
import { UpdateNotice } from "./UpdateNotice";
import { useHolders } from "./useHolders";
import { WhoHasIt } from "./WhoHasIt";
import "./skills.css";

/** Route `/skills/:skillId`: the skill as a document, who has it, and where it came from. Edit is the one action. */
export function SkillDetail() {
  const { skillId = "" } = useParams();
  const query = useSkill(skillId);
  const navigate = useNavigate();
  const skill = query.data;
  const gone = query.error instanceof ApiError && query.error.status === 404;

  return (
    <PageScaffold
      title={skill ? skillTitle(skill.name) : "Skill"}
      back="/skills"
      width="wide"
      actions={
        skill ? (
          <Button
            variant="primary"
            size="sm"
            leadingIcon={<Icon icon={PencilSimpleIcon} />}
            onClick={() => void navigate(`/skills/${skill.id}/edit`)}
          >
            Edit
          </Button>
        ) : null
      }
    >
      {query.isPending ? (
        <SkeletonList label="Loading this skill" />
      ) : gone ? (
        <EmptyState
          icon={<Icon icon={SparkleIcon} />}
          title="This skill is gone"
          description="It may have been deleted. Your other skills are still there."
          action={
            <Button variant="primary" onClick={() => void navigate("/skills", { replace: true })}>
              See your skills
            </Button>
          }
        />
      ) : query.isError || !skill ? (
        <Banner
          tone="danger"
          title="Couldn't load this skill."
          action={
            <Button size="sm" onClick={() => void query.refetch()}>
              Try again
            </Button>
          }
        />
      ) : (
        <SkillPage skill={skill} />
      )}
    </PageScaffold>
  );
}

function SkillPage({ skill }: { skill: Skill }) {
  const navigate = useNavigate();
  const { toast } = useToast();
  const failed = useFailureToast();
  const pageRef = useRef<HTMLElement>(null);
  const holders = useHolders(skill);
  const market = useMarket().data ?? [];
  const skills = useSkills().data ?? [];
  const chat = useMessageAgent();
  const remove = useDeleteSkill();
  const copyOf = useDuplicateSkill();
  const invalidate = useInvalidateSpace();

  const [giving, setGiving] = useState(false);
  const [trying, setTrying] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const origin = originOf(skill);
  const listing = listingOf(skill, market);
  const update = updateFor(skill, market);
  const headings = useMemo(() => headingsOf(skill.body), [skill.body]);
  const outline = wantsOutline(skill.body);
  const hasBody = skill.body.trim().length > 0;

  const duplicate = async () => {
    try {
      // The server copies the support files too: the app never holds their content.
      const copy = await copyOf.mutateAsync({
        id: skill.id,
        name: copyName(skill.name, new Set(skills.map((s) => s.name))),
      });
      // A copy is made to be changed, so it opens where it can be.
      toast({ title: `Made a copy: ${skillTitle(copy.name)}` });
      void navigate(`/skills/${copy.id}/edit`);
    } catch {
      failed("Couldn't make a copy.", () => void duplicate());
    }
  };

  // Its main chat (made now if it has none yet); an agent only other agents ask has its page.
  const tryWith = (agent: Agent) => {
    if (agent.directChat) chat.message(agent.id);
    else void navigate(`/agents/${agent.id}`);
  };
  const onTry = () => {
    const [only] = holders.holders;
    if (holders.holders.length === 1 && only) tryWith(only);
    else setTrying(true);
  };

  const losing = holders.holders.map((a) => a.name);
  const title = skillTitle(skill.name);

  return (
    <div className="skill-page">
      <div className="skill-page__top">
        <div className="skill-glance">
          <p className="skill-glance__label">An agent sees this line first</p>
          <p className="skill-glance__line">{skill.description}</p>
        </div>
        <Menu
          aria-label="More about this skill"
          trigger={(p) => (
            <IconButton
              {...p}
              icon={<Icon icon={DotsThreeIcon} />}
              aria-label="More about this skill"
            />
          )}
        >
          <MenuItem icon={<Icon icon={CopyIcon} />} onSelect={() => void duplicate()}>
            Make a copy
          </MenuItem>
          <MenuItem
            icon={<Icon icon={ChatCircleIcon} />}
            disabled={holders.holders.length === 0}
            onSelect={onTry}
          >
            {holders.holders.length === 0
              ? "Try it in a chat (give it to an agent)"
              : "Try it in a chat"}
          </MenuItem>
          <MenuSeparator />
          <MenuItem icon={<Icon icon={TrashIcon} />} danger onSelect={() => setDeleting(true)}>
            Delete…
          </MenuItem>
        </Menu>
      </div>

      {update ? <UpdateNotice skill={skill} listing={update} /> : null}

      <div className="skill-page__layout">
        <aside className="skill-side" aria-label="About this skill">
          <WhoHasIt skill={skill} holders={holders} open={giving} onOpenChange={setGiving} />

          <section className="skill-origin" aria-labelledby="skill-origin-title">
            <h2 id="skill-origin-title" className="skill-side__title">
              Where it came from
            </h2>
            <p className="skill-origin__line">
              {ORIGIN_LABEL[origin]}
              {origin === "market" && skill.bundledVersion
                ? `, version ${skill.bundledVersion}`
                : ""}
            </p>
            {origin === "market" ? (
              <p className="skill-origin__line">
                {skill.editedSinceInstall ? (
                  <Badge variant="warning">You changed it</Badge>
                ) : (
                  <span className="skill-side__muted">As it came, not changed</span>
                )}
              </p>
            ) : null}
            <p className="skill-side__muted" title={formatStamp(skill.updatedAt)}>
              Last changed {relativeDay(skill.updatedAt).toLowerCase()}
            </p>
            {title !== skill.name ? (
              <p className="skill-origin__aside">
                Agents know it as <code className="skill-origin__stored">{skill.name}</code>
              </p>
            ) : null}
            {listing ? (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void navigate(listingPath(listing.id))}
              >
                See it in the marketplace
              </Button>
            ) : null}
          </section>

          {outline ? <Outline headings={headings} pageRef={pageRef} /> : null}
        </aside>

        <article className="skill-doc" ref={pageRef} aria-label={`The skill ${title}`}>
          {hasBody ? (
            // The bar holds the screen's one h1; the page's own "# title" becomes an h2.
            <Markdown topHeading={2}>{skill.body}</Markdown>
          ) : (
            <div className="skill-doc__empty">
              <p>
                <strong>This page is empty.</strong> An agent that opens it finds nothing to follow.
              </p>
              <Button
                size="sm"
                variant="primary"
                leadingIcon={<Icon icon={PencilSimpleIcon} />}
                onClick={() => void navigate(`/skills/${skill.id}/edit`)}
              >
                Write it
              </Button>
            </div>
          )}
        </article>
      </div>

      <Sheet
        open={trying}
        onClose={() => setTrying(false)}
        title="Try it with…"
        description="Opens your chat with the agent. Ask for something this skill is for."
        padded={false}
      >
        <div className="skill-who__sheet">
          {holders.holders.map((a) => (
            <NavRow
              key={a.id}
              icon={<AgentAvatar seed={agentSeed(a)} size="sm" />}
              label={a.name}
              description={a.job || undefined}
              onClick={() => {
                setTrying(false);
                tryWith(a);
              }}
            />
          ))}
        </div>
      </Sheet>

      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title={`Delete ${title}?`}
        description={
          losing.length > 0
            ? `${nameList(losing)} will lose this skill. The page is gone for good. This can't be undone.`
            : "No agent has it. The page is gone for good. This can't be undone."
        }
        confirmLabel="Delete skill"
        tone="danger"
        irreversible
        loading={remove.isPending}
        onConfirm={() =>
          remove.mutate(skill.id, {
            onSuccess: () => {
              setDeleting(false);
              void invalidate("agents");
              toast({ title: `Deleted ${title}` });
              void navigate("/skills", { replace: true });
            },
            onError: () => {
              setDeleting(false);
              failed("Couldn't delete it.", () => setDeleting(true));
            },
          })
        }
      />
    </div>
  );
}
