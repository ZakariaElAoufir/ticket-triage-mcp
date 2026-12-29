import type { ActivityPage } from "../src/ticket-store.js";

export type Entry = ActivityPage["entries"][number];

export interface HistoryFilter {
  search: string;
  /** Empty for every action. */
  action: string;
  /** Empty for every day, LAST_7_DAYS, or a day as returned by dayOf. */
  day: string;
}

export const LAST_7_DAYS = "last-7-days";

/** The calendar day of a change, in the user's time zone. */
export const dayOf = (entry: Entry) => new Date(entry.createdAt).toDateString();

export function filterHistory(entries: Entry[], filter: HistoryFilter, now = new Date()): Entry[] {
  const words = filter.search.toLowerCase().split(/\s+/);
  // Today and the six days before it.
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);

  return entries.filter((entry) => {
    if (filter.action && entry.action !== filter.action) return false;
    if (filter.day === LAST_7_DAYS) {
      if (new Date(entry.createdAt) < weekStart) return false;
    } else if (filter.day && dayOf(entry) !== filter.day) return false;

    const text = `#${entry.ticketId} ${entry.title} ${entry.action} ${entry.detail}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** Entries of each day, in the order they are given. */
export function groupByDay(entries: Entry[]): [day: string, entries: Entry[]][] {
  const days = new Map<string, Entry[]>();
  for (const entry of entries) {
    const day = dayOf(entry);
    days.set(day, [...(days.get(day) ?? []), entry]);
  }
  return [...days];
}
