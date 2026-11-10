import { useParams } from "react-router";

import { useMarket } from "../../api";
import { ComingSoon } from "../../components/ComingSoon";

/** Route `/market/:entryId`: one listing, before you add it. */
export function MarketEntry() {
  const { entryId = "" } = useParams();
  const entry = (useMarket().data ?? []).find((e) => e.id === entryId);
  return (
    <ComingSoon step="ui-market" title={entry?.name ?? "Listing"} back="/market">
      What you get, what it will add to this space, and one button to add it.
    </ComingSoon>
  );
}
