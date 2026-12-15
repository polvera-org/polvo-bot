import { MagnifyingGlassIcon } from "@phosphor-icons/react/dist/csr/MagnifyingGlass";
import { PencilLineIcon } from "@phosphor-icons/react/dist/csr/PencilLine";
import { StorefrontIcon } from "@phosphor-icons/react/dist/csr/Storefront";
import { Button, EmptyState, Icon, Input, RowGroup } from "@polvo/ui";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";

import { useAgents, useSkills, type Skill } from "../../api";
import { LinkRow } from "../../components/LinkRow";
import { PageScaffold } from "../../components/PageScaffold";
import { QueryView } from "../../components/QueryView";
import { catalogPath } from "../market/lib";
import { matchesSkill, originOf, SEARCH_FROM, usersOf } from "./lib";
import { SkillRow } from "./SkillRow";
import "./skills.css";

/** Route `/skills`: what a skill is in one line, then yours and the marketplace's as friendly rows. */
export function SkillsPage() {
  const skills = useSkills();
  const agents = useAgents().data ?? [];
  const navigate = useNavigate();
  const [query, setQuery] = useState("");

  return (
    <PageScaffold
      title="Skills"
      back="/settings"
      description="A skill is a page of instructions an agent can pick up when a task calls for it. Write it once, give it to any agent."
      primaryAction={{ label: "New skill", to: "/skills/new" }}
    >
      <QueryView
        query={skills}
        label="skills"
        empty={{ icon: <Icon icon={PencilLineIcon} />, title: "No skills yet" }}
        isEmpty={() => false}
      >
        {(list) =>
          list.length === 0 ? (
            <EmptyState
              icon={<Icon icon={PencilLineIcon} />}
              title="Write your first skill"
              description="Teach an agent your way of doing something once, and it does it that way every time. The editor has starting points: a checklist, a house style, a how-to."
              action={
                <span className="skill-actions">
                  <Button variant="primary" onClick={() => void navigate("/skills/new")}>
                    New skill
                  </Button>
                  <Button
                    leadingIcon={<Icon icon={StorefrontIcon} />}
                    onClick={() => void navigate(catalogPath("skill"))}
                  >
                    Browse ready-made ones
                  </Button>
                </span>
              }
            />
          ) : (
            <SkillList list={list} agents={agents} query={query} onQuery={setQuery} />
          )
        }
      </QueryView>
    </PageScaffold>
  );
}

function SkillList({
  list,
  agents,
  query,
  onQuery,
}: {
  list: Skill[];
  agents: Parameters<typeof usersOf>[1];
  query: string;
  onQuery: (q: string) => void;
}) {
  const shown = useMemo(() => list.filter((s) => matchesSkill(s, query)), [list, query]);
  const mine = shown.filter((s) => originOf(s) !== "market");
  const market = shown.filter((s) => originOf(s) === "market");
  const allMine = list.filter((s) => originOf(s) !== "market").length;
  // Tell the two apart with headings only when both kinds exist; otherwise the list is just the list.
  const both = allMine > 0 && allMine < list.length;
  const row = (s: Skill) => (
    <SkillRow key={s.id} skill={s} users={usersOf(s.id, agents)} showOrigin={false} />
  );

  return (
    <div className="skill-list">
      {list.length >= SEARCH_FROM ? (
        <Input
          type="search"
          label="Search skills"
          placeholder="A name or a word from the line"
          leadingIcon={<Icon icon={MagnifyingGlassIcon} />}
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      ) : null}

      {shown.length === 0 ? (
        <EmptyState
          icon={<Icon icon={MagnifyingGlassIcon} />}
          title="No skill matches that"
          description="Try another word, or clear the search."
          action={<Button onClick={() => onQuery("")}>Clear search</Button>}
        />
      ) : (
        <>
          {mine.length > 0 ? (
            <RowGroup
              title={both ? "Yours" : undefined}
              aria-label={both ? undefined : "Your skills"}
            >
              {mine.map(row)}
            </RowGroup>
          ) : null}
          {market.length > 0 ? (
            <RowGroup
              title={both ? "From the marketplace" : undefined}
              aria-label={both ? undefined : "Skills from the marketplace"}
            >
              {market.map(row)}
            </RowGroup>
          ) : null}
        </>
      )}

      <RowGroup>
        <LinkRow
          to={catalogPath("skill")}
          icon={<Icon icon={StorefrontIcon} />}
          label="Looking for a ready-made one?"
          description="The marketplace has skills you can add in a tap."
        />
      </RowGroup>
    </div>
  );
}
