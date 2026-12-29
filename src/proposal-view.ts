import type { Classification, Ticket } from "./ticket-store.js";

/** What the in-chat interface displays. Tokens travel separately, in the result metadata. */
export type ProposalView =
  | { kind: "classify"; items: { ticket: Ticket; proposed: Classification }[] }
  | { kind: "merge"; items: { duplicate: Ticket; original: Ticket; reason: string }[] }
  | { kind: "unmerge"; items: { duplicate: Ticket; original: Ticket }[] };
