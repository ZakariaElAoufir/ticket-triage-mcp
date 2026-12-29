import { useState } from "react";
import type { ActivityPage } from "../src/ticket-store.js";
import { ACTIONS } from "../src/vocabulary.js";
import {
  type Entry,
  filterHistory,
  groupByDay,
  type HistoryFilter,
  LAST_7_DAYS,
} from "./history-filter.js";
import type { Decidable, Decide } from "./use-review.js";

const PAGE_SIZE = 10;

interface HistoryListProps extends ActivityPage {
  /** One per entry, with an empty token when it cannot be undone. */
  decidables: Decidable[];
  decide: Decide;
}

export function HistoryList({ total, entries, decidables, decide }: HistoryListProps) {
  const [filter, setFilter] = useState<HistoryFilter>({ search: "", action: "", day: "" });
  const [page, setPage] = useState(0);
  if (entries.length === 0) return <p>No changes to show.</p>;

  const update = (change: Partial<HistoryFilter>) => {
    setFilter({ ...filter, ...change });
    setPage(0);
  };

  const found = filterHistory(entries, filter);
  const pageCount = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const start = page * PAGE_SIZE;
  const visible = new Set(found.slice(start, start + PAGE_SIZE));
  const days = groupByDay(entries);
  const decidableOf = new Map(entries.map((entry, index) => [entry.id, decidables[index]]));

  return (
    <>
      <h1>
        {entries.length < total
          ? `Latest ${entries.length} of ${total} changes`
          : total === 1
            ? "1 change"
            : `${total} changes`}
      </h1>
      {decidables.some(({ past }) => past?.expired) && (
        <p className="muted">
          This list is from earlier. To undo a change, ask the assistant to show the history again.
        </p>
      )}
      <div className="filters">
        <label>
          Search
          <input
            type="search"
            placeholder="#47, printer…"
            value={filter.search}
            onChange={(event) => update({ search: event.target.value })}
          />
        </label>
        <label>
          Action
          <select
            value={filter.action}
            onChange={(event) => update({ action: event.target.value })}
          >
            <option value="">All</option>
            {ACTIONS.map((action) => (
              <option key={action} value={action}>
                {capitalize(action)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Date
          <select value={filter.day} onChange={(event) => update({ day: event.target.value })}>
            <option value="">Any day</option>
            <option value={LAST_7_DAYS}>Last 7 days</option>
            {days.map(([day, changes]) => (
              <option key={day} value={day}>
                {formatDay(day)} ({changes.length})
              </option>
            ))}
          </select>
        </label>
      </div>
      {/* Rows are hidden rather than removed, so they keep the result of their undo. */}
      {days.map(([day, changes]) => (
        <section
          key={day}
          className="day"
          aria-label={formatDay(day)}
          hidden={!changes.some((entry) => visible.has(entry))}
        >
          <h2>{formatDay(day)}</h2>
          <ol className="history">
            {changes.map((entry) => (
              <li key={entry.id} hidden={!visible.has(entry)}>
                <HistoryEntry entry={entry} decidable={decidableOf.get(entry.id)} decide={decide} />
              </li>
            ))}
          </ol>
        </section>
      ))}
      <nav className="pages" aria-label="Pages">
        <p className="muted" aria-live="polite">
          {found.length === 0
            ? "No change matches."
            : `${start + 1}–${start + visible.size} of ${found.length}`}
        </p>
        {pageCount > 1 && (
          <>
            <button type="button" disabled={page === 0} onClick={() => setPage(page - 1)}>
              Previous
            </button>
            <button
              type="button"
              disabled={page === pageCount - 1}
              onClick={() => setPage(page + 1)}
            >
              Next
            </button>
          </>
        )}
      </nav>
    </>
  );
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

const formatDay = (day: string) =>
  new Date(day).toLocaleDateString("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  });

function HistoryEntry(props: { entry: Entry; decidable: Decidable | undefined; decide: Decide }) {
  const { entry, decidable, decide } = props;
  return (
    <>
      <span className="action">{capitalize(entry.action)}</span>
      <span className="change">
        <strong>
          #{entry.ticketId} {entry.title}
        </strong>
        <span>{entry.detail}</span>
        <time className="muted" dateTime={entry.createdAt}>
          {new Date(entry.createdAt).toLocaleTimeString()}
        </time>
      </span>
      {entry.undone ? (
        <span className="muted">Undone</span>
      ) : (
        decidable?.token &&
        !decidable.past?.expired && <Undo entry={entry} {...decidable} decide={decide} />
      )}
    </>
  );
}

function Undo({ entry, token, past, decide }: Decidable & { entry: Entry; decide: Decide }) {
  const [step, setStep] = useState<"idle" | "confirm" | "busy">("idle");
  const [outcome, setOutcome] = useState(past);
  const label = `${entry.action}, ticket ${entry.ticketId}`;

  const undo = async () => {
    setStep("busy");
    setOutcome(await decide(token, "approve"));
    setStep("idle");
  };

  return (
    <div className="undo" aria-live="polite">
      {outcome && <p className={outcome.status}>{outcome.message}</p>}
      {(!outcome || outcome.canRetry) && (
        <>
          {step !== "idle" && (
            <button
              type="button"
              className="primary"
              disabled={step === "busy"}
              aria-label={`Confirm undo: ${label}`}
              onClick={undo}
            >
              Confirm undo
            </button>
          )}
          {/* Turns into Cancel in the same place, so a double click cannot undo anything. */}
          <button
            type="button"
            disabled={step === "busy"}
            aria-label={`${step === "idle" ? "Undo" : "Cancel undo"}: ${label}`}
            onClick={() => setStep(step === "idle" ? "confirm" : "idle")}
          >
            {step === "idle" ? "Undo" : "Cancel"}
          </button>
        </>
      )}
    </div>
  );
}
