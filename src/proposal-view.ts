import type { ActivityPage, Classification, Ticket } from "./ticket-store.js";

/** Changes for the user to decide on. Tokens travel separately, in the result metadata. */
export type ProposalView =
  | { kind: "classify"; items: { ticket: Ticket; proposed: Classification }[] }
  | { kind: "merge"; items: { duplicate: Ticket; original: Ticket; reason: string }[] }
  | { kind: "unmerge"; items: { duplicate: Ticket; original: Ticket }[] };

/** Everything the in-chat interface can display. */
export type PanelView = ProposalView | ({ kind: "history" } & ActivityPage);
