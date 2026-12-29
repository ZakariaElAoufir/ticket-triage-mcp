import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import * as z from "zod/v4";
import { transaction } from "./database.js";
import { ACTIONS, PRIORITIES, STATUSES } from "./vocabulary.js";

export const ticketSchema = z.object({
  id: z.int(),
  title: z.string(),
  description: z.string(),
  requester: z.string(),
  createdAt: z.string(),
  status: z.enum(STATUSES),
  category: z.string().nullable(),
  priority: z.enum(PRIORITIES).nullable(),
  duplicateOf: z.int().nullable(),
  closedAt: z.string().nullable(),
});

export type Ticket = z.infer<typeof ticketSchema>;

/** A ticket as sent in a list or a proposal, where a long description is cut. */
export type ListedTicket = Ticket & { shortened?: true };

/** What GitHub knows about a ticket. The rest is decided here. */
export type SyncedTicket = Pick<
  Ticket,
  "id" | "title" | "description" | "requester" | "createdAt" | "closedAt"
>;

/** What the user decided about a proposal, and what came of it. */
export interface DecisionOutcome {
  status: "approved" | "rejected" | "failed";
  message: string;
}

/** What GitHub was last told about a ticket. */
export type Published = Pick<Ticket, "category" | "priority" | "duplicateOf"> & {
  /** Labels added from here, unlike those that people added on GitHub. */
  labels: string[];
};

export const historyEntrySchema = z.object({
  action: z.enum(ACTIONS),
  detail: z.string(),
  createdAt: z.string(),
});

export type HistoryEntry = z.infer<typeof historyEntrySchema>;

/** One change as the user approved it: a merge is one activity, though both tickets record it. */
export const activitySchema = historyEntrySchema.extend({
  id: z.int(),
  ticketId: z.int(),
  title: z.string(),
  undone: z.boolean().describe("Whether this change was undone later."),
  undoable: z.boolean().describe("Whether the user can undo it now, in the panel."),
});

export interface ActivityPage {
  total: number;
  entries: z.infer<typeof activitySchema>[];
}

export interface Classification {
  id: number;
  category: string;
  priority: (typeof PRIORITIES)[number];
}

export type Change =
  | { kind: "classify"; tickets: Classification[] }
  | { kind: "merge"; duplicateId: number; originalId: number }
  | { kind: "unmerge"; id: number }
  | { kind: "undo"; entryId: number; ticketId: number };

/** A request that breaks a rule. The message is meant for the assistant. */
export class TicketError extends Error {}

export interface TicketFilter {
  status?: Ticket["status"] | undefined;
  category?: Ticket["category"] | undefined;
  priority?: Ticket["priority"] | undefined;
  createdSince?: string | undefined;
}

export interface Page {
  limit: number;
  offset: number;
}

export interface TicketPage {
  total: number;
  tickets: Ticket[];
}

const COLUMNS = `id, title, description, requester, created_at AS createdAt, status, category,
  priority, duplicate_of AS duplicateOf, closed_at AS closedAt`;

// How the original ticket records a merge or its undoing. The duplicate has its own entry.
const RECEIVED = "received duplicate ticket";
const RELEASED = "released ticket";
const NOT_MIRRORED = `detail NOT LIKE '${RECEIVED} %' AND detail NOT LIKE '${RELEASED} %'`;

const IS_UNDONE = "EXISTS (SELECT 1 FROM history AS later WHERE later.undoes = history.id)";
/** The one change of a ticket that can be undone: its latest, leaving out undone ones. */
const LATEST_CHANGE = `SELECT id FROM history
  WHERE ticket_id = ? AND action <> 'published' AND undoes IS NULL AND ${NOT_MIRRORED} AND NOT ${IS_UNDONE}
  ORDER BY id DESC LIMIT 1`;

// An issue that someone closed on GitHub is left alone, unless it was closed from here.
const UNPUBLISHED = `FROM tickets LEFT JOIN published ON published.ticket_id = tickets.id
  WHERE (tickets.category IS NOT published.category OR tickets.priority IS NOT published.priority
    OR tickets.duplicate_of IS NOT published.duplicate_of)
  AND (closed_at IS NULL OR published.duplicate_of IS NOT NULL)`;

/** The tickets and the rules for changing them. All SQL about tickets lives here. */
export class TicketStore {
  constructor(private readonly db: DatabaseSync) {}

  /** Open tickets, newest first. */
  list(filter: TicketFilter, page: Page): TicketPage {
    const conditions = ["closed_at IS NULL"];
    const values: string[] = [];
    const add = (condition: string, value: string | null | undefined) => {
      if (value == null) return;
      conditions.push(condition);
      values.push(value);
    };
    add("status = ?", filter.status);
    add("category = ?", filter.category);
    add("priority = ?", filter.priority);
    // Stored dates are UTC in one fixed format, so they compare correctly as text.
    add(
      "created_at >= ?",
      filter.createdSince === undefined ? undefined : new Date(filter.createdSince).toISOString(),
    );

    return this.page(`WHERE ${conditions.join(" AND ")}`, "created_at DESC, id DESC", values, page);
  }

  get(id: number): Ticket | undefined {
    const row = this.db.prepare(`SELECT ${COLUMNS} FROM tickets WHERE id = ?`).get(id);
    return row && ticketSchema.parse(row);
  }

  /** Including categories that are no longer offered. */
  categoriesInUse(): string[] {
    const rows = this.db
      .prepare("SELECT DISTINCT category FROM tickets WHERE category IS NOT NULL ORDER BY category")
      .all();
    return rows.map((row) => String(row.category));
  }

  /** Tickets merged into this one. */
  duplicatesOf(id: number): number[] {
    const rows = this.db
      .prepare("SELECT id FROM tickets WHERE duplicate_of = ? ORDER BY id")
      .all(id);
    return rows.map((row) => Number(row.id));
  }

  /** Every change made to a ticket, oldest first. */
  history(id: number): HistoryEntry[] {
    const rows = this.db
      .prepare(
        "SELECT action, detail, created_at AS createdAt FROM history WHERE ticket_id = ? ORDER BY id",
      )
      .all(id);
    return z.array(historyEntrySchema).parse(rows);
  }

  /** Changes made to all tickets, newest first. */
  activity(since: string | undefined, { limit, offset }: Page): ActivityPage {
    const from = `FROM history JOIN tickets ON tickets.id = history.ticket_id
      WHERE ${NOT_MIRRORED} AND history.created_at >= ?`;
    const start = since === undefined ? "" : new Date(since).toISOString();
    const rows = this.db
      .prepare(
        `SELECT history.id, ticket_id AS ticketId, title, action, detail,
         history.created_at AS createdAt, ${IS_UNDONE} AS undone
         ${from} ORDER BY history.id DESC LIMIT ? OFFSET ?`,
      )
      .all(start, limit, offset);
    return {
      total: Number(this.db.prepare(`SELECT count(*) AS total ${from}`).get(start)?.total),
      entries: rows.map((row) =>
        activitySchema.parse({
          ...row,
          undone: row.undone === 1,
          undoable: row.id === this.latestChange(Number(row.ticketId)),
        }),
      ),
    };
  }

  syncState(): { syncedAt: string | null; partial: boolean } {
    const row = this.db.prepare("SELECT synced_at AS syncedAt, partial FROM sync").get();
    return { syncedAt: (row?.syncedAt as string | null) ?? null, partial: row?.partial === 1 };
  }

  /** Updates the copy of the GitHub issues. Classifications, merges and history stay as they are. */
  sync(tickets: SyncedTicket[], syncedAt: string, partial: boolean): void {
    transaction(this.db, () => {
      const now = new Date().toISOString();
      const known = this.db.prepare("SELECT 1 FROM tickets WHERE id = ?");
      const save = this.db.prepare(`
        INSERT INTO tickets (id, title, description, requester, created_at, closed_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET title = excluded.title, description = excluded.description,
          requester = excluded.requester, closed_at = excluded.closed_at,
          edited_at = CASE WHEN title = excluded.title AND description = excluded.description
            THEN edited_at ELSE ? END
      `);
      for (const { id, title, description, requester, createdAt, closedAt } of tickets) {
        // An issue closed before it was ever loaded needs no triage.
        if (closedAt !== null && !known.get(id)) continue;
        save.run(id, title, description, requester, createdAt, closedAt, now);
      }
      this.db.prepare("UPDATE sync SET synced_at = ?, partial = ?").run(syncedAt, Number(partial));
    });
  }

  /** Tickets whose decisions differ from what GitHub was last told, oldest first. */
  unpublished(limit: number) {
    const rows = this.db
      .prepare(`SELECT tickets.id ${UNPUBLISHED} ORDER BY tickets.id LIMIT ?`)
      .all(limit);
    return {
      total: Number(this.db.prepare(`SELECT count(*) AS total ${UNPUBLISHED}`).get()?.total),
      tickets: rows.map((row) => {
        const ticket = this.require(Number(row.id));
        return {
          ticket,
          published: this.published(ticket.id),
          edited: this.editedSinceDecision(ticket),
        };
      }),
    };
  }

  published(id: number): Published {
    const row = this.db
      .prepare(
        "SELECT category, priority, duplicate_of AS duplicateOf, labels FROM published WHERE ticket_id = ?",
      )
      .get(id);
    if (!row) return { category: null, priority: null, duplicateOf: null, labels: [] };
    return { ...row, labels: JSON.parse(String(row.labels)) } as Published;
  }

  /** Remembers the labels added from here, before the rest is published. */
  saveLabels(id: number, labels: string[]): void {
    this.db
      .prepare(
        `INSERT INTO published (ticket_id, labels) VALUES (?, ?)
         ON CONFLICT (ticket_id) DO UPDATE SET labels = excluded.labels`,
      )
      .run(id, JSON.stringify(labels));
  }

  markPublished(id: number, published: Published, detail: string): void {
    transaction(this.db, () => {
      this.saveLabels(id, published.labels);
      this.db
        .prepare(
          "UPDATE published SET category = ?, priority = ?, duplicate_of = ? WHERE ticket_id = ?",
        )
        .run(published.category, published.priority, published.duplicateOf, id);
      this.record(id, "published", detail, "the review panel");
    });
  }

  private editedSinceDecision(ticket: Ticket): boolean {
    const row = this.db
      .prepare(
        `SELECT max(edited_at) > (
           SELECT max(created_at) FROM history WHERE ticket_id = ? AND action <> 'published'
         ) AS edited FROM tickets WHERE id IN (?, ?)`,
      )
      .get(ticket.id, ticket.id, ticket.duplicateOf);
    return row?.edited === 1;
  }

  outcome(token: string): DecisionOutcome | undefined {
    const row = this.db.prepare("SELECT status, message FROM outcomes WHERE token = ?").get(token);
    return row && ({ ...row } as unknown as DecisionOutcome);
  }

  saveOutcome(token: string, { status, message }: DecisionOutcome): void {
    this.db
      .prepare("INSERT INTO outcomes (token, status, message) VALUES (?, ?, ?)")
      .run(token, status, message);
  }

  /** Checks that a change is allowed, without making it. Returns the tickets it involves. */
  preview(change: Change): Ticket[] {
    const before = this.involved(change);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.perform(change, "preview");
    } finally {
      this.db.exec("ROLLBACK");
    }
    return before;
  }

  /**
   * Makes a change the user approved: completely, or not at all. Refused if a ticket is no longer
   * as it was in `before`, because the user approved something else than what would happen.
   */
  apply(change: Change, before: Ticket[], approvedIn: string): void {
    transaction(this.db, () => {
      for (const ticket of before) {
        if (!isDeepStrictEqual(this.get(ticket.id), ticket)) {
          throw new TicketError(`Ticket ${ticket.id} has changed since this was shown.`);
        }
      }
      this.perform(change, approvedIn);
    });
  }

  /** Open tickets containing at least one of the words, those containing the most words first. */
  search(words: string[], page: Page): TicketPage {
    if (words.length === 0) return { total: 0, tickets: [] };
    // instr() rather than LIKE, so "%" and "_" in a search are ordinary characters.
    const matches = words
      .map(() => "(instr(lower(title || ' ' || description), lower(?)) > 0)")
      .join(" + ");
    return this.page(
      `WHERE closed_at IS NULL AND (${matches}) > 0`,
      `(${matches}) DESC, created_at DESC, id DESC`,
      words,
      page,
      words,
    );
  }

  require(id: number): Ticket {
    const ticket = this.get(id);
    if (!ticket) throw new TicketError(`Ticket ${id} does not exist.`);
    return ticket;
  }

  private requireOpen(id: number): Ticket {
    const ticket = this.require(id);
    if (ticket.closedAt !== null) throw new TicketError(`Ticket ${id} is closed on GitHub.`);
    return ticket;
  }

  private involved(change: Change): Ticket[] {
    switch (change.kind) {
      case "classify":
        return change.tickets.map(({ id }) => this.require(id));
      case "merge":
        return [this.require(change.duplicateId), this.require(change.originalId)];
      case "unmerge": {
        const ticket = this.require(change.id);
        return ticket.duplicateOf === null ? [ticket] : [ticket, this.require(ticket.duplicateOf)];
      }
      case "undo":
        return [this.require(change.ticketId)];
    }
  }

  private latestChange(ticketId: number): number | undefined {
    const row = this.db.prepare(LATEST_CHANGE).get(ticketId);
    return row && Number(row.id);
  }

  private perform(change: Change, approvedIn: string): void {
    switch (change.kind) {
      case "classify":
        this.classify(change.tickets, approvedIn);
        break;
      case "merge":
        this.merge(change.duplicateId, change.originalId, approvedIn);
        break;
      case "unmerge":
        this.unmerge(change.id, approvedIn);
        break;
      case "undo":
        this.undo(change.entryId, change.ticketId, approvedIn);
        break;
    }
  }

  private classify(classifications: Classification[], approvedIn: string): void {
    for (const { id, category, priority } of classifications) {
      const ticket = this.requireOpen(id);
      if (ticket.duplicateOf !== null) {
        throw new TicketError(
          `Ticket ${id} is merged into ticket ${ticket.duplicateOf}. Classify that one instead.`,
        );
      }
      if (ticket.category === category && ticket.priority === priority) continue;

      this.db
        .prepare("UPDATE tickets SET status = 'triaged', category = ?, priority = ? WHERE id = ?")
        .run(category, priority, id);
      const before = ticket.category ? `${ticket.category}, ${ticket.priority}` : "unclassified";
      this.record(id, "classified", `${before} -> ${category}, ${priority}`, approvedIn, {
        previous: ticket,
      });
    }
  }

  /** Links a duplicate to its original. Nothing is deleted, so it can be undone. */
  private merge(duplicateId: number, originalId: number, approvedIn: string): void {
    if (duplicateId === originalId) {
      throw new TicketError("A ticket cannot be merged into itself.");
    }
    const duplicate = this.requireOpen(duplicateId);
    const original = this.requireOpen(originalId);
    if (duplicate.duplicateOf !== null) {
      throw new TicketError(
        `Ticket ${duplicateId} is already merged into ticket ${duplicate.duplicateOf}.`,
      );
    }
    if (original.duplicateOf !== null) {
      throw new TicketError(
        `Ticket ${originalId} is itself merged into ticket ${original.duplicateOf}. Use that one as the original.`,
      );
    }
    // Keeps links one level deep: a duplicate always points straight to a live ticket.
    const attached = this.duplicatesOf(duplicateId);
    if (attached.length > 0) {
      throw new TicketError(
        `Ticket ${duplicateId} is the original of ${attached.join(", ")}. Merge in the other direction, or undo those merges first.`,
      );
    }

    this.db
      .prepare("UPDATE tickets SET status = 'merged', duplicate_of = ? WHERE id = ?")
      .run(originalId, duplicateId);
    this.record(duplicateId, "merged", `merged into ticket ${originalId}`, approvedIn);
    this.record(originalId, "merged", `${RECEIVED} ${duplicateId}`, approvedIn);
  }

  /** Makes a merged ticket independent again, with the classification it had. */
  private unmerge(id: number, approvedIn: string): void {
    const ticket = this.require(id);
    if (ticket.duplicateOf === null) throw new TicketError(`Ticket ${id} is not merged.`);

    const undoes = this.latestChange(id);
    this.db
      .prepare("UPDATE tickets SET status = ?, duplicate_of = NULL WHERE id = ?")
      .run(ticket.category ? "triaged" : "new", id);
    this.record(id, "unmerged", `separated from ticket ${ticket.duplicateOf}`, approvedIn, {
      undoes,
    });
    this.record(ticket.duplicateOf, "unmerged", `${RELEASED} ${id}`, approvedIn);
  }

  /** Reverses the latest change of a ticket and records it: the original entry stays. */
  private undo(entryId: number, ticketId: number, approvedIn: string): void {
    if (this.latestChange(ticketId) !== entryId) {
      throw new TicketError(
        `This change to ticket ${ticketId} was already undone, or a later one must be undone first.`,
      );
    }
    const ticket = this.require(ticketId);
    if (ticket.duplicateOf !== null) {
      this.unmerge(ticketId, approvedIn);
      return;
    }

    const previous = this.db
      .prepare("SELECT previous_category, previous_priority FROM history WHERE id = ?")
      .get(entryId);
    const category = previous?.previous_category ?? null;
    const priority = previous?.previous_priority ?? null;
    this.db
      .prepare("UPDATE tickets SET status = ?, category = ?, priority = ? WHERE id = ?")
      .run(category ? "triaged" : "new", category, priority, ticketId);
    const restored = category ? `${category}, ${priority}` : "unclassified";
    this.record(ticketId, "classified", `undone, back to ${restored}`, approvedIn, {
      previous: ticket,
      undoes: entryId,
    });
  }

  private record(
    ticketId: number,
    action: HistoryEntry["action"],
    detail: string,
    approvedIn: string,
    { previous, undoes }: { previous?: Ticket; undoes?: number | undefined } = {},
  ): void {
    this.db
      .prepare(
        `INSERT INTO history
         (ticket_id, action, detail, created_at, previous_category, previous_priority, undoes)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        ticketId,
        action,
        `${detail} (approved in ${approvedIn})`,
        new Date().toISOString(),
        previous?.category ?? null,
        previous?.priority ?? null,
        undoes ?? null,
      );
  }

  private page(
    where: string,
    orderBy: string,
    whereValues: string[],
    { limit, offset }: Page,
    orderValues: string[] = [],
  ): TicketPage {
    const count = this.db.prepare(`SELECT count(*) AS total FROM tickets ${where}`);
    const rows = this.db
      .prepare(`SELECT ${COLUMNS} FROM tickets ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`)
      .all(...whereValues, ...orderValues, limit, offset);
    return {
      total: Number(count.get(...whereValues)?.total),
      tickets: z.array(ticketSchema).parse(rows),
    };
  }
}
