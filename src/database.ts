import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import * as z from "zod/v4";
import { ACTIONS, PRIORITIES, STATUSES } from "./vocabulary.js";

const SAMPLE_TICKETS = new URL("../data/tickets.json", import.meta.url);
const SCHEMA_VERSION = 7;
const HOUR_MS = 3_600_000;

const sampleTicketsSchema = z.array(
  z.strictObject({
    id: z.int().positive(),
    title: z.string().min(1),
    description: z.string().min(1),
    requester: z.string().min(1),
    hoursAgo: z.number().nonnegative(),
    category: z.string().min(1).optional(),
    priority: z.enum(PRIORITIES).optional(),
  }),
);

const sqlList = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");

const TICKETS_TABLE = `
  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    requester TEXT NOT NULL,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'new' CHECK (status IN (${sqlList(STATUSES)})),
    category TEXT CHECK (category <> ''),
    priority TEXT CHECK (priority IN (${sqlList(PRIORITIES)})),
    duplicate_of INTEGER REFERENCES tickets (id),
    closed_at TEXT,
    -- When its text was last seen to change on GitHub.
    edited_at TEXT,
    -- A merged ticket always points to its original, and only a merged ticket does.
    CHECK ((status = 'merged') = (duplicate_of IS NOT NULL)),
    CHECK (duplicate_of <> id),
    CHECK (status <> 'triaged' OR (category IS NOT NULL AND priority IS NOT NULL))
  ) STRICT;
`;

// One row when the tickets are a copy of GitHub issues, none for the sample tickets.
const SYNC_TABLE = `
  CREATE TABLE sync (
    repository TEXT NOT NULL,
    synced_at TEXT,
    partial INTEGER NOT NULL DEFAULT 0
  ) STRICT;
`;

// What GitHub was last told about each ticket. `labels` lists those added from here, as JSON.
const PUBLISHED_TABLE = `
  CREATE TABLE published (
    ticket_id INTEGER PRIMARY KEY REFERENCES tickets (id),
    category TEXT,
    priority TEXT,
    duplicate_of INTEGER REFERENCES tickets (id),
    labels TEXT NOT NULL DEFAULT '[]'
  ) STRICT;
`;

// What the user decided, so a panel opened again later can show it. The tokens are already used.
const OUTCOMES_TABLE = `
  CREATE TABLE outcomes (
    token TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    message TEXT NOT NULL
  ) STRICT;
`;

// What is needed to undo a change, and to know that it was undone.
const UNDO_COLUMNS = [
  "previous_category TEXT",
  `previous_priority TEXT CHECK (previous_priority IN (${sqlList(PRIORITIES)}))`,
  "undoes INTEGER REFERENCES history (id)",
];
const UNDO_INDEX = "CREATE INDEX history_by_undone ON history (undoes);";

const HISTORY_TABLE = `
  CREATE TABLE history (
    id INTEGER PRIMARY KEY,
    ticket_id INTEGER NOT NULL REFERENCES tickets (id),
    action TEXT NOT NULL CHECK (action IN (${sqlList(ACTIONS)})),
    detail TEXT NOT NULL,
    created_at TEXT NOT NULL,
    ${UNDO_COLUMNS.join(",\n    ")}
  ) STRICT;
  CREATE INDEX history_by_ticket ON history (ticket_id);
  ${UNDO_INDEX}
`;

// Version 2 only kept the previous classification and the undone merge in the text of the entry.
const UPGRADE_FROM_2 = `
  ${UNDO_COLUMNS.map((column) => `ALTER TABLE history ADD COLUMN ${column};`).join("\n  ")}
  ${UNDO_INDEX}
  UPDATE history SET
    previous_category = substr(detail, 1, instr(detail, ', ') - 1),
    previous_priority = substr(
      detail, instr(detail, ', ') + 2, instr(detail, ' -> ') - instr(detail, ', ') - 2
    )
  WHERE action = 'classified' AND detail NOT LIKE 'unclassified -> %';
  UPDATE history SET undoes = (
    SELECT max(merge.id) FROM history AS merge
    WHERE merge.ticket_id = history.ticket_id AND merge.id < history.id
      AND merge.detail LIKE 'merged into %'
  )
  WHERE detail LIKE 'separated from %';
`;

// Earlier versions only accepted a fixed list of categories, and fewer actions. SQLite cannot change
// such a rule, so the tables are created again and filled with the same rows.
const TICKET_COLUMNS =
  "id, title, description, requester, created_at, status, category, priority, duplicate_of, closed_at";
const HISTORY_COLUMNS =
  "id, ticket_id, action, detail, created_at, previous_category, previous_priority, undoes";

function recreateTables(db: DatabaseSync): void {
  db.exec(`
    CREATE TEMP TABLE old_tickets AS SELECT ${TICKET_COLUMNS} FROM tickets;
    CREATE TEMP TABLE old_history AS SELECT ${HISTORY_COLUMNS} FROM history;
    DROP TABLE history;
    DROP TABLE tickets;
    ${TICKETS_TABLE}
    ${HISTORY_TABLE}
    INSERT INTO tickets (${TICKET_COLUMNS}) SELECT ${TICKET_COLUMNS} FROM old_tickets;
    INSERT INTO history (${HISTORY_COLUMNS}) SELECT ${HISTORY_COLUMNS} FROM old_history;
    DROP TABLE old_tickets;
    DROP TABLE old_history;
  `);
}

/** Runs `work` atomically, holding the write lock so two running servers cannot interleave. */
export function transaction(db: DatabaseSync, work: () => void): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

function schemaVersion(db: DatabaseSync): number {
  return Number(db.prepare("PRAGMA user_version").get()?.user_version);
}

function createTables(db: DatabaseSync): void {
  db.exec(TICKETS_TABLE);
  db.exec(HISTORY_TABLE);
  db.exec(SYNC_TABLE);
  db.exec(PUBLISHED_TABLE);
  db.exec(OUTCOMES_TABLE);
}

function seed(db: DatabaseSync): void {
  const tickets = sampleTicketsSchema.parse(JSON.parse(readFileSync(SAMPLE_TICKETS, "utf8")));
  // Dates are relative to now, so "this week" always means something in a demo.
  const now = Date.now();

  const insert = db.prepare(`
    INSERT INTO tickets (id, title, description, requester, created_at, status, category, priority)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const ticket of tickets) {
    insert.run(
      ticket.id,
      ticket.title,
      ticket.description,
      ticket.requester,
      new Date(now - ticket.hoursAgo * HOUR_MS).toISOString(),
      ticket.category ? "triaged" : "new",
      ticket.category ?? null,
      ticket.priority ?? null,
    );
  }
}

/** Creates the database, or upgrades one made by an earlier version without losing its data. */
function prepareSchema(db: DatabaseSync, repository: string | undefined): void {
  const version = schemaVersion(db);
  if (version >= SCHEMA_VERSION) return;
  if (version === 0) {
    createTables(db);
    if (repository) db.prepare("INSERT INTO sync (repository) VALUES (?)").run(repository);
    else seed(db);
  } else {
    if (version === 1) db.exec(HISTORY_TABLE);
    if (version === 2) db.exec(UPGRADE_FROM_2);
    if (version < 4) {
      db.exec("ALTER TABLE tickets ADD COLUMN closed_at TEXT;");
      db.exec(SYNC_TABLE);
    }
    if (version < 6) {
      recreateTables(db);
      db.exec(PUBLISHED_TABLE);
    }
    db.exec(OUTCOMES_TABLE);
  }
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

/**
 * Each repository has its own file, so its tickets never mix with others. The folder can be chosen, so
 * that updating the program does not erase the data.
 */
function defaultPath(repository: string | undefined): string {
  const name = repository ? `github-${repository.toLowerCase().replace("/", "@")}` : "tickets";
  const folder = process.env.TICKET_DATA_DIR || fileURLToPath(new URL("..", import.meta.url));
  mkdirSync(folder, { recursive: true });
  return join(folder, `${name}.db`);
}

/**
 * Opens the ticket database. The first time, it is filled with the sample tickets, or left empty to
 * receive the issues of a GitHub repository.
 */
export function openDatabase(path = process.env.TICKET_DB_PATH, repository?: string): DatabaseSync {
  path ||= defaultPath(repository);
  const db = new DatabaseSync(path, { timeout: 5000 });
  try {
    if (schemaVersion(db) < SCHEMA_VERSION) {
      // The version is read again under the lock: another server may have just done the work.
      transaction(db, () => prepareSchema(db, repository));
    }
    if (schemaVersion(db) !== SCHEMA_VERSION) {
      throw new Error(`Unsupported ticket database version in ${path}`);
    }
    const content = db.prepare("SELECT repository FROM sync").get()?.repository;
    if (String(content).toLowerCase() !== String(repository).toLowerCase()) {
      throw new Error(
        `${path} holds ${content ? `the issues of ${content}` : "the sample tickets"}`,
      );
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Discards every change and restores the sample tickets. */
export function resetDatabase(db: DatabaseSync): void {
  transaction(db, () => {
    db.exec(
      "DROP TABLE outcomes; DROP TABLE published; DROP TABLE history; DROP TABLE tickets; DROP TABLE sync;",
    );
    createTables(db);
    seed(db);
  });
}
