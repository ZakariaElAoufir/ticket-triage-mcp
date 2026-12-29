import { useState } from "react";
import type { ActivityPage } from "../src/ticket-store.js";
import type { Decide, Outcome } from "./use-review.js";

type Entry = ActivityPage["entries"][number];

interface HistoryListProps extends ActivityPage {
  /** One per entry, empty when it cannot be undone. */
  tokens: string[];
  decide: Decide;
}

export function HistoryList({ total, entries, tokens, decide }: HistoryListProps) {
  const [search, setSearch] = useState("");
  if (entries.length === 0) return <p>No changes to show.</p>;

  const words = search.toLowerCase().split(/\s+/);
  const matches = (entry: Entry) => {
    const text = `#${entry.ticketId} ${entry.title} ${entry.action} ${entry.detail}`.toLowerCase();
    return words.every((word) => text.includes(word));
  };
  const found = entries.filter(matches).length;

  return (
    <>
      <h1>
        {entries.length < total
          ? `Latest ${entries.length} of ${total} changes`
          : total === 1
            ? "1 change"
            : `${total} changes`}
      </h1>
      <label className="search">
        Search these changes
        <input
          type="search"
          placeholder="#47, printer, merged…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <p className="muted" aria-live="polite">
        {search.trim() && (found === 0 ? "No match." : `${found} found`)}
      </p>
      <ol className="history">
        {entries.map((entry, index) => (
          // Hidden rather than removed, so a row keeps the result of its undo.
          <li key={entry.id} hidden={!matches(entry)}>
            <span className="action">{entry.action}</span>
            <span className="change">
              <strong>
                #{entry.ticketId} {entry.title}
              </strong>
              <span>{entry.detail}</span>
              <time className="muted" dateTime={entry.createdAt}>
                {new Date(entry.createdAt).toLocaleString()}
              </time>
            </span>
            {entry.undone ? (
              <span className="muted">Undone</span>
            ) : (
              tokens[index] && <Undo entry={entry} token={tokens[index]} decide={decide} />
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

function Undo({ entry, token, decide }: { entry: Entry; token: string; decide: Decide }) {
  const [step, setStep] = useState<"idle" | "confirm" | "busy">("idle");
  const [outcome, setOutcome] = useState<Outcome>();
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
