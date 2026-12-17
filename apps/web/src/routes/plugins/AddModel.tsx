import { MODEL_ID } from "@polvo/base";
import type { ModelCatalog } from "@polvo/shared";
import { Button, FormField, Input } from "@polvo/ui";
import { useState } from "react";

type Item = ModelCatalog["items"][number];

function score(word: string, text: string): number {
  const index = text.indexOf(word);
  if (index >= 0) return index === 0 ? 0 : 1;
  let at = 0;
  for (const char of word) {
    const next = text.indexOf(char, at);
    if (next < 0) return Infinity;
    at = next + 1;
  }
  return 2 + at / (text.length + 1);
}

export function matchModels(items: readonly Item[], query: string): Item[] {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return items
    .map((item) => ({
      item,
      rank: words.reduce(
        (sum, word) =>
          sum + Math.min(score(word, item.id.toLowerCase()), score(word, item.name.toLowerCase())),
        0,
      ),
    }))
    .filter(({ rank }) => Number.isFinite(rank))
    .sort((a, b) => a.rank - b.rank || a.item.id.localeCompare(b.item.id))
    .slice(0, 5)
    .map(({ item }) => item);
}

export function AddModel({
  catalog,
  showCatalog = true,
  source,
  needsKey = false,
  ids,
  onAdd,
}: {
  catalog: ModelCatalog | undefined;
  showCatalog?: boolean;
  /** Whose model list `catalog` is, as the owner knows it: "OpenRouter", "OpenCode Go". */
  source: string;
  /** The list needs the provider's key and none is saved: ask for the key, not "unavailable". */
  needsKey?: boolean;
  ids: readonly string[];
  onAdd: (id: string, price?: Item["price"]) => void;
}) {
  const [value, setValue] = useState("");
  const [added, setAdded] = useState("");
  const id = value.trim();
  const items = catalog?.items ?? [];
  const exact = items.find((item) => item.id === id);
  const suggestions = exact ? [] : matchModels(items, id);
  const valid = MODEL_ID.test(id);
  const exists = ids.includes(id);
  const note = exists
    ? "This model is already listed."
    : id && catalog?.available && !exact && valid
      ? `Model ID not found on ${source}.`
      : needsKey && !catalog?.available
        ? `Save the ${source} API key to list its models.`
        : catalog?.available === false
          ? `The ${source} model list is unavailable. Enter a model ID to add it.`
          : showCatalog
            ? "Enter a model ID. Tab fills the first suggestion."
            : "Enter a model ID.";

  function add() {
    if (!valid || exists) return;
    onAdd(id, exact?.price);
    setValue("");
    setAdded(
      catalog?.available && !exact
        ? `Added ${id}. Model ID not found on ${source}.`
        : `Added ${id}.`,
    );
  }

  return (
    <FormField label="Add model" description={note}>
      {(field) => (
        <div className="schema-form__add-model">
          <div className="schema-form__add-model-row">
            <Input
              aria-labelledby={field.labelId}
              aria-describedby={field.describedBy}
              autoComplete="off"
              spellCheck={false}
              value={value}
              onChange={(event) => {
                setAdded("");
                setValue(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Tab" && !event.shiftKey && suggestions[0]) {
                  event.preventDefault();
                  setValue(suggestions[0].id);
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  add();
                }
              }}
            />
            <Button type="button" onClick={add} disabled={!valid || exists}>
              Add
            </Button>
          </div>
          {suggestions.length > 0 && (
            <ul className="schema-form__model-suggestions" aria-label={`${source} suggestions`}>
              {suggestions.map((item) => (
                <li key={item.id}>
                  <Button type="button" variant="ghost" onClick={() => setValue(item.id)}>
                    <strong>{item.name}</strong>
                    <span>{item.id}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {value && !valid && suggestions.length === 0 && (
            <span>Enter a model ID with no spaces.</span>
          )}
          {added && <span role="status">{added}</span>}
        </div>
      )}
    </FormField>
  );
}
