// Shared with the in-chat interface, so this file must not import anything from Node.js.
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const STATUSES = ["new", "triaged", "merged"] as const;
export const ACTIONS = ["classified", "merged", "unmerged", "published"] as const;

/** Tool the interface calls when the user clicks. */
export const RESOLVE_TOOL = "resolve_proposal";
/** Tool the interface calls when it opens, to find what was already decided. */
export const STATUS_TOOL = "proposal_status";
/** What became of a proposal. "closed" means it can no longer be approved. */
export const PROPOSAL_STATUSES = ["open", "approved", "rejected", "failed", "closed"] as const;
/** Result metadata holding the approval tokens. Hosts pass it to the interface, not to the model. */
export const TOKENS_META_KEY = "ticket-triage/approval-tokens";
