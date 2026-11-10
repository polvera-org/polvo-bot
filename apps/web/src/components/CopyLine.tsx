import { CheckIcon } from "@phosphor-icons/react/dist/csr/Check";
import { CopyIcon } from "@phosphor-icons/react/dist/csr/Copy";
import { Button, Icon, useToast } from "@polvo/ui";
import { useEffect, useState } from "react";

import "./copy-line.css";

/** Put `text` on the clipboard. Resolves to whether it worked (it can't on an insecure origin). */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (!navigator.clipboard) return false;
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * One line the owner has to type somewhere else (a command, an address), shown exactly and with a
 * Copy button. The text can always be selected by hand: copying is a shortcut, not the only way.
 */
export function CopyLine({
  text,
  label,
  copyLabel = "Copy",
}: {
  text: string;
  /** What the line is, for a screen reader: "Command to reset your password". */
  label: string;
  copyLabel?: string;
}) {
  const { toast } = useToast();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = () =>
    void copyText(text).then((ok) => {
      if (ok) setCopied(true);
      else toast({ title: "Couldn't copy. Select the text instead." });
    });

  return (
    <div className="copy-line" role="group" aria-label={label}>
      <code className="copy-line__text polvo-scroll">{text}</code>
      <Button
        size="sm"
        leadingIcon={<Icon icon={copied ? CheckIcon : CopyIcon} />}
        onClick={copy}
      >
        {copied ? "Copied" : copyLabel}
      </Button>
      <span className="polvo-sr-only" role="status">
        {copied ? "Copied" : ""}
      </span>
    </div>
  );
}
