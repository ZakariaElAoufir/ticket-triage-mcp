import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { NO_LONGER_OPEN } from "./approval-desk.js";
import { toTicket } from "./github.js";
import type { GitHubClient, Issue } from "./github-client.js";
import { type Published, type Ticket, TicketError, type TicketStore } from "./ticket-store.js";

interface Pending {
  ticket: Ticket;
  published: Published;
}

export interface Publication {
  token: string;
  ticket: Ticket;
  /** What will happen on GitHub, in plain words. */
  steps: string[];
  /** The ticket, or the one it duplicates, was edited on GitHub after the user's decision. */
  edited: boolean;
}

const MAX_PENDING = 1000;

/**
 * Sends approved changes to GitHub, one ticket at a time, when the user clicks. As with approvals,
 * only the panel receives the single-use tokens, so the assistant cannot publish anything.
 *
 * It compares the decisions made here with what was last published, rather than replaying them. A
 * change undone before publishing is therefore never sent, and one undone later is reversed. Every
 * request can be repeated safely, so a failed publication can simply be tried again.
 */
export class Publisher {
  private readonly pending = new Map<string, Pending>();

  constructor(
    private readonly client: GitHubClient,
    private readonly store: TicketStore,
  ) {}

  get repository(): string {
    return this.client.repository;
  }

  /** Lists what is waiting to be published. Nothing is sent. */
  propose(limit: number): { total: number; items: Publication[] } {
    const { total, tickets } = this.store.unpublished(limit);
    const items = tickets.map(({ ticket, published, edited }) => {
      const token = randomUUID();
      this.pending.set(token, { ticket, published });
      return { token, ticket, steps: describe(ticket, published), edited };
    });
    for (const token of this.pending.keys()) {
      if (this.pending.size <= MAX_PENDING) break;
      this.pending.delete(token);
    }
    return { total, items };
  }

  holds(token: string): boolean {
    return this.pending.has(token);
  }

  /** Drops a publication the user does not want now. It stays waiting. */
  discard(token: string): void {
    this.pending.delete(token);
  }

  async publish(token: string): Promise<string> {
    const pending = this.pending.get(token);
    if (!pending) throw new TicketError(NO_LONGER_OPEN);
    // Removed right away, so a double click cannot publish twice.
    this.pending.delete(token);
    const { ticket, published } = pending;

    if (
      !isDeepStrictEqual(this.store.get(ticket.id), ticket) ||
      !isDeepStrictEqual(this.store.published(ticket.id), published)
    ) {
      throw new TicketError(`Ticket ${ticket.id} has changed since this was shown.`);
    }

    try {
      const issue = await this.readUnchanged(ticket, published);
      const labels = await this.publishLabels(issue, ticket, published);
      await this.publishMerge(ticket, published);
      const steps = describe(ticket, published);
      const { category, priority, duplicateOf } = ticket;
      this.store.markPublished(
        ticket.id,
        { category, priority, duplicateOf, labels },
        `on GitHub: ${steps.join(", ")}`,
      );
      return `Published ticket ${ticket.id}: ${steps.join(", ")}.`;
    } catch (error) {
      // The user can try again, unless the ticket itself is the problem.
      if (!(error instanceof OutdatedError)) this.pending.set(token, pending);
      throw error;
    }
  }

  /** Refuses to act on an issue that is no longer the one the user saw. */
  private async readUnchanged(ticket: Ticket, published: Published): Promise<Issue> {
    const issue = await this.client.readIssue(ticket.id);
    const { title, description, closedAt } = toTicket(issue);
    if (title !== ticket.title || description !== ticket.description) {
      throw new OutdatedError(
        `Ticket ${ticket.id} was just edited on GitHub. Not published: ask to show it again, and read it first.`,
      );
    }
    // Closed is expected after a merge was published, or when the answer to it was lost.
    const closedByMerge =
      published.duplicateOf !== null ||
      (ticket.duplicateOf !== null && issue.state_reason === "duplicate");
    if (closedAt !== null && !closedByMerge) {
      throw new OutdatedError(`Ticket ${ticket.id} was just closed on GitHub. Not published.`);
    }
    return issue;
  }

  /** Returns the labels added from here. Labels that people added are never removed. */
  private async publishLabels(
    issue: Issue,
    ticket: Ticket,
    published: Published,
  ): Promise<string[]> {
    const present = issue.labels.map((label) => (typeof label === "string" ? label : label.name));
    const wanted = labelsOf(ticket);
    const missing = wanted.filter((label) => !includes(present, label));
    const outdated = published.labels.filter((label) => !includes(wanted, label));

    const path = `/${ticket.id}/labels`;
    if (missing.length > 0) {
      // Recorded first: if the answer is lost, these labels are still known to come from here.
      this.store.saveLabels(ticket.id, [...published.labels, ...missing]);
      published.labels = [...published.labels, ...missing];
      await this.client.write("POST", path, { labels: missing });
    }
    for (const label of outdated) {
      await this.client.write("DELETE", `${path}/${encodeURIComponent(label)}`);
    }
    return published.labels.filter((label) => includes(wanted, label));
  }

  private async publishMerge(ticket: Ticket, published: Published): Promise<void> {
    if (ticket.duplicateOf === published.duplicateOf) return;
    if (ticket.duplicateOf === null) {
      const body = { state: "open", state_reason: "reopened" };
      await this.client.write("PATCH", `/${ticket.id}`, body);
      return;
    }
    const original = await this.client.readIssue(ticket.duplicateOf);
    await this.client.write("PATCH", `/${ticket.id}`, {
      state: "closed",
      state_reason: "duplicate",
      duplicate_issue_id: original.id,
    });
  }
}

/** The issue is not the one the user saw, so trying again is not enough. */
class OutdatedError extends TicketError {}

const labelsOf = ({ category, priority }: Pick<Ticket, "category" | "priority">) =>
  category && priority ? [category, `priority: ${priority}`] : [];

// GitHub ignores case in labels.
const includes = (labels: string[], label: string) =>
  labels.some((other) => other.toLowerCase() === label.toLowerCase());

function describe(ticket: Ticket, published: Published): string[] {
  const wanted = labelsOf(ticket);
  const before = labelsOf(published);
  const added = wanted.filter((label) => !includes(before, label));
  const removed = published.labels.filter((label) => !includes(wanted, label));
  const quote = (labels: string[]) => labels.map((label) => `"${label}"`).join(" and ");

  const steps = [];
  if (added.length > 0) steps.push(`label ${quote(added)}`);
  if (removed.length > 0) steps.push(`remove label ${quote(removed)}`);
  if (ticket.duplicateOf !== published.duplicateOf) {
    steps.push(
      ticket.duplicateOf === null
        ? `reopen, no longer a duplicate of #${published.duplicateOf}`
        : `close as a duplicate of #${ticket.duplicateOf}`,
    );
  }
  return steps.length > 0 ? steps : ["nothing left to change"];
}
