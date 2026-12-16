// The waitlist page: the steps a visitor walks, what each one saves, and the thanks at the end.
import { SILHOUETTE_COLORS, SILHOUETTE_SHAPES, silhouetteColor } from "@polvo/ui";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { HERO, LEGAL, PRICING, WAITLIST } from "../src/content";
import { WaitlistPage } from "../src/page/WaitlistPage";
import { FormsError, type SaveStep, type StepPayload } from "../src/waitlist/client";
import { FORM } from "../src/waitlist/form";

/** The forms server, mocked: hands out one token and remembers every step it was sent. */
function server(fail: Readonly<Record<number, number | undefined>> = {}) {
  const calls: { payload: StepPayload; token: string | null }[] = [];
  const save = vi.fn<SaveStep>((payload, token) => {
    calls.push({ payload, token });
    /* the n-th call fails with that status; 0 is a lost connection */
    const status = fail[calls.length];
    if (status !== undefined) {
      return Promise.reject(new FormsError("refused", status === 0 ? undefined : status));
    }
    return Promise.resolve("tok-1");
  });
  return { save, calls };
}

const label = (name: string) => FORM.fields.find((f) => f.name === name)!.label;
const option = (name: string, value: string) =>
  FORM.fields.find((f) => f.name === name)!.options!.find((o) => o.value === value)!.label;
const stepHeading = (step: number) => FORM.steps[step - 1]!.title;

async function atStep(step: number) {
  await screen.findByRole("heading", { level: 2, name: stepHeading(step) });
  expect(screen.getByText(WAITLIST.progress(step, 6))).toBeInTheDocument();
}

function pick(name: string, value: string) {
  const group = screen.getByRole("group", { name: new RegExp(escape(label(name))) });
  fireEvent.click(within(group).getByRole("button", { name: option(name, value) }));
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function joinWith(email: string) {
  fireEvent.change(screen.getByLabelText(label("email")), { target: { value: email } });
  fireEvent.click(screen.getByRole("button", { name: WAITLIST.continue }));
}

describe("waitlist page", () => {
  it("draws Polvo in the silhouette style, and the gallery only with ?characters", () => {
    const { save } = server();
    const { unmount } = render(<WaitlistPage save={save} />);
    const polvo = screen.getByRole("img", { name: WAITLIST.polvo });
    expect(polvo.querySelector("svg.polvo-silhouette")).not.toBeNull();
    expect(screen.queryByRole("heading", { name: WAITLIST.gallery.heading })).toBeNull();
    unmount();
    window.history.pushState({}, "", "/waitlist?characters");
    try {
      render(<WaitlistPage save={save} />);
      expect(
        screen.getByRole("heading", { level: 2, name: WAITLIST.gallery.heading }),
      ).toBeInTheDocument();
      expect(
        document.querySelector('#shape-brain .polvo-agent-character svg[data-shape="brain"]'),
      ).toBeInTheDocument();
      const cells = document.querySelectorAll(".wl-gallery__matrix svg");
      expect(
        Array.from(cells, (svg) => [
          svg.getAttribute("data-shape"),
          svg.querySelector('[data-part="shape"]')?.getAttribute("style"),
        ]),
      ).toEqual(
        SILHOUETTE_SHAPES.flatMap((shape) =>
          SILHOUETTE_COLORS.map((color) => [shape, `fill:${silhouetteColor(color)}`]),
        ),
      );
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("carries the homepage headline into the first question", () => {
    const { save } = server();
    render(<WaitlistPage save={save} />);
    expect(
      screen.getByRole("heading", { level: 1, name: HERO.heading.join(" ") }),
    ).toBeInTheDocument();
    expect(screen.getByRole("img", { name: WAITLIST.polvo })).toBeInTheDocument();
    expect(screen.getByText(WAITLIST.pitch)).toBeVisible();
    expect(screen.queryByText(WAITLIST.plan)).toBeNull();
    const email = screen.getByLabelText(label("email"));
    expect(email).toHaveAttribute("type", "email");
    expect(email).toHaveAttribute("autocomplete", "email");
    expect(email).toHaveAttribute("inputmode", "email");
    expect(email).toHaveAttribute("placeholder", "you@example.com");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "1");
    expect(screen.queryByRole("button", { name: WAITLIST.back })).toBeNull();
    expect(screen.queryByRole("button", { name: WAITLIST.skip })).toBeNull();
    const legal = screen.getByRole("navigation", { name: LEGAL.links });
    expect(within(legal).getByRole("link", { name: LEGAL.pages["/terms"] })).toHaveAttribute(
      "href",
      "/terms",
    );
    expect(within(legal).getByRole("link", { name: LEGAL.pages["/privacy"] })).toHaveAttribute(
      "href",
      "/privacy",
    );
  });

  it("shows the founding offer for pricing visitors and keeps their referral", async () => {
    window.history.pushState({}, "", "/waitlist?from=pricing");
    try {
      const { save, calls } = server();
      render(<WaitlistPage save={save} />);
      expect(screen.getByRole("link", { name: WAITLIST.plan })).toHaveTextContent(PRICING.price);
      expect(screen.getByText(PRICING.notice)).toBeVisible();
      joinWith("you@example.com");
      await atStep(2);
      expect(calls[0]?.payload.hidden.cta_section).toBe("pricing");
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });

  it("holds step 1 until the email is real, and saves nothing before that", async () => {
    const { save } = server();
    render(<WaitlistPage save={save} />);
    joinWith("nope");
    expect(screen.getByText(WAITLIST.emailInvalid)).toBeInTheDocument();
    expect(save).not.toHaveBeenCalled();
    await atStep(1);
  });

  it("walks all six steps, saving each to the same submission", async () => {
    window.history.replaceState(
      null,
      "",
      "/waitlist?utm_source=hn&utm_medium=social&ref=friend&from=hero",
    );
    const { save, calls } = server();
    render(<WaitlistPage save={save} random={() => 0.5} />);

    joinWith(" you@example.com ");
    await atStep(2);
    expect(calls[0]).toMatchObject({
      token: null,
      payload: {
        slug: "waitlist",
        step: 1,
        answers: { email: "you@example.com" },
        hidden: { utm_source: "hn", utm_medium: "social", ref: "friend", cta_section: "hero" },
        honeypot: { name: "_gotcha", value: "" },
      },
    });

    /* the last question of a step moves on by itself */
    pick("role", "solo_founder");
    pick("team_size", "2_5");
    await atStep(3);
    expect(calls[1]).toMatchObject({
      token: "tok-1",
      payload: { step: 2, answers: { role: "solo_founder", team_size: "2_5" } },
    });

    pick("agents_used", "claude_code");
    pick("agents_used", "codex");
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.next }));
    await atStep(4);
    expect(calls[2]!.payload.answers).toEqual({
      agents_used: ["claude_code", "codex"],
      ai_spend: null,
    });

    expect(screen.getByLabelText(new RegExp(escape(label("task_this_week"))))).toHaveAttribute(
      "placeholder",
      "e.g. triage new issues and open a fix PR",
    );
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.skip }));
    await atStep(5);
    expect(calls[3]!.payload).toMatchObject({
      step: 4,
      answers: { first_jobs: null, blocker: null, task_this_week: null },
    });

    pick("hosting", "managed_byok");
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.next }));
    await atStep(6);
    expect(calls[4]!.payload.answers).toMatchObject({ hosting: "managed_byok", call: null });

    fireEvent.click(screen.getByLabelText(/I accept the/));
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.finish }));
    /* the page focuses the heading in an effect, which can run after the heading is found */
    const thanks = await screen.findByText(WAITLIST.doneHeading);
    await waitFor(() => expect(thanks).toHaveFocus());
    expect(screen.getByText(WAITLIST.doneText("you@example.com"))).toBeInTheDocument();
    expect(calls[5]).toMatchObject({
      token: "tok-1",
      payload: { step: 6, answers: { terms: true, newsletter: false } },
    });
    expect(calls).toHaveLength(6);
    window.history.replaceState(null, "", "/");
  });

  it("asks for the handle only after a yes to the call", async () => {
    const { save, calls } = server();
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    for (const step of [2, 3, 4]) {
      await atStep(step);
      fireEvent.click(screen.getByRole("button", { name: WAITLIST.skip }));
    }
    await atStep(5);
    expect(screen.queryByLabelText(new RegExp(escape(label("handle"))))).toBeNull();
    pick("call", "yes");
    const handle = await screen.findByLabelText(new RegExp(escape(label("handle"))));
    /* a yes reveals a question, so the step waits for Next */
    expect(screen.getByRole("heading", { level: 2, name: stepHeading(5) })).toBeInTheDocument();
    expect(handle).toHaveAttribute("placeholder", "github.com/you or your site");
    fireEvent.change(handle, { target: { value: "octocat" } });
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.next }));
    await atStep(6);
    expect(calls.at(-1)!.payload.answers).toMatchObject({ call: "yes", handle: "octocat" });
  });

  it("will not finish without the Terms, and keeps the newsletter unticked", async () => {
    const { save, calls } = server();
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    for (const step of [2, 3, 4, 5]) {
      await atStep(step);
      fireEvent.click(screen.getByRole("button", { name: WAITLIST.skip }));
    }
    await atStep(6);
    expect(screen.queryByRole("button", { name: WAITLIST.skip })).toBeNull();
    expect(screen.getByLabelText(label("newsletter"))).not.toBeChecked();
    const before = calls.length;
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.finish }));
    expect(screen.getByText(WAITLIST.termsRequired)).toBeInTheDocument();
    expect(calls).toHaveLength(before);
    expect(screen.queryByText(WAITLIST.doneHeading)).toBeNull();
  });

  it("goes back without losing answers, and stays put when a save fails", async () => {
    const { save, calls } = server({ 2: 0 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    await atStep(2);
    pick("role", "agency");
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.next }));
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.failed);
    await atStep(2);
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.back }));
    await atStep(1);
    expect(screen.getByLabelText(label("email"))).toHaveValue("you@example.com");
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.continue }));
    await atStep(2);
    expect(screen.getByRole("button", { name: option("role", "agency") })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(calls.at(-1)).toMatchObject({ token: "tok-1", payload: { step: 1 } });
  });

  it("starts over from the email, answers kept, when the submission expired", async () => {
    const { save, calls } = server({ 2: 410 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    await atStep(2);
    pick("role", "agency");
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.next }));
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.expired);
    await atStep(1);
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.continue }));
    await atStep(2);
    /* a new submission: no token */
    expect(calls.at(-1)).toMatchObject({ token: null, payload: { step: 1 } });
    expect(screen.getByRole("button", { name: option("role", "agency") })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("moves on when a step sent again after Back is one the server already holds", async () => {
    const { save, calls } = server({ 3: 409 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    await atStep(2);
    pick("role", "agency");
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.next }));
    await atStep(3);
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.back }));
    await atStep(2);
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.next }));
    await atStep(3);
    expect(calls).toHaveLength(3);
    expect(calls[2]).toMatchObject({ token: "tok-1", payload: { step: 2 } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says thanks when the last step was stored but its reply was lost", async () => {
    /* the 6th save is stored but never answers; joining again, the server says it is finished */
    const { save, calls } = server({ 6: 0, 7: 409 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    for (const step of [2, 3, 4, 5]) {
      await atStep(step);
      fireEvent.click(screen.getByRole("button", { name: WAITLIST.skip }));
    }
    await atStep(6);
    fireEvent.click(screen.getByLabelText(/I accept the/));
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.finish }));
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.failed);
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.finish }));
    expect(await screen.findByText(WAITLIST.doneHeading)).toBeInTheDocument();
    expect(screen.getByText(WAITLIST.doneText("you@example.com"))).toBeInTheDocument();
    expect(calls[6]).toMatchObject({ token: "tok-1", payload: { step: 6 } });
  });

  it("says the save was refused, not to check the connection, when the server says no", async () => {
    const { save } = server({ 1: 403 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.refused);
    await atStep(1);
  });

  it("refuses a later step the server will not take, and a 409 before there is a submission", async () => {
    const { save } = server({ 1: 409, 3: 422 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.refused);
    await atStep(1);
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.continue }));
    await atStep(2);
    fireEvent.click(screen.getByRole("button", { name: WAITLIST.skip }));
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.refused);
    await atStep(2);
  });

  it("marks the email when the server will not take it", async () => {
    const { save } = server({ 1: 422 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    expect(await screen.findByText(WAITLIST.emailInvalid)).toBeInTheDocument();
    expect(screen.getByLabelText(label("email"))).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByText(WAITLIST.failed)).toBeNull();
    expect(screen.queryByText(WAITLIST.refused)).toBeNull();
    await atStep(1);
  });

  it("asks to try again when the server breaks", async () => {
    const { save } = server({ 1: 503 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.failed);
    await atStep(1);
  });

  it("says to wait when the server is rate limiting", async () => {
    const { save } = server({ 1: 429 });
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    expect(await screen.findByRole("alert")).toHaveTextContent(WAITLIST.tooMany);
    await atStep(1);
  });

  it("says calmly, not as an error, that an email already on the list is already on it", async () => {
    const save = vi.fn<SaveStep>(() =>
      Promise.reject(new FormsError("status 409", 409, "already_joined")),
    );
    render(<WaitlistPage save={save} />);
    joinWith("you@example.com");
    expect(await screen.findByRole("status")).toHaveTextContent(WAITLIST.alreadyJoined);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText(WAITLIST.failed)).not.toBeInTheDocument();
    await atStep(1);
  });

  it("sends whatever a bot typed into the hidden honeypot", async () => {
    const { save, calls } = server();
    const { container } = render(<WaitlistPage save={save} />);
    const trap = container.querySelector<HTMLInputElement>('input[name="_gotcha"]')!;
    expect(trap).toHaveAttribute("tabindex", "-1");
    expect(trap).toHaveAttribute("aria-hidden", "true");
    fireEvent.change(trap, { target: { value: "spam" } });
    joinWith("you@example.com");
    await atStep(2);
    expect(calls[0]!.payload.honeypot).toEqual({ name: "_gotcha", value: "spam" });
  });
});
