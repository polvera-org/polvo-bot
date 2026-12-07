import { PolvoIcon, PolvoWordmark } from "@polvo/ui";

import { DOMAIN, FOOTER, MOCK } from "../content";

import { LegalLinks } from "./parts";

export function Footer() {
  return (
    <footer className="foot">
      <div className="wrap foot__in">
        <span className="brand">
          <PolvoIcon size={32} bare label="" />
          <PolvoWordmark height={18} label="polvo" />
        </span>
        <p>
          {FOOTER.line} <span className="mono">{DOMAIN}</span>
        </p>
        <p>{FOOTER.privacy}</p>
        <p>{MOCK.tag}</p>
        <LegalLinks />
      </div>
    </footer>
  );
}
