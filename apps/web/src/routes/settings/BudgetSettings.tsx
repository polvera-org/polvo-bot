import { ComingSoon } from "../../components/ComingSoon";

/** Route `/settings/budgets`: how much agents may spend. Data: `useBudget`, `useUpdateBudget`. */
export function BudgetSettings() {
  return (
    <ComingSoon step="ui-settings" title="Budget" back="/settings">
      What agents spent this month, and the limits at which they stop and ask you.
    </ComingSoon>
  );
}
