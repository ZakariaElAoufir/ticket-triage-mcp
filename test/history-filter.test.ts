import { describe, expect, it } from "vitest";
import { dayOf, type Entry, filterHistory, groupByDay, LAST_7_DAYS } from "../ui/history-filter.js";

const NOW = new Date(2026, 11, 29, 15, 0);

const entry = (id: number, date: Date, change: Partial<Entry> = {}): Entry => ({
  id,
  ticketId: id,
  title: "Printer jam",
  action: "merged",
  detail: "merged into ticket 21",
  createdAt: date.toISOString(),
  undone: false,
  undoable: true,
  ...change,
});

const today = entry(47, new Date(2026, 11, 29, 0, 1), { title: "Excel crashes" });
const yesterday = entry(43, new Date(2026, 11, 28, 23, 59), { action: "classified" });
const sixDaysAgo = entry(42, new Date(2026, 11, 23, 0, 0));
const lastWeek = entry(41, new Date(2026, 11, 22, 23, 59));
const all = [today, yesterday, sixDaysAgo, lastWeek];

describe("history filters", () => {
  const filter = (change: Partial<Parameters<typeof filterHistory>[1]>) =>
    filterHistory(all, { search: "", action: "", day: "", ...change }, NOW);

  it("keeps everything by default", () => {
    expect(filter({})).toEqual(all);
  });

  it("filters by day and by the last 7 days, in local time", () => {
    expect(filter({ day: dayOf(yesterday) })).toEqual([yesterday]);
    expect(filter({ day: LAST_7_DAYS })).toEqual([today, yesterday, sixDaysAgo]);
  });

  it("filters by exact action", () => {
    const unmerged = entry(50, NOW, { action: "unmerged" });
    const options = { search: "", action: "merged", day: "" };
    expect(filterHistory([unmerged, today], options, NOW)).toEqual([today]);
  });

  it("requires every searched word, whatever the case", () => {
    expect(filter({ search: " EXCEL  merged " })).toEqual([today]);
    expect(filter({ search: "#43" })).toEqual([yesterday]);
    expect(filter({ search: "excel printer" })).toEqual([]);
  });

  it("combines filters", () => {
    expect(filter({ search: "printer", action: "merged", day: LAST_7_DAYS })).toEqual([sixDaysAgo]);
  });

  it("groups changes by day, keeping their order", () => {
    const later = entry(48, new Date(2026, 11, 29, 12, 0));
    expect(groupByDay([later, today, yesterday])).toEqual([
      [dayOf(today), [later, today]],
      [dayOf(yesterday), [yesterday]],
    ]);
  });
});
