import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { linkLabel, Rich } from "../src/routes/plugins/model";
import { SPACE } from "../src/mock/fixtures/ids";
import { renderApp } from "./helpers";

const TOKEN_PAGE =
  "https://github.com/settings/personal-access-tokens/new?name=polvo-bot&contents=write&pull_requests=write";

describe("Rich", () => {
  it("turns a web address into a short link that opens in a new tab", () => {
    render(<Rich text={`Make one on GitHub's token page: ${TOKEN_PAGE}`} />);
    const link = screen.getByRole("link", { name: "github.com/settings" });
    expect(link).toHaveAttribute("href", TOKEN_PAGE);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("title", TOKEN_PAGE);
    // The long query string is never on screen.
    expect(document.body.textContent).not.toContain("pull_requests=write");
    expect(document.body.textContent).toBe("Make one on GitHub's token page: github.com/settings");
  });

  it("leaves backtick code as code, a URL inside it too, and links the rest", () => {
    const { container } = render(
      <Rich text="Run `curl https://example.com/x` then see https://docs.example.com/guide/setup." />,
    );
    const code = container.querySelector("code");
    expect(code).toHaveTextContent("curl https://example.com/x");
    expect(within(code as HTMLElement).queryByRole("link")).toBeNull();
    const link = screen.getByRole("link", { name: "docs.example.com/guide" });
    // A sentence's full stop is not part of the address.
    expect(link).toHaveAttribute("href", "https://docs.example.com/guide/setup");
    expect(container.textContent).toBe(
      "Run curl https://example.com/x then see docs.example.com/guide.",
    );
  });

  it("keeps plain text and http addresses as they read", () => {
    const { container } = render(<Rich text="Nothing to link (see http://localhost:8080)" />);
    expect(screen.getByRole("link", { name: "localhost:8080" })).toHaveAttribute(
      "href",
      "http://localhost:8080",
    );
    expect(container.textContent).toBe("Nothing to link (see localhost:8080)");
  });

  it("wraps in an element that breaks any other long word", () => {
    const { container } = render(<Rich text="a" />);
    expect(container.firstElementChild).toHaveClass("plugin__rich");
  });
});

describe("linkLabel", () => {
  it("is the host and the first path segment", () => {
    expect(linkLabel("https://github.com/settings/tokens?x=1")).toBe("github.com/settings");
    expect(linkLabel("https://www.example.com/")).toBe("www.example.com");
    expect(linkLabel("https://example.com?q=1#top")).toBe("example.com");
  });
});

describe("GitHub plugin page", () => {
  it("links the token page under the token field instead of printing its address", async () => {
    renderApp("/plugins/github", { spaceId: SPACE.polvera });
    const link = await screen.findByRole("link", { name: "github.com/settings" });
    expect(link.getAttribute("href")).toMatch(
      /^https:\/\/github\.com\/settings\/personal-access-tokens\/new\?/,
    );
    expect(link).toHaveAttribute("target", "_blank");
  });
});
