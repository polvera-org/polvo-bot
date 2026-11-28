import { useRef, type Dispatch, type KeyboardEvent, type SetStateAction } from "react";

import { edge, step, typeaheadMatch, type SelectOption } from "./options.js";

const TYPEAHEAD_RESET_MS = 600;

export interface SelectKeysInput {
  disabled: boolean;
  searchable: boolean;
  open: boolean;
  /** Every option, for the type-ahead. */
  options: readonly SelectOption[];
  /** What the list shows (every option, or what the search keeps); `active` indexes it. */
  shown: readonly SelectOption[];
  active: number;
  setActive: Dispatch<SetStateAction<number>>;
  /** The selected option's index in `options`, or -1. */
  selectedIndex: number;
  /** Opens the list, the search field holding `initial`. */
  openList: (initial?: string) => void;
  /** Picks `shown[i]` and closes. */
  commit: (i: number) => void;
  /** Closes the list; `refocus` puts the focus back on the trigger. */
  close: (refocus: boolean) => void;
}

/**
 * The select's keyboard: the trigger's keys (open, move, pick, type-ahead on a plain list; the
 * first letter opens the search of a searchable one) and the keys the open list answers from the
 * search field.
 */
export function useSelectKeys(k: SelectKeysInput) {
  const typed = useRef({ text: "", at: 0 });

  /** `at`: the key event's time stamp, so the reset needs no clock read. */
  const typeahead = (char: string, at: number) => {
    const t = typed.current;
    t.text = at - t.at > TYPEAHEAD_RESET_MS ? char : t.text + char;
    t.at = at;
    // repeated single letter cycles through matches
    const from = k.open ? k.active : k.selectedIndex;
    const start = t.text.length === 1 ? from + 1 : Math.max(k.active, 0);
    const hit = typeaheadMatch(k.options, t.text, start);
    if (hit === undefined) return;
    if (k.open) k.setActive(hit);
    else k.commit(hit);
  };

  /** The keys the open list answers, from the trigger or the search field. True when handled. */
  const listKey = (e: KeyboardEvent<HTMLElement>, fromSearch: boolean): boolean => {
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp":
        e.preventDefault();
        k.setActive((a) => step(k.shown, a, e.key === "ArrowDown" ? 1 : -1));
        return true;
      case "Home":
      case "End":
        // in the search field they move the caret
        if (fromSearch) return false;
        e.preventDefault();
        k.setActive(edge(k.shown, e.key === "Home" ? 1 : -1));
        return true;
      case "Enter":
        e.preventDefault();
        k.commit(k.active);
        return true;
      case "Escape":
        e.preventDefault();
        k.close(fromSearch);
        return true;
      case "Tab":
        // from the search field, focus goes back to the trigger first, so Tab moves on from there
        k.close(fromSearch);
        return true;
      default:
        return false;
    }
  };

  /** A key on the closed trigger: open, or type ahead (a searchable list opens its search). */
  const closedKey = (e: KeyboardEvent<HTMLButtonElement>, printable: boolean) => {
    if (["ArrowDown", "ArrowUp", "Home", "End", "Enter", " "].includes(e.key)) {
      e.preventDefault();
      k.openList();
    } else if (printable && k.searchable) {
      e.preventDefault();
      k.openList(e.key);
    } else if (printable) typeahead(e.key, e.timeStamp);
  };

  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (k.disabled) return;
    const printable = e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!k.open) {
      closedKey(e, printable);
      return;
    }
    if (e.key === " ") {
      e.preventDefault();
      k.commit(k.active);
      return;
    }
    if (listKey(e, false)) return;
    if (printable && !k.searchable) typeahead(e.key, e.timeStamp);
  };

  const onSearchKey = (e: KeyboardEvent<HTMLElement>) => {
    listKey(e, true);
  };

  return { onTriggerKey, onSearchKey };
}
