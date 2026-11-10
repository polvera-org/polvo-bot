import { AgentAvatar } from "@polvo/ui";

import { CHAT, CHAT_MOCK } from "../content";

/** The mark for "the app waits for you here". Same letter as in the machine diagram. */
export function ApprovalMark() {
  return (
    <span className="www-a" aria-hidden="true">
      A
    </span>
  );
}

/**
 * fig. 1, a chat session drawn straight on the paper: real text, no window frame, nothing to
 * click. It shows the shape of a session, not a screenshot of an app that is not finished.
 */
export function ChatMock() {
  const m = CHAT_MOCK;
  return (
    <figure className="www-figure www-chat">
      <div className="www-chat__sheet">
        <p className="www-chat__bar polvo-site-label">
          <span>
            {m.space} / {m.workspace}
          </span>
          <span>{m.branch}</span>
          <span>{m.routing}</span>
        </p>

        <div className="www-chat__turn www-chat__turn--you">
          <p className="www-chat__who polvo-site-label">you</p>
          <p className="www-chat__prompt">{m.prompt}</p>
        </div>

        <div className="www-chat__turn www-chat__turn--agent">
          <AgentAvatar seed={m.agent.seed} size="lg" />
          <div className="www-chat__work">
            <p className="www-chat__who polvo-site-label">
              {m.agent.name.toLowerCase()}, {m.agent.job}
            </p>
            <ol className="www-chat__steps polvo-site-label">
              {m.steps.map((step, i) => (
                <li key={i}>
                  <span className="www-chat__verb">{step.verb}</span>
                  <span>{step.detail}</span>
                </li>
              ))}
            </ol>
            <div className="www-chat__diff polvo-site-label">
              <p className="www-chat__file">{m.diffFile}</p>
              {m.diff.map((row, i) => (
                <p key={i} className="www-chat__line" data-sign={row.sign}>
                  <span aria-hidden="true">{row.sign}</span>
                  <span>
                    <span className="polvo-site-sr-only">
                      {row.sign === "+" ? "added: " : "removed: "}
                    </span>
                    {row.line}
                  </span>
                </p>
              ))}
            </div>
            <p className="www-chat__reply">{m.reply}</p>
            <p className="www-chat__approval">
              <ApprovalMark />
              <span>{m.approval}</span>
              <span className="www-chat__choices polvo-site-label">
                {m.approvalChoices.map((choice) => (
                  <span key={choice}>[ {choice.toLowerCase()} ]</span>
                ))}
              </span>
            </p>
          </div>
        </div>
      </div>
      <figcaption className="www-caption polvo-site-label">{CHAT.caption}</figcaption>
    </figure>
  );
}
