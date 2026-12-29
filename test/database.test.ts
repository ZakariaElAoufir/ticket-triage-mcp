import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase, resetDatabase } from "../src/database.js";

const BEFORE_VERSION_7 = "DROP TABLE outcomes;";
const BEFORE_VERSION_6 =
  "DROP TABLE outcomes; ALTER TABLE tickets DROP COLUMN edited_at; DROP TABLE published;";
const BEFORE_VERSION_4 = `${BEFORE_VERSION_6} ALTER TABLE tickets DROP COLUMN closed_at; DROP TABLE sync;`;

describe("ticket database", () => {
  let folder: string;
  let path: string;
  let db: DatabaseSync;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "ticket-triage-"));
    path = join(folder, "tickets.db");
    db = openDatabase(path);
  });

  afterEach(() => {
    db.close();
    rmSync(folder, { recursive: true });
  });

  const countByStatus = () =>
    Object.fromEntries(
      db
        .prepare("SELECT status, count(*) AS total FROM tickets GROUP BY status")
        .all()
        .map((row) => [row.status, row.total]),
    );

  it("starts with the sample tickets", () => {
    expect(countByStatus()).toEqual({ new: 60, triaged: 40 });
  });

  it("dates the sample tickets within the last 15 days", () => {
    const row = db.prepare("SELECT min(created_at) AS first, max(created_at) AS last FROM tickets");
    const { first, last } = row.get() as { first: string; last: string };
    expect(Date.parse(first)).toBeGreaterThan(Date.now() - 15 * 24 * 3_600_000);
    expect(Date.parse(last)).toBeLessThan(Date.now());
  });

  it("keeps changes when reopened", () => {
    db.exec("UPDATE tickets SET status = 'merged', duplicate_of = 21 WHERE id = 43");
    db.close();
    db = openDatabase(path);
    expect(countByStatus()).toEqual({ new: 59, triaged: 40, merged: 1 });
  });

  it("upgrades a database from version 1 without losing changes", () => {
    db.exec("UPDATE tickets SET status = 'merged', duplicate_of = 21 WHERE id = 43");
    db.exec("DROP TABLE history; PRAGMA user_version = 1");
    db.exec(BEFORE_VERSION_4);
    db.close();
    db = openDatabase(path);
    expect(countByStatus()).toEqual({ new: 59, triaged: 40, merged: 1 });
    expect(db.prepare("SELECT count(*) AS total FROM history").get()?.total).toBe(0);
  });

  it("upgrades a database from version 2, so its earlier changes can be undone", () => {
    db.exec(`
      DROP TABLE history;
      CREATE TABLE history (
        id INTEGER PRIMARY KEY,
        ticket_id INTEGER NOT NULL REFERENCES tickets (id),
        action TEXT NOT NULL CHECK (action IN ('classified', 'merged', 'unmerged')),
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE INDEX history_by_ticket ON history (ticket_id);
      INSERT INTO history (ticket_id, action, detail, created_at) VALUES
        (1, 'classified', 'hardware, medium -> network, high (approved in a form)', ''),
        (41, 'classified', 'unclassified -> network, high (approved in a form)', ''),
        (47, 'merged', 'merged into ticket 41 (approved in a form)', ''),
        (41, 'merged', 'received duplicate ticket 47 (approved in a form)', ''),
        (47, 'unmerged', 'separated from ticket 41 (approved in a form)', ''),
        (41, 'unmerged', 'released ticket 47 (approved in a form)', '');
      PRAGMA user_version = 2;
    `);
    db.exec(BEFORE_VERSION_4);
    db.close();
    db = openDatabase(path);
    const rows = db.prepare("SELECT previous_category, previous_priority, undoes FROM history");
    expect(rows.all().map((row) => Object.values(row))).toEqual([
      ["hardware", "medium", null],
      [null, null, null],
      [null, null, null],
      [null, null, null],
      [null, null, 3],
      [null, null, null],
    ]);
  });

  it("upgrades a database from version 3 without losing changes", () => {
    db.exec("UPDATE tickets SET status = 'merged', duplicate_of = 21 WHERE id = 43");
    db.exec(`${BEFORE_VERSION_4} PRAGMA user_version = 3`);
    db.close();
    db = openDatabase(path);
    expect(countByStatus()).toEqual({ new: 59, triaged: 40, merged: 1 });
  });

  it("upgrades a database from version 4, keeping everything and accepting new categories", () => {
    // How version 4 limited categories.
    const limit =
      "CHECK (category IN ('network', 'software', 'hardware', 'email', 'access', 'other'))";
    db.exec(`
      ALTER TABLE history DROP COLUMN previous_category;
      ALTER TABLE history ADD COLUMN previous_category TEXT ${limit.replace("(category", "(previous_category")};
      UPDATE tickets SET status = 'merged', duplicate_of = 50 WHERE id = 43;
      INSERT INTO history (id, ticket_id, action, detail, created_at, undoes, previous_category) VALUES
        (7, 43, 'merged', 'a', '', NULL, NULL), (9, 1, 'classified', 'b', '', 7, 'hardware');
      ${BEFORE_VERSION_6}
      PRAGMA user_version = 4;
    `);
    const content = () => [
      db.prepare("SELECT * FROM tickets ORDER BY id").all(),
      db
        .prepare("SELECT id, ticket_id, action, detail, undoes, previous_category FROM history")
        .all(),
      db.prepare("SELECT * FROM sync").all(),
    ];
    const before = content();
    expect(() => db.exec("UPDATE history SET previous_category = 'bug'")).toThrow(/constraint/i);
    db.close();
    db = openDatabase(path);
    expect(content()).toMatchObject(before);
    db.exec("UPDATE history SET previous_category = 'bug'; UPDATE tickets SET category = 'bug'");
    expect(() => db.exec("DELETE FROM tickets WHERE id = 50")).toThrow(/constraint/i);
  });

  it("upgrades a database from version 6 without losing what was published", () => {
    db.exec("INSERT INTO published (ticket_id, category) VALUES (1, 'bug')");
    db.exec(`${BEFORE_VERSION_7} PRAGMA user_version = 6`);
    db.close();
    db = openDatabase(path);
    expect(db.prepare("SELECT category FROM published").all()).toMatchObject([{ category: "bug" }]);
    expect(db.prepare("SELECT * FROM outcomes").all()).toEqual([]);
  });

  it("keeps its files in the chosen folder, created when missing", () => {
    const chosen = join(folder, "a", "b");
    vi.stubEnv("TICKET_DATA_DIR", chosen);
    openDatabase(undefined, "Acme/App").close();
    vi.unstubAllEnvs();
    expect(readdirSync(chosen)).toEqual(["github-acme@app.db"]);
  });

  it("never mixes the tickets of different sources", () => {
    expect(() => openDatabase(path, "acme/app")).toThrow("holds the sample tickets");
    const other = join(folder, "github.db");
    openDatabase(other, "acme/app").close();
    openDatabase(other, "Acme/App").close();
    expect(() => openDatabase(other, "acme/site")).toThrow("holds the issues of acme/app");
    expect(() => openDatabase(other)).toThrow("holds the issues of acme/app");
  });

  it("refuses a database from a newer version", () => {
    db.exec("PRAGMA user_version = 99");
    expect(() => openDatabase(path)).toThrow(/unsupported/i);
  });

  it("restores the sample tickets on reset", () => {
    db.exec("UPDATE tickets SET status = 'merged', duplicate_of = 21 WHERE id = 43");
    resetDatabase(db);
    expect(countByStatus()).toEqual({ new: 60, triaged: 40 });
  });

  it.each([
    ["merged without an original", "status = 'merged'"],
    ["an original without being merged", "duplicate_of = 21"],
    ["a duplicate of itself", "status = 'merged', duplicate_of = 43"],
    ["a duplicate of an unknown ticket", "status = 'merged', duplicate_of = 999"],
    ["triaged without a category", "status = 'triaged', priority = 'low'"],
    ["given an empty category", "category = ''"],
  ])("refuses a ticket that is %s", (_case, change) => {
    expect(() => db.exec(`UPDATE tickets SET ${change} WHERE id = 43`)).toThrow(/constraint/i);
  });
});
