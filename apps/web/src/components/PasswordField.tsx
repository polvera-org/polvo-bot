import { Icon, IconButton, Input, type InputProps } from "@polvo/ui";
import { EyeIcon } from "@phosphor-icons/react/dist/csr/Eye";
import { EyeSlashIcon } from "@phosphor-icons/react/dist/csr/EyeSlash";
import { forwardRef, useState } from "react";

import "./password-field.css";

/**
 * The kit's `Input` with a "show password" button at its end, for sign-in, setup and Settings ›
 * Your account. Built here because the kit has no trailing slot yet; a candidate for `@polvo/ui`
 * (see `routes/auth/DESIGN.md`). Expects a one-line label.
 */
export const PasswordField = forwardRef<HTMLInputElement, Omit<InputProps, "type">>(
  function PasswordField({ className, ...rest }, ref) {
    const [shown, setShown] = useState(false);
    return (
      <div className="password-field">
        <Input
          ref={ref}
          {...rest}
          type={shown ? "text" : "password"}
          spellCheck={false}
          autoCapitalize="none"
          className={["password-field__input", className].filter(Boolean).join(" ")}
        />
        <IconButton
          className="password-field__toggle"
          icon={<Icon icon={shown ? EyeSlashIcon : EyeIcon} />}
          aria-label={shown ? "Hide password" : "Show password"}
          aria-pressed={shown}
          onClick={() => setShown((v) => !v)}
        />
      </div>
    );
  },
);
