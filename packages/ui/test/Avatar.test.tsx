import { fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { describe, expect, it } from "vitest";

import { Avatar } from "../src/index.js";

describe("Avatar", () => {
  it("renders an image with alt from name", () => {
    render(<Avatar src="/ada.png" name="Ada Lovelace" />);
    const img = screen.getByRole("img", { name: "Ada Lovelace" });
    expect(img.tagName).toBe("IMG");
    expect(img).toHaveAttribute("src", "/ada.png");
    expect(img).toHaveClass("polvo-avatar__image");
  });

  it("falls back to initials derived from the name", () => {
    render(<Avatar name="Ada Lovelace" />);
    const el = screen.getByRole("img", { name: "Ada Lovelace" });
    expect(el).toHaveTextContent("AL");
    expect(el).toHaveClass("polvo-avatar__initials");
  });

  it("uses the first two letters for a single word", () => {
    render(<Avatar name="Ada" />);
    expect(screen.getByRole("img", { name: "Ada" })).toHaveTextContent("AD");
  });

  it("accepts explicit initials", () => {
    render(<Avatar name="Ada Lovelace" initials="A+" />);
    expect(screen.getByRole("img", { name: "Ada Lovelace" })).toHaveTextContent("A+");
  });

  it("switches to initials when the image errors", () => {
    render(<Avatar src="/broken.png" name="Ada Lovelace" />);
    fireEvent.error(screen.getByRole("img", { name: "Ada Lovelace" }));
    expect(screen.getByRole("img", { name: "Ada Lovelace" })).toHaveTextContent("AL");
  });

  it("applies size, forwards ref and merges className", () => {
    const ref = createRef<HTMLSpanElement>();
    render(<Avatar ref={ref} name="Ada" size="lg" className="mine" data-x="1" />);
    expect(ref.current).toBeInstanceOf(HTMLSpanElement);
    expect(ref.current).toHaveClass("polvo-avatar", "polvo-avatar--lg", "mine");
    expect(ref.current).toHaveAttribute("data-x", "1");
  });
});
