// Shared with the in-chat interface, so this file must not import anything from Node.js.
export const CATEGORIES = ["access", "email", "hardware", "network", "software", "other"] as const;
export const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export const STATUSES = ["new", "triaged", "merged"] as const;
export const ACTIONS = ["classified", "merged", "unmerged"] as const;

/** Tool the interface calls when the user clicks. */
export const RESOLVE_TOOL = "resolve_proposal";
/** Result metadata holding the approval tokens. Hosts pass it to the interface, not to the model. */
export const TOKENS_META_KEY = "ticket-triage/approval-tokens";
