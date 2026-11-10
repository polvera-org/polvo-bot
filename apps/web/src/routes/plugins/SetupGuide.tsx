import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { Button, Icon, ScrollArea, useToast } from "@polvo/ui";

import type { Plugin } from "../../api";
import { copyText } from "../../components/CopyLine";
import { Disclosure } from "../../components/Disclosure";
import { Rich } from "./model";

/**
 * Steps outside polvo before the settings work (Slack: make the app from a manifest, copy two
 * tokens), as the plugin ships them. Closed until opened, unless nothing is saved yet.
 */
export function SetupGuide({ plugin }: { plugin: Plugin }) {
  const { toast } = useToast();
  const guide = plugin.setupGuide;
  if (!guide) return null;
  const copy = (text: string) => {
    void copyText(text).then((ok) =>
      toast(
        ok
          ? { title: "Copied", variant: "success" }
          : { title: "Couldn't copy. Select the text instead." },
      ),
    );
  };
  return (
    <Disclosure summary={guide.title} defaultOpen={plugin.state.secretsSet.length === 0}>
      <div className="plugin-guide">
        <p className="plugin-guide__intro">{guide.intro}</p>
        <ol className="plugin-guide__steps">
          {guide.steps.map((s) => (
            <li key={s.title}>
              <strong>{s.title}</strong>
              <p>
                <Rich text={s.body} />
              </p>
              {s.copy ? (
                <div className="plugin-guide__copy">
                  <ScrollArea maxHeight={240}>
                    <pre>{s.copy}</pre>
                  </ScrollArea>
                  <Button
                    size="sm"
                    leadingIcon={<Icon icon={CopyIcon} />}
                    onClick={() => copy(s.copy!)}
                  >
                    Copy
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ol>
      </div>
    </Disclosure>
  );
}
