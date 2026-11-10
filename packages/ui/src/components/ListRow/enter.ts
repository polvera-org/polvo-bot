import { createContext, type RefObject } from "react";

/**
 * Set by `ListGroup` once its first render has committed. A `ListRow` that mounts after that is a
 * new arrival (just created, just matched) and fades in; rows present on first paint don't.
 */
export const ListSettledContext = createContext<RefObject<boolean> | null>(null);
