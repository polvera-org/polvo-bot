import { Banner, Button } from "@polvo/ui";
import { useState } from "react";
import { useNavigate } from "react-router";

import type { MarketEntry, Skill } from "../../api";
import { listingPath } from "../market/lib";
import { keepVersion, keptVersion } from "./store";

/**
 * The marketplace has a newer version of this skill. Says what is new in a line, and offers the
 * two honest choices: look at the new one (the listing shows exactly what it will do), or keep
 * yours. If the owner changed their copy, says taking the new one would replace those changes.
 */
export function UpdateNotice({ skill, listing }: { skill: Skill; listing: MarketEntry }) {
  const navigate = useNavigate();
  const [kept, setKept] = useState(() => keptVersion(skill.id, listing.version));
  if (kept) return null;
  return (
    <Banner
      tone="info"
      title={`Version ${listing.version} is out`}
      action={
        <span className="skill-actions">
          <Button
            size="sm"
            variant="primary"
            onClick={() => void navigate(listingPath(listing.id))}
          >
            See the new version
          </Button>
          <Button
            size="sm"
            onClick={() => {
              keepVersion(skill.id, listing.version);
              setKept(true);
            }}
          >
            Keep mine
          </Button>
        </span>
      }
    >
      {listing.summary} You have {skill.bundledVersion}.{" "}
      {skill.editedSinceInstall
        ? "You changed your copy, so taking the new one would replace your changes."
        : "You haven't changed yours, so nothing of yours is lost."}
    </Banner>
  );
}
