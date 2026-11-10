import { forwardRef, useRef, type ChangeEvent, type ReactNode } from "react";

import { cx } from "../../internal/cx.js";
import { Button, type ButtonSize, type ButtonVariant } from "../Button/index.js";

export interface FilePickerProps {
  /** Called with the chosen files (never empty). The input is reset so the same file can be picked again. */
  onFiles: (files: File[]) => void;
  /** Button label: "Upload images". */
  children: ReactNode;
  /** `accept` attribute: "image/png,image/jpeg". */
  accept?: string;
  multiple?: boolean;
  disabled?: boolean;
  loading?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Icon before the label (decorative). */
  leadingIcon?: ReactNode;
  className?: string;
  /** Name of the hidden input, for tests and `getByLabelText`. It is `aria-hidden`, so assistive tech never hears it. */
  inputLabel?: string;
}

/**
 * A `Button` that opens the system file chooser. The native `<input type="file">` is visually hidden
 * so no OS chrome is rendered; the button is the only visible control.
 */
export const FilePicker = forwardRef<HTMLInputElement, FilePickerProps>(function FilePicker(
  {
    onFiles,
    children,
    accept,
    multiple = false,
    disabled = false,
    loading = false,
    variant = "secondary",
    size = "md",
    leadingIcon,
    className,
    inputLabel,
  },
  forwardedRef,
) {
  const innerRef = useRef<HTMLInputElement | null>(null);

  function onChange(e: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length > 0) onFiles(files);
  }

  return (
    <span className={cx("polvo-file-picker", className)}>
      <input
        ref={(el) => {
          innerRef.current = el;
          if (typeof forwardedRef === "function") forwardedRef(el);
          else if (forwardedRef) forwardedRef.current = el;
        }}
        type="file"
        className="polvo-file-picker__input"
        accept={accept}
        multiple={multiple}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        aria-label={inputLabel ?? (typeof children === "string" ? children : "Choose files")}
        onChange={onChange}
      />
      <Button
        variant={variant}
        size={size}
        leadingIcon={leadingIcon}
        loading={loading}
        disabled={disabled}
        onClick={() => innerRef.current?.click()}
      >
        {children}
      </Button>
    </span>
  );
});
