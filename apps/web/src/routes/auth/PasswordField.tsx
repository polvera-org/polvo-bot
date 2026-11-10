import { Icon, IconButton, Input, type InputProps } from "@polvo/ui";
import { EyeIcon } from "@phosphor-icons/react/dist/csr/Eye";
import { EyeSlashIcon } from "@phosphor-icons/react/dist/csr/EyeSlash";
import { forwardRef, useState } from "react";

/**
 * The kit's `Input` with a "show password" button at its end. Built here because the kit has no
 * trailing slot yet; a candidate for `@polvo/ui` (see DESIGN.md).
 */
export const PasswordField = forwardRef<HTMLInputElement, Omit<InputProps, "type">>(
  function PasswordField({ className, ...rest }, ref) {
    const [shown, setShown] = useState(false);
    return (
      <div className="auth-password">
        <Input
          ref={ref}
          {...rest}
          type={shown ? "text" : "password"}
          spellCheck={false}
          autoCapitalize="none"
          className={["auth-password__input", className].filter(Boolean).join(" ")}
        />
        <IconButton
          className="auth-password__toggle"
          icon={<Icon icon={shown ? EyeSlashIcon : EyeIcon} />}
          aria-label={shown ? "Hide password" : "Show password"}
          aria-pressed={shown}
          onClick={() => setShown((v) => !v)}
        />
      </div>
    );
  },
);
