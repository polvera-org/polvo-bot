// `MarkdownEditor`: a labelled field that shows markdown formatted, writes markdown back, and
// keeps a form's dirty tracking honest (no change reported until the owner changes something).
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef, StrictMode, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { MarkdownEditor, type MarkdownEditorHandle } from "../src/components/MarkdownEditor";
import { clickToEnd } from "./helpers";

/** The editor arrives in its own chunk: wait for the textbox. */
const editorBox = (name = "Notes") => screen.findByRole("textbox", { name });

function Controlled({ initial, onChange }: { initial: string; onChange?: (md: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <>
      <MarkdownEditor
        label="Notes"
        value={value}
        onChange={(md) => {
          setValue(md);
          onChange?.(md);
        }}
      />
      <output data-testid="value">{value}</output>
      <button type="button" onClick={() => setValue("# Replaced\n\nFrom outside.")}>
        Replace
      </button>
    </>
  );
}

describe("MarkdownEditor", () => {
  it("is a labelled, multi-line textbox described by its hint and error", async () => {
    render(
      <MarkdownEditor
        label="Notes"
        value=""
        onChange={() => {}}
        hint="Plain words work."
        error="Too long."
      />,
    );
    const box = await editorBox();
    expect(box).toHaveAttribute("aria-multiline", "true");
    expect(box).toHaveAttribute("contenteditable", "true");
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box).toHaveAccessibleDescription("Plain words work. Too long.");
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("shows the markdown formatted, with no change reported on arrival", async () => {
    const onChange = vi.fn();
    render(<Controlled initial={"## Tone\n\nBe **brief**.\n\n- one\n- two"} onChange={onChange} />);
    const box = await editorBox();
    expect(within(box).getByRole("heading", { level: 2, name: "Tone" })).toBeInTheDocument();
    expect(within(box).getByText("brief").tagName).toBe("STRONG");
    expect(within(box).getAllByRole("listitem")).toHaveLength(2);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("reports no change when clicked into, whatever its last block", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial={"Rules:\n- one"} onChange={onChange} />);
    await clickToEnd(user, await editorBox());
    await user.keyboard("{ArrowDown}");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("writes markdown back as you type", async () => {
    const user = userEvent.setup();
    render(<Controlled initial="Hello world" />);
    await clickToEnd(user, await editorBox());
    await user.keyboard(" again");
    expect(screen.getByTestId("value")).toHaveTextContent(/^Hello world again$/);
  });

  it("keeps up with typing faster than the form renders, and still takes a value from outside", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial="Hello" onChange={onChange} />);
    const box = await editorBox();
    await clickToEnd(user, box);
    // One call: the keys land before the form has rendered the values they report.
    await user.keyboard(" there, fast typist");
    expect(screen.getByTestId("value").textContent).toBe("Hello there, fast typist");
    expect(onChange).toHaveBeenLastCalledWith("Hello there, fast typist");
    await user.click(screen.getByRole("button", { name: "Replace" }));
    expect(within(box).getByRole("heading", { name: "Replaced" })).toBeInTheDocument();
  });

  it("formats from its toolbar, which shows what is on", async () => {
    const user = userEvent.setup();
    render(<Controlled initial="Hello" />);
    const box = await editorBox();
    const toolbar = screen.getByRole("toolbar", { name: "Formatting" });
    const bold = within(toolbar).getByRole("button", { name: "Bold" });
    expect(bold).toHaveAttribute("aria-pressed", "false");
    await clickToEnd(user, box);
    await user.click(bold);
    expect(bold).toHaveAttribute("aria-pressed", "true");
    await user.keyboard(" big");
    expect(screen.getByTestId("value").textContent).toBe("Hello **big**");
    expect(
      within(toolbar)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Bold", "Italic", "Heading", "Bulleted list", "Numbered list", "Code"]);
  });

  it("moves through its toolbar with the arrow keys, one stop in the tab order", async () => {
    const user = userEvent.setup();
    render(<MarkdownEditor label="Notes" value="" onChange={() => {}} />);
    await editorBox();
    const buttons = within(screen.getByRole("toolbar", { name: "Formatting" })).getAllByRole(
      "button",
    );
    expect(buttons.map((b) => b.tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);
    buttons[0]!.focus();
    await user.keyboard("{ArrowRight}");
    expect(buttons[1]).toHaveFocus();
    await user.keyboard("{End}");
    expect(buttons[5]).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(buttons[0]).toHaveFocus();
  });

  it("takes a new value from outside without reporting it back", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<Controlled initial="Old words" onChange={onChange} />);
    const box = await editorBox();
    await user.click(screen.getByRole("button", { name: "Replace" }));
    expect(within(box).getByRole("heading", { name: "Replaced" })).toBeInTheDocument();
    expect(box).toHaveTextContent("From outside.");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("gives back the value exactly as it was when the edits are undone", async () => {
    const user = userEvent.setup();
    // Written with a star bullet and no blank line: the editor would spell it `-`, after a blank.
    const original = "Rules:\n* one";
    render(<Controlled initial={original} />);
    await clickToEnd(user, await editorBox());
    await user.keyboard("x");
    expect(screen.getByTestId("value").textContent).toBe("Rules:\n\n- onex");
    await user.keyboard("{Control>}z{/Control}");
    expect(screen.getByTestId("value").textContent).toBe(original);
  });

  it("pastes markdown and undoes exactly under StrictMode, as the app runs", async () => {
    const user = userEvent.setup();
    const original = "Rules:\n* one";
    render(
      <StrictMode>
        <Controlled initial={original} />
      </StrictMode>,
    );
    const box = await editorBox();
    await clickToEnd(user, box);
    await user.paste("\n\n## Tone");
    expect(within(box).getByRole("heading", { level: 2, name: "Tone" })).toBeInTheDocument();
    await user.keyboard("{Control>}z{/Control}");
    expect(screen.getByTestId("value").textContent).toBe(original);
  });

  it("reads pasted markdown as markdown", async () => {
    const user = userEvent.setup();
    render(<Controlled initial="" />);
    const box = await editorBox();
    await user.click(box);
    await user.paste("## Tone\n\nBe **brief**.");
    expect(within(box).getByRole("heading", { level: 2, name: "Tone" })).toBeInTheDocument();
    expect(screen.getByTestId("value").textContent).toBe("## Tone\n\nBe **brief**.");
  });

  it("shows its placeholder only while empty", async () => {
    const user = userEvent.setup();
    render(<MarkdownEditor label="Notes" value="" onChange={() => {}} placeholder="Write here." />);
    const box = await editorBox();
    expect(box).toHaveAttribute("aria-placeholder", "Write here.");
    expect(screen.getByText("Write here.")).toBeInTheDocument();
    await user.type(box, "a");
    expect(screen.queryByText("Write here.")).toBeNull();
  });

  it("scrolls inside its own themed box, and Escape leaves it for the next control", async () => {
    const user = userEvent.setup();
    render(
      <>
        <MarkdownEditor label="Notes" value="Hello" onChange={() => {}} />
        <button type="button">Next</button>
      </>,
    );
    const box = await editorBox();
    expect(box.closest(".polvo-scroll")).not.toBeNull();
    await user.click(box);
    expect(box).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(box).not.toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "Next" })).toHaveFocus();
  });

  it("focuses through its handle, even when asked before the editor has loaded", async () => {
    const handle = createRef<MarkdownEditorHandle>();
    render(<MarkdownEditor ref={handle} label="Notes" value="Hi" onChange={() => {}} />);
    act(() => handle.current?.focus({ preventScroll: true }));
    const box = await editorBox();
    await waitFor(() => expect(box).toHaveFocus());
    act(() => box.blur());
    act(() => handle.current?.focus());
    expect(box).toHaveFocus();
  });

  it("focuses the editor when its label is clicked", async () => {
    const user = userEvent.setup();
    render(<MarkdownEditor label="Notes" value="Hi" onChange={() => {}} />);
    const box = await editorBox();
    await user.click(screen.getByText("Notes"));
    expect(box).toHaveFocus();
  });

  describe("a document it would rewrite", () => {
    // `__init__` would come back `**init**`; the plain text field keeps it, and every other byte.
    const LOSSY =
      'You format replies.\n\n~~~md\n## Summary\n```json\n{"ok": true}\n```\n~~~\n\nCall __init__ first.\n\n\nEnd of rules.  \n';

    function Field({ initial, next }: { initial: string; next?: string }) {
      const [value, setValue] = useState(initial);
      return (
        <>
          <MarkdownEditor
            label="Notes"
            value={value}
            onChange={setValue}
            hint="Plain words work."
          />
          <output data-testid="value">{value}</output>
          {next !== undefined ? (
            <button type="button" onClick={() => setValue(next)}>
              Replace
            </button>
          ) : null}
        </>
      );
    }

    it("is shown as plain text, labelled, and saved back byte for byte", async () => {
      const user = userEvent.setup();
      render(<Field initial={LOSSY} />);
      const box = await editorBox();
      expect(box.tagName).toBe("TEXTAREA");
      expect(box).toHaveValue(LOSSY);
      expect(box).toHaveAccessibleDescription(
        "Plain words work. Shown as plain text so nothing in it changes.",
      );
      expect(box).toHaveClass("polvo-scroll");
      await user.type(box, "!");
      expect(screen.getByTestId("value").textContent).toBe(`${LOSSY}!`);
    });

    it("turns the field plain when it arrives from outside", async () => {
      const user = userEvent.setup();
      render(<Field initial="Be **brief**." next={LOSSY} />);
      expect((await editorBox()).getAttribute("contenteditable")).toBe("true");
      await user.click(screen.getByRole("button", { name: "Replace" }));
      const box = await editorBox();
      expect(box.tagName).toBe("TEXTAREA");
      expect(box).toHaveValue(LOSSY);
    });

    it("leaves a document it keeps formatted", async () => {
      render(<Field initial={"## Rules\n\n- Use `snake_case` and <placeholder>."} />);
      const box = await editorBox();
      expect(box.getAttribute("contenteditable")).toBe("true");
      expect(screen.queryByText(/Shown as plain text/)).toBeNull();
    });
  });

  describe("a long document", () => {
    // Writing 50,000 characters of markdown back takes tens of milliseconds: not on every key.
    const LONG = Array.from(
      { length: 400 },
      (_, i) => `Rule ${i}: keep **this** and \`that\`.`,
    ).join("\n\n");

    it("reports its markdown once typing pauses, at once on leaving, and undo still lands home", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<Controlled initial={LONG} onChange={onChange} />);
      const box = await editorBox();
      await clickToEnd(user, box);
      await user.keyboard("abc");
      expect(onChange).not.toHaveBeenCalled();
      await waitFor(() => expect(screen.getByTestId("value").textContent).toBe(`${LONG}abc`));
      expect(onChange).toHaveBeenCalledTimes(1);

      await user.keyboard("d{Escape}");
      expect(screen.getByTestId("value").textContent).toBe(`${LONG}abcd`);

      act(() => box.focus());
      for (let i = 0; i < 4; i++) await user.keyboard("{Control>}z{/Control}");
      await waitFor(() => expect(screen.getByTestId("value").textContent).toBe(LONG));
    });

    it("says an edit is waiting from its first key, and when it is reported or replaced", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const onPending = vi.fn();
      function Form() {
        const [value, setValue] = useState(LONG);
        return (
          <>
            <MarkdownEditor
              label="Notes"
              value={value}
              onChange={(md) => {
                setValue(md);
                onChange(md);
              }}
              onPending={onPending}
            />
            <button type="button" onClick={() => setValue("From outside.")}>
              Replace
            </button>
          </>
        );
      }
      render(<Form />);
      const box = await editorBox();
      await clickToEnd(user, box);
      await user.keyboard("ab");
      // Before any write-back, and once for the whole burst of keys.
      expect(onChange).not.toHaveBeenCalled();
      expect(onPending.mock.calls).toEqual([[true]]);
      await waitFor(() => expect(onChange).toHaveBeenCalledWith(`${LONG}ab`));
      expect(onPending.mock.calls).toEqual([[true], [false]]);

      // A value from outside drops the waiting edit, and says so.
      onPending.mockClear();
      onChange.mockClear();
      await user.keyboard("c");
      expect(onPending.mock.calls).toEqual([[true]]);
      act(() => screen.getByRole("button", { name: "Replace" }).click());
      expect(onPending.mock.calls).toEqual([[true], [false]]);
      expect(within(box).getByText("From outside.")).toBeInTheDocument();
      await new Promise((r) => setTimeout(r, 300));
      expect(onChange).not.toHaveBeenCalled();
    });

    it("reports a waiting edit when it goes, and says nothing is waiting", async () => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      const onPending = vi.fn();
      const { unmount } = render(
        <MarkdownEditor label="Notes" value={LONG} onChange={onChange} onPending={onPending} />,
      );
      await clickToEnd(user, await editorBox());
      await user.keyboard("z");
      unmount();
      expect(onChange).toHaveBeenCalledWith(`${LONG}z`);
      expect(onPending.mock.calls).toEqual([[true], [false]]);
    });
  });

  it("never says an edit is waiting in a short document: every key is written back at once", async () => {
    const user = userEvent.setup();
    const onPending = vi.fn();
    const onChange = vi.fn();
    render(<MarkdownEditor label="Notes" value="Hello" onChange={onChange} onPending={onPending} />);
    await clickToEnd(user, await editorBox());
    await user.keyboard(" there");
    expect(onChange).toHaveBeenLastCalledWith("Hello there");
    expect(onPending).not.toHaveBeenCalled();
  });
});
