import type { ActivityPage, Classification, ListedTicket } from "./ticket-store.js";

/** Changes for the user to decide on. Tokens travel separately, in the result metadata. */
export type ProposalView =
  | {
      kind: "classify";
      categories: string[];
      items: { ticket: ListedTicket; proposed: Classification }[];
    }
  | { kind: "merge"; items: { duplicate: ListedTicket; original: ListedTicket; reason: string }[] }
  | { kind: "unmerge"; items: { duplicate: ListedTicket; original: ListedTicket }[] };

/** Everything the in-chat interface can display. */
export type PanelView = ProposalView | ({ kind: "history" } & ActivityPage);
