import { useState } from "react";
import type { PublicationView } from "../src/proposal-view.js";
import { Expandable } from "./expandable.js";
import type { Decidable, Decide, Outcome } from "./use-review.js";

interface PublicationListProps extends PublicationView {
  decidables: Decidable[];
  decide: Decide;
}

export function PublicationList({
  repository,
  total,
  items,
  decidables,
  decide,
}: PublicationListProps) {
  // An issue edited since the decision must be read again, so it is left out at first.
  const [rows, setRows] = useState(() =>
    items.map(({ edited }, index) => {
      const past = decidables[index]?.past;
      return { selected: past ? past.status === "approved" : !edited, outcome: past };
    }),
  );
  const [busy, setBusy] = useState(false);
  if (items.length === 0) return <p>Everything is already published on GitHub.</p>;

  const update = (index: number, change: { selected?: boolean; outcome?: Outcome }) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...change } : row)));

  const isDone = (index: number) => rows[index]?.outcome?.status === "approved";
  const selected = items.flatMap((_, index) =>
    rows[index]?.selected && !isDone(index) ? [index] : [],
  );
  const remaining = items.filter((_, index) => !isDone(index)).length;
  const isClosed = (index: number) => isDone(index) || decidables[index]?.past !== undefined;

  /** One ticket at a time, and stops at the first problem. */
  const publish = async () => {
    setBusy(true);
    for (const index of selected) {
      const outcome = await decide(decidables[index]?.token ?? "", "approve");
      update(index, { outcome, selected: outcome.status === "approved" });
      if (outcome.status === "failed") break;
    }
    setBusy(false);
  };

  return (
    <>
      <h1>
        {items.length < total
          ? `First ${items.length} of ${total} changes to publish`
          : total === 1
            ? "Publish this change?"
            : `Publish ${total} changes?`}
      </h1>
      <p className="muted">
        They will be visible to everyone who can see {repository}, and GitHub may notify people.
      </p>
      <ul className="publications">
        {items.map(({ ticket, steps, edited }, index) => {
          const outcome = rows[index]?.outcome;
          return (
            <li key={ticket.id}>
              <div className="ticket">
                <input
                  type="checkbox"
                  aria-label={`Publish ticket ${ticket.id}`}
                  checked={rows[index]?.selected ?? false}
                  disabled={busy || isClosed(index)}
                  onChange={(event) => update(index, { selected: event.target.checked })}
                />
                <Expandable ticket={ticket}>
                  <strong>
                    #{ticket.id} {ticket.title}
                  </strong>
                  {steps.map((step) => (
                    <span key={step}>{step.charAt(0).toUpperCase() + step.slice(1)}</span>
                  ))}
                  {edited && !outcome && (
                    <span className="failed">
                      Edited on GitHub since your decision. Read it again.
                    </span>
                  )}
                  {outcome && (
                    <span className={outcome.status}>
                      {outcome.status === "approved" ? "Published" : outcome.message}
                    </span>
                  )}
                </Expandable>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="decision">
        <p className="muted" aria-live="polite">
          {busy
            ? `Publishing… ${items.length - remaining} done`
            : remaining === 0
              ? "All published."
              : "What you leave out stays waiting."}
        </p>
        {remaining > 0 && (
          <button
            type="button"
            className="primary"
            disabled={busy || selected.length === 0}
            onClick={publish}
          >
            Publish {selected.length} to GitHub
          </button>
        )}
      </div>
    </>
  );
}
