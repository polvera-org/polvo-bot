import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { FilePicker } from "../src/index.js";

const file = (name: string) => new File(["x"], name, { type: "image/png" });

describe("FilePicker", () => {
  it("renders a Button and a visually hidden file input", () => {
    render(
      <FilePicker accept="image/png" multiple onFiles={() => {}}>
        Upload
      </FilePicker>,
    );
    expect(screen.getByRole("button", { name: "Upload" })).toBeInTheDocument();
    const input = screen.getByLabelText("Upload");
    expect(input).toHaveAttribute("type", "file");
    expect(input).toHaveAttribute("accept", "image/png");
    expect(input).toHaveAttribute("multiple");
    expect(input).toHaveClass("polvo-file-picker__input");
  });

  it("opens the chooser from the button", async () => {
    render(<FilePicker onFiles={() => {}}>Upload</FilePicker>);
    const click = vi.spyOn(screen.getByLabelText("Upload"), "click");
    await userEvent.click(screen.getByRole("button", { name: "Upload" }));
    expect(click).toHaveBeenCalledOnce();
  });

  it("passes the chosen files and lets the same file be picked again", async () => {
    const onFiles = vi.fn();
    render(<FilePicker onFiles={onFiles}>Upload</FilePicker>);
    const input = screen.getByLabelText("Upload");
    await userEvent.upload(input, file("a.png"));
    await userEvent.upload(input, file("a.png"));
    expect(onFiles).toHaveBeenCalledTimes(2);
    expect(onFiles.mock.calls[0]?.[0]).toHaveLength(1);
  });

  it("hides the input from assistive tech so the button is the only named control", () => {
    render(<FilePicker onFiles={() => {}}>Upload</FilePicker>);
    expect(screen.getByLabelText("Upload")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getAllByLabelText("Upload")).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Upload" })).toHaveLength(1);
  });

  it("disables both the button and the input", () => {
    render(
      <FilePicker disabled onFiles={() => {}}>
        Upload
      </FilePicker>,
    );
    expect(screen.getByRole("button", { name: "Upload" })).toBeDisabled();
    expect(screen.getByLabelText("Upload")).toBeDisabled();
  });
});
