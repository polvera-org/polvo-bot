/* The states a drawn screen can be in, shared by the screens' parts and the views that set them. */

/** How a screen's header line reads: plain, at work, or waiting on you. */
export type StatusTone = "plain" | "working" | "needs";
/** Where a request for your OK stands, in any screen that shows one. */
export type ApprovalState = "none" | "waiting" | "pressed" | "yes";
