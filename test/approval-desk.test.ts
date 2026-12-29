import { beforeEach, describe, expect, it } from "vitest";
import { ApprovalDesk } from "../src/approval-desk.js";
import { openDatabase } from "../src/database.js";
import { type Classification, TicketStore } from "../src/ticket-store.js";

describe("approval desk", () => {
  let store: TicketStore;
  let desk: ApprovalDesk;

  beforeEach(() => {
    store = new TicketStore(openDatabase(":memory:"));
    desk = new ApprovalDesk(store);
  });

  const network = (id: number): Classification => ({ id, category: "network", priority: "high" });
  const statuses = (...ids: number[]) => ids.map((id) => store.get(id)?.status);
  const merge = { kind: "merge", duplicateId: 47, originalId: 41 } as const;

  it("changes nothing until approval", () => {
    const { token } = desk.submit(merge);
    expect(statuses(47)).toEqual(["new"]);
    desk.approve(token, "a test");
    expect(statuses(47)).toEqual(["merged"]);
  });

  it("changes nothing on rejection, and the token cannot be used afterwards", () => {
    const { token } = desk.submit(merge);
    desk.reject(token);
    expect(() => desk.approve(token, "a test")).toThrow("no longer open");
    expect(statuses(47)).toEqual(["new"]);
  });

  it("accepts a token only once", () => {
    const { token } = desk.submit(merge);
    desk.approve(token, "a test");
    expect(() => desk.approve(token, "a test")).toThrow("no longer open");
  });

  it("refuses an invented token", () => {
    desk.submit(merge);
    expect(() => desk.approve("00000000-0000-0000-0000-000000000000", "a test")).toThrow(
      "no longer open",
    );
  });

  it("refuses an impossible change right away", () => {
    expect(() => desk.submit({ ...merge, originalId: 47 })).toThrow("into itself");
  });

  it("refuses to approve tickets that changed since the proposal", () => {
    const first = desk.submit({ kind: "classify", tickets: [network(41), network(47)] });
    const second = desk.submit({
      kind: "classify",
      tickets: [{ ...network(47), priority: "low" }],
    });
    desk.approve(second.token, "a test");
    expect(() => desk.approve(first.token, "a test")).toThrow("Ticket 47 has changed");
    expect(statuses(41)).toEqual(["new"]);
  });

  it("applies only the tickets the user kept, with their corrections", () => {
    const { token } = desk.submit({ kind: "classify", tickets: [network(41), network(47)] });
    desk.approve(token, "a test", [{ ...network(47), priority: "urgent" }]);
    expect(statuses(41, 47)).toEqual(["new", "triaged"]);
    expect(store.get(47)?.priority).toBe("urgent");
  });

  it("refuses corrections that add a ticket or target a merge", () => {
    const classification = desk.submit({ kind: "classify", tickets: [network(41)] });
    expect(() => desk.approve(classification.token, "a test", [network(50)])).toThrow(
      "Only the proposed tickets",
    );
    expect(() => desk.approve(desk.submit(merge).token, "a test", [network(47)])).toThrow(
      "Only classifications",
    );
    expect(statuses(41, 47, 50)).toEqual(["new", "new", "new"]);
  });
});
