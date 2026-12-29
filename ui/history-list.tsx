import type { ActivityPage } from "../src/ticket-store.js";

/** Read-only: undoing a merge goes through a proposal, like any other change. */
export function HistoryList({ total, entries }: ActivityPage) {
  if (entries.length === 0) return <p>No changes to show.</p>;

  return (
    <>
      <h1>
        {entries.length < total
          ? `${entries.length} of ${total} changes`
          : total === 1
            ? "1 change"
            : `${total} changes`}
      </h1>
      <ol className="history">
        {entries.map((entry) => (
          <li key={`${entry.ticketId} ${entry.createdAt} ${entry.detail}`}>
            <span className="action">{entry.action}</span>
            <span className="change">
              <strong>
                #{entry.ticketId} {entry.title}
              </strong>
              <span>{entry.detail}</span>
            </span>
            <time className="muted" dateTime={entry.createdAt}>
              {new Date(entry.createdAt).toLocaleString()}
            </time>
          </li>
        ))}
      </ol>
    </>
  );
}
