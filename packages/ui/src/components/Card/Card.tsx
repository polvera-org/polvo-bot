import { forwardRef, type HTMLAttributes } from "react";

import { cx } from "../../internal/cx.js";

/**
 * A card has to earn its place: most content prints straight on the page (see DESIGN-A.md).
 * `outlined` = surface + hairline, for an object you can pick up (a file, a preview).
 * `plain` = no fill and no edge, only the card's spacing, printed on the page.
 * `consent` = surface inside an ink edge, for the one thing waiting on a yes or a no.
 */
export type CardVariant = "outlined" | "plain" | "consent";

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  variant?: CardVariant;
  /** Adds hover/focus affordance. Consumer supplies the interaction semantics. */
  interactive?: boolean;
}

export type CardTitleLevel = 2 | 3 | 4;

export interface CardTitleProps extends HTMLAttributes<HTMLHeadingElement> {
  /** Heading level. Default 3 (pages own the h1/h2). */
  level?: CardTitleLevel;
}

export type CardHeaderProps = HTMLAttributes<HTMLDivElement>;
export type CardBodyProps = HTMLAttributes<HTMLDivElement>;
export type CardFooterProps = HTMLAttributes<HTMLDivElement>;

export const Card = forwardRef<HTMLDivElement, CardProps>(function Card(
  { variant = "outlined", interactive = false, className, ...rest },
  ref,
) {
  return (
    <div
      {...rest}
      ref={ref}
      className={cx(
        "polvo-card",
        variant !== "outlined" && `polvo-card--${variant}`,
        interactive && "polvo-card--interactive",
        className,
      )}
      data-interactive={interactive || undefined}
    />
  );
});

export const CardHeader = forwardRef<HTMLDivElement, CardHeaderProps>(function CardHeader(
  { className, ...rest },
  ref,
) {
  return (
    <div
      {...rest}
      ref={ref}
      className={["polvo-card__header", className].filter(Boolean).join(" ")}
    />
  );
});

/** Card heading (16/600). Put it inside `CardHeader`. */
export const CardTitle = forwardRef<HTMLHeadingElement, CardTitleProps>(function CardTitle(
  { level = 3, className, ...rest },
  ref,
) {
  const Tag = `h${level}` as const;
  return <Tag {...rest} ref={ref} className={cx("polvo-card__title", className)} />;
});

export const CardBody = forwardRef<HTMLDivElement, CardBodyProps>(function CardBody(
  { className, ...rest },
  ref,
) {
  return (
    <div {...rest} ref={ref} className={["polvo-card__body", className].filter(Boolean).join(" ")} />
  );
});

export const CardFooter = forwardRef<HTMLDivElement, CardFooterProps>(function CardFooter(
  { className, ...rest },
  ref,
) {
  return (
    <div
      {...rest}
      ref={ref}
      className={["polvo-card__footer", className].filter(Boolean).join(" ")}
    />
  );
});
