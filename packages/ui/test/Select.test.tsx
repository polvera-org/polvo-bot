import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Select, type SelectOption } from "../src/index.js";

const options: SelectOption[] = [
  { value: "a", label: "Apple" },
  { value: "b", label: "Banana", disabled: true },
  { value: "c", label: "Cherry" },
  { value: "d", label: "Date" },
];

function setup(props: Partial<React.ComponentProps<typeof Select>> = {}) {
  const user = userEvent.setup();
  render(<Select label="Fruit" options={options} {...props} />);
  return { user, trigger: screen.getByRole("combobox", { name: "Fruit" }) };
}

describe("Select", () => {
  it("is not a native select and starts closed", () => {
    const { trigger } = setup();
    expect(document.querySelector("select")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger).toHaveTextContent("Select…");
  });

  it("opens on click, selects on option click (uncontrolled)", async () => {
    const onChange = vi.fn();
    const { user, trigger } = setup({ onChange });
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("option")).toHaveLength(4);
    await user.click(screen.getByRole("option", { name: "Cherry" }));
    expect(onChange).toHaveBeenCalledWith("c");
    expect(trigger).toHaveTextContent("Cherry");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(trigger).toHaveFocus();
  });

  it("does not select disabled options", async () => {
    const onChange = vi.fn();
    const { user, trigger } = setup({ onChange });
    await user.click(trigger);
    await user.click(screen.getByRole("option", { name: "Banana" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("keyboard: arrows skip disabled, Home/End, Enter commits, activedescendant tracks", async () => {
    const onChange = vi.fn();
    const { user, trigger } = setup({ onChange });
    trigger.focus();
    await user.keyboard("{ArrowDown}"); // open, active = first enabled (Apple)
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const active = () => trigger.getAttribute("aria-activedescendant");
    expect(document.getElementById(active() ?? "")).toHaveTextContent("Apple");
    await user.keyboard("{ArrowDown}"); // skips Banana
    expect(document.getElementById(active() ?? "")).toHaveTextContent("Cherry");
    await user.keyboard("{End}");
    expect(document.getElementById(active() ?? "")).toHaveTextContent("Date");
    await user.keyboard("{Home}");
    expect(document.getElementById(active() ?? "")).toHaveTextContent("Apple");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(onChange).toHaveBeenCalledWith("c");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("Escape closes without changing value", async () => {
    const onChange = vi.fn();
    const { user, trigger } = setup({ onChange, defaultValue: "a" });
    trigger.focus();
    await user.keyboard("{Enter}{ArrowDown}{Escape}");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(onChange).not.toHaveBeenCalled();
    expect(trigger).toHaveTextContent("Apple");
  });

  it("typeahead moves active option when open", async () => {
    const { user, trigger } = setup();
    trigger.focus();
    await user.keyboard("{Enter}d");
    expect(
      document.getElementById(trigger.getAttribute("aria-activedescendant") ?? ""),
    ).toHaveTextContent("Date");
  });

  it("click outside closes", async () => {
    const { user, trigger } = setup();
    await user.click(trigger);
    await user.click(document.body);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("controlled: shows value prop, only reports changes", async () => {
    const onChange = vi.fn();
    const { user, trigger } = setup({ value: "d", onChange });
    expect(trigger).toHaveTextContent("Date");
    await user.click(trigger);
    expect(screen.getByRole("option", { name: "Date" })).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("option", { name: "Apple" }));
    expect(onChange).toHaveBeenCalledWith("a");
    expect(trigger).toHaveTextContent("Date"); // parent did not update
  });

  it("renders hidden input for forms and error state", () => {
    const { container } = render(
      <Select label="X" options={options} name="fruit" defaultValue="a" error="Bad" />,
    );
    expect(container.querySelector('input[type="hidden"][name="fruit"]')).toHaveValue("a");
    expect(screen.getAllByRole("combobox")[0]).toHaveAttribute("aria-invalid", "true");
  });

  it("selected and active states are independent attributes", async () => {
    const { user, trigger } = setup({ defaultValue: "c" });
    await user.click(trigger);
    const cherry = screen.getByRole("option", { name: "Cherry" });
    expect(cherry).toHaveAttribute("aria-selected", "true");
    expect(cherry).toHaveAttribute("data-active");
    await user.hover(screen.getByRole("option", { name: "Date" }));
    expect(cherry).toHaveAttribute("aria-selected", "true");
    expect(cherry).not.toHaveAttribute("data-active");
  });

  it("renders option icons in the list and for the selected option in the trigger", async () => {
    const withIcons: SelectOption[] = [
      { value: "a", label: "Apple", icon: <svg data-testid="icon-a" /> },
      { value: "b", label: "Banana" },
    ];
    const { user, trigger } = setup({ options: withIcons, defaultValue: "a" });
    const triggerIcon = trigger.querySelector(".polvo-select__icon");
    expect(triggerIcon).toHaveAttribute("aria-hidden", "true");
    expect(triggerIcon?.querySelector('[data-testid="icon-a"]')).not.toBeNull();
    expect(triggerIcon?.nextElementSibling).toHaveClass("polvo-select__value");

    await user.click(trigger);
    const apple = screen.getByRole("option", { name: "Apple" });
    expect(apple.firstElementChild).toHaveClass("polvo-select__icon");
    expect(apple.querySelector('[data-testid="icon-a"]')).not.toBeNull();
    expect(
      screen.getByRole("option", { name: "Banana" }).querySelector(".polvo-select__icon"),
    ).toBeNull();

    await user.click(screen.getByRole("option", { name: "Banana" }));
    expect(trigger.querySelector(".polvo-select__icon")).toBeNull();
    expect(trigger).toHaveTextContent("Banana");
  });

  describe("searchable", () => {
    const voices: SelectOption[] = [
      { value: "", label: "Default voice (Rachel)" },
      { value: "r", label: "Rachel", description: "premade" },
      { value: "a", label: "Adam", description: "cloned" },
      { value: "b", label: "Bella", description: "premade", disabled: true },
      { value: "d", label: "Domi", description: "generated" },
    ];
    const open = async (props: Partial<React.ComponentProps<typeof Select>> = {}) => {
      const s = setup({ options: voices, searchable: true, searchLabel: "Search voices", ...props });
      await s.user.click(s.trigger);
      return { ...s, search: screen.getByRole("textbox", { name: "Search voices" }) };
    };

    it("opens with the focus in its search field and every option listed", async () => {
      const { search } = await open();
      expect(search).toHaveFocus();
      expect(screen.getAllByRole("option")).toHaveLength(5);
    });

    it("narrows by label or description, and commits the first match with Enter", async () => {
      const onChange = vi.fn();
      const { user, search, trigger } = await open({ onChange });
      await user.type(search, "gener");
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["Domigenerated"]);
      expect(document.getElementById(search.getAttribute("aria-activedescendant") ?? "")).toHaveTextContent("Domi");
      await user.keyboard("{Enter}");
      expect(onChange).toHaveBeenCalledWith("d");
      expect(trigger).toHaveFocus();
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    it("arrows move through the matches, skipping disabled ones", async () => {
      const onChange = vi.fn();
      const { user, search } = await open({ onChange });
      await user.type(search, "premade");
      const active = () => document.getElementById(search.getAttribute("aria-activedescendant") ?? "");
      expect(active()).toHaveTextContent("Rachel");
      await user.keyboard("{ArrowDown}");
      // Bella is disabled: Rachel stays the last enabled match
      expect(active()).toHaveTextContent("Rachel");
      await user.clear(search);
      await user.type(search, "a");
      await user.keyboard("{ArrowDown}{Enter}");
      expect(onChange).toHaveBeenCalledWith("r");
    });

    it("says when nothing matches", async () => {
      const { user, search } = await open();
      await user.type(search, "zzz");
      expect(screen.queryAllByRole("option")).toHaveLength(0);
      expect(screen.getByRole("status")).toHaveTextContent("Nothing matches.");
    });

    it("names an option by its label and describes it by its description", async () => {
      await open();
      const rachel = screen.getByRole("option", { name: "Rachel" });
      expect(rachel).toHaveAccessibleDescription("premade");
      expect(rachel.querySelector(".polvo-select__option-description")).toHaveTextContent("premade");
    });

    it("Escape closes and gives the focus back to the trigger; a click outside closes", async () => {
      const { user, trigger } = await open();
      await user.keyboard("{Escape}");
      expect(trigger).toHaveAttribute("aria-expanded", "false");
      expect(trigger).toHaveFocus();
      await user.click(trigger);
      await user.click(document.body);
      expect(trigger).toHaveAttribute("aria-expanded", "false");
    });

    it("typing on the closed trigger opens it with that letter searched", async () => {
      const { user, trigger } = setup({ options: voices, searchable: true, searchLabel: "Search voices" });
      trigger.focus();
      await user.keyboard("c");
      const search = screen.getByRole("textbox", { name: "Search voices" });
      expect(search).toHaveValue("c");
      // "voice", "Rachel", "cloned"
      expect(screen.getAllByRole("option")).toHaveLength(3);
    });

    it("a new opening starts with an empty search", async () => {
      const { user, search, trigger } = await open();
      await user.type(search, "adam");
      await user.keyboard("{Escape}");
      await user.click(trigger);
      expect(screen.getByRole("textbox", { name: "Search voices" })).toHaveValue("");
      expect(screen.getAllByRole("option")).toHaveLength(5);
    });
  });
});
