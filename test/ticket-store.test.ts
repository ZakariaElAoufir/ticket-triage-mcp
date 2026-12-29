import { beforeEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/database.js";
import { type Change, type Classification, TicketStore } from "../src/ticket-store.js";

describe("changing tickets", () => {
  let store: TicketStore;

  beforeEach(() => {
    store = new TicketStore(openDatabase(":memory:"));
  });

  const apply = (change: Change) => store.apply(change, store.preview(change), "a test");
  const classify = (tickets: Classification[]) => apply({ kind: "classify", tickets });
  const merge = (duplicateId: number, originalId: number) =>
    apply({ kind: "merge", duplicateId, originalId });
  const unmerge = (id: number) => apply({ kind: "unmerge", id });
  const details = (id: number) =>
    store.history(id).map((entry) => entry.detail.replace(" (approved in a test)", ""));
  const network = (id: number): Classification => ({ id, category: "network", priority: "high" });

  describe("classify", () => {
    it("triages new tickets and records it", () => {
      classify([network(41), network(47)]);
      expect(store.get(47)).toMatchObject({ status: "triaged", ...network(47) });
      expect(details(41)).toEqual(["unclassified -> network, high"]);
    });

    it("records the previous value of a correction, and nothing when unchanged", () => {
      classify([network(1)]);
      classify([network(1)]);
      expect(details(1)).toEqual(["hardware, medium -> network, high"]);
    });

    it("changes nothing when one ticket is refused", () => {
      expect(() => classify([network(41), network(999)])).toThrow("999 does not exist");
      expect(store.get(41)?.status).toBe("new");
      expect(details(41)).toEqual([]);
    });

    it("refuses a merged ticket", () => {
      merge(47, 41);
      expect(() => classify([network(47)])).toThrow("merged into ticket 41");
    });
  });

  describe("merge", () => {
    it("links the duplicate to the original and records it on both", () => {
      merge(47, 41);
      expect(store.get(47)).toMatchObject({ status: "merged", duplicateOf: 41 });
      expect(store.get(41)?.status).toBe("new");
      expect(store.duplicatesOf(41)).toEqual([47]);
      expect(details(47)).toEqual(["merged into ticket 41"]);
      expect(details(41)).toEqual(["received duplicate ticket 47"]);
    });

    it("accepts several duplicates of one original", () => {
      merge(47, 41);
      merge(48, 41);
      expect(store.duplicatesOf(41)).toEqual([47, 48]);
    });

    it.each([
      ["itself", 41, 41, "into itself"],
      ["an unknown ticket", 41, 999, "999 does not exist"],
      ["a second original", 47, 50, "already merged into ticket 41"],
      ["a merged ticket", 50, 47, "Use that one as the original"],
      ["another ticket when it has duplicates", 41, 50, "is the original of 47"],
    ])("refuses to merge a ticket into %s", (_case, duplicate, original, message) => {
      merge(47, 41);
      expect(() => merge(duplicate, original)).toThrow(message);
      expect(store.duplicatesOf(original)).toEqual(original === 41 ? [47] : []);
    });
  });

  describe("unmerge", () => {
    it.each([
      ["new", 47],
      ["triaged", 1],
    ])("restores a %s ticket exactly", (_status, id) => {
      const before = store.get(id);
      merge(id, 41);
      unmerge(id);
      expect(store.get(id)).toEqual(before);
      expect(details(id)).toEqual(["merged into ticket 41", "separated from ticket 41"]);
    });

    it("refuses a ticket that is not merged", () => {
      expect(() => unmerge(41)).toThrow("Ticket 41 is not merged");
    });
  });

  describe("activity", () => {
    const all = { limit: 100, offset: 0 };

    it("lists each approved change once, newest first", () => {
      classify([network(41)]);
      merge(47, 41);
      unmerge(47);
      const { total, entries } = store.activity(undefined, all);
      expect(total).toBe(3);
      expect(entries.map(({ ticketId, action }) => [ticketId, action])).toEqual([
        [47, "unmerged"],
        [47, "merged"],
        [41, "classified"],
      ]);
      expect(entries[2]?.title).toBe("VPN disconnects every 10 minutes");
    });

    it("pages through changes and filters them by date", () => {
      classify([network(41), network(47), network(75)]);
      const { total, entries } = store.activity(undefined, { limit: 1, offset: 1 });
      expect([total, entries.map(({ ticketId }) => ticketId)]).toEqual([3, [47]]);
      expect(store.activity("2020-01-01T00:00:00+01:00", all).total).toBe(3);
      expect(store.activity("2999-01-01T00:00:00Z", all)).toEqual({ total: 0, entries: [] });
    });
  });

  describe("undo", () => {
    const entries = () => store.activity(undefined, { limit: 100, offset: 0 }).entries;
    const undoable = () => entries().filter((entry) => entry.undoable);
    const undo = ({ id, ticketId }: { id: number; ticketId: number }) =>
      apply({ kind: "undo", entryId: id, ticketId });
    const undoLatest = () => {
      const [entry] = undoable();
      if (!entry) throw new Error("Nothing to undo");
      undo(entry);
    };

    it("goes back one classification at a time, and keeps every entry", () => {
      const before = store.get(41);
      classify([network(41)]);
      const first = store.get(41);
      classify([{ ...network(41), priority: "low" }]);

      undoLatest();
      expect(store.get(41)).toEqual(first);
      undoLatest();
      expect(store.get(41)).toEqual(before);
      expect(undoable()).toEqual([]);
      expect(details(41)).toEqual([
        "unclassified -> network, high",
        "network, high -> network, low",
        "undone, back to network, high",
        "undone, back to unclassified",
      ]);
      expect(entries().map((entry) => entry.undone)).toEqual([false, false, true, true]);
    });

    it("separates a merge, then lets the classification before it be undone", () => {
      classify([network(47)]);
      merge(47, 41);
      expect(undoable().map(({ action }) => action)).toEqual(["merged"]);
      undoLatest();
      expect(store.get(47)).toMatchObject({ status: "triaged", duplicateOf: null });
      undoLatest();
      expect(store.get(47)?.status).toBe("new");
    });

    it("counts a merge separated on the assistant's proposal as undone", () => {
      merge(47, 41);
      unmerge(47);
      expect(undoable()).toEqual([]);
    });

    it("refuses an earlier change, one already undone, and one of another ticket", () => {
      classify([network(41)]);
      classify([{ ...network(41), priority: "low" }]);
      const [latest, earlier] = entries();
      if (!latest || !earlier) throw new Error("Expected two entries");
      expect(() => undo(earlier)).toThrow("a later one must be undone first");
      expect(() => undo({ ...latest, ticketId: 47 })).toThrow("ticket 47");
      undo(latest);
      expect(() => undo(latest)).toThrow("already undone");
      expect(store.get(41)?.priority).toBe("high");
    });
  });

  it("previews a change without making it", () => {
    const before = store.preview({ kind: "merge", duplicateId: 47, originalId: 41 });
    expect(before.map((ticket) => ticket.id)).toEqual([47, 41]);
    expect(store.get(47)?.status).toBe("new");
    expect(store.history(47)).toEqual([]);
  });

  it("records where a change was approved", () => {
    merge(47, 41);
    expect(store.history(47)[0]?.detail).toBe("merged into ticket 41 (approved in a test)");
  });
});
