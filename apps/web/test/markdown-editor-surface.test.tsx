// `MarkdownEditorSurface`: the handle a form drives the editor with. It outlives the editor (a
// form keeps it until the surface says null), so every call on it must survive an editor that is
// destroyed or not mounted yet, instead of throwing into the route's error boundary (#462).
import { render, screen } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";

import {
  focusEditor,
  MarkdownEditorSurface,
  type SurfaceControl,
} from "../src/components/MarkdownEditorSurface";

function show(onReady: (control: SurfaceControl | null) => void) {
  return render(
    <MarkdownEditorSurface
      id="notes"
      initialValue="Hi"
      onChange={() => {}}
      onPending={() => {}}
      placeholder={undefined}
      labelledBy="notes-label"
      describedBy={undefined}
      invalid={false}
      onReady={onReady}
      onPlain={() => {}}
    />,
  );
}

describe("MarkdownEditorSurface's handle", () => {
  describe("focusEditor, which the focus handle is", () => {
    /** An editor with no view yet, or a destroyed one: reading `view.dom` then throws. */
    const noView = () => ({
      isDestroyed: true,
      view: {
        get dom(): HTMLElement {
          throw new Error("The editor view is not available");
        },
      },
    });

    it("does nothing, rather than throw, before the view is there", () => {
      // Handed over in a layout effect: a focus may come before the view is set up (#462).
      expect(() => focusEditor(noView() as unknown as Editor)).not.toThrow();
    });

    it("focuses the view's text once it is there", () => {
      const dom = document.createElement("div");
      dom.tabIndex = 0;
      document.body.append(dom);
      focusEditor({ isDestroyed: false, view: { dom } } as unknown as Editor, {
        preventScroll: true,
      });
      expect(dom).toHaveFocus();
    });
  });

  it("does nothing, rather than throw, once its editor is destroyed", async () => {
    // The tiptap view is gone a tick after the surface unmounts, while a form may still hold the
    // handle: reading `view.dom` then threw "The editor view is not available".
    let held: SurfaceControl | null = null;
    const { unmount } = show((control) => {
      held ??= control;
    });
    await screen.findByRole("textbox");
    const stale = held!;
    unmount();
    await new Promise((r) => setTimeout(r, 5));
    expect(() => stale.focus()).not.toThrow();
    expect(() => stale.load("Something else")).not.toThrow();
  });

  it("focuses its editor while it is mounted", async () => {
    let held: SurfaceControl | null = null;
    show((control) => {
      held = control;
    });
    const box = await screen.findByRole("textbox");
    held!.focus();
    expect(box).toHaveFocus();
  });
});
