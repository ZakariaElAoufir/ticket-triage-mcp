import { randomUUID } from "node:crypto";
import {
  type Change,
  type Classification,
  type Ticket,
  TicketError,
  type TicketStore,
} from "./ticket-store.js";

interface Proposal {
  change: Change;
  before: Ticket[];
}

const MAX_PENDING = 1000;

export const NO_LONGER_OPEN = "This is no longer open. Ask the assistant to show it again.";

/**
 * Holds proposed changes until the user decides. This is the only way to change a ticket.
 *
 * Each proposal is identified by a single-use random token. The token is handed to the approval
 * interface and never to the assistant, so the assistant cannot approve its own proposals.
 */
export class ApprovalDesk {
  private readonly pending = new Map<string, Proposal>();

  /** `reach` tells the user how far an approved change goes, when that is not obvious. */
  constructor(
    private readonly store: TicketStore,
    readonly reach = "",
  ) {}

  /** Registers a change if the rules allow it. Nothing is modified. */
  submit(change: Change): { token: string; before: Ticket[] } {
    const before = this.store.preview(change);
    const token = randomUUID();
    this.pending.set(token, { change, before });

    const [oldest] = this.pending.keys();
    if (this.pending.size > MAX_PENDING && oldest) this.pending.delete(oldest);
    return { token, before };
  }

  /**
   * Applies a proposal. For a classification, `corrected` holds what the user kept and possibly
   * edited; it can leave tickets out but not add any.
   */
  approve(token: string, approvedIn: string, corrected?: Classification[]): Change {
    const { change, before } = this.take(token);
    const approved = corrected ? withCorrections(change, corrected) : change;
    this.store.apply(approved, before, approvedIn);
    return approved;
  }

  holds(token: string): boolean {
    return this.pending.has(token);
  }

  reject(token: string): void {
    this.take(token);
  }

  private take(token: string): Proposal {
    const proposal = this.pending.get(token);
    if (!proposal) {
      throw new TicketError(NO_LONGER_OPEN);
    }
    this.pending.delete(token);
    return proposal;
  }
}

function withCorrections(change: Change, corrected: Classification[]): Change {
  if (change.kind !== "classify") throw new TicketError("Only classifications can be corrected.");
  const proposed = new Set(change.tickets.map(({ id }) => id));
  if (!corrected.every(({ id }) => proposed.has(id))) {
    throw new TicketError("Only the proposed tickets can be approved.");
  }
  return { kind: "classify", tickets: corrected };
}
