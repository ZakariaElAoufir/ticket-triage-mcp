import { createContext, type ReactNode, useContext, useState } from "react";
import type { ProposalView } from "../src/proposal-view.js";
import type { Classification, ListedTicket } from "../src/ticket-store.js";
import { CATEGORIES, PRIORITIES } from "../src/vocabulary.js";
import { HistoryList } from "./history-list.js";
import { type Decide, type Outcome, type ReadDescription, useReview } from "./use-review.js";

const Descriptions = createContext<ReadDescription>(async () => undefined);

export function ReviewPanel() {
  const { readDescription, ...review } = useReview();
  return (
    <Descriptions value={readDescription}>
      <Content {...review} />
    </Descriptions>
  );
}

function Content(props: Omit<ReturnType<typeof useReview>, "readDescription">) {
  const { connectionFailed, problem, view, tokens, decide } = props;

  if (connectionFailed) return <p>This panel could not connect. Ask the assistant to try again.</p>;
  if (problem) return <p>{problem}</p>;
  if (!view) return <p className="muted">Loading…</p>;
  if (view.kind === "history") {
    return <HistoryList {...view} tokens={tokens} decide={decide} />;
  }
  if (tokens.length === 0) {
    return <p>This proposal can no longer be approved. Ask the assistant to propose it again.</p>;
  }

  if (view.kind === "classify") {
    return <ClassificationReview items={view.items} token={tokens[0] ?? ""} decide={decide} />;
  }

  const count = view.items.length;
  return (
    <>
      <h1>
        {view.kind === "unmerge"
          ? "Undo this merge?"
          : count === 1
            ? "Is this a duplicate?"
            : `Are these ${count} pairs duplicates?`}
      </h1>
      {view.kind === "merge"
        ? view.items.map((item, index) => (
            <PairReview
              key={tokens[index]}
              {...item}
              token={tokens[index] ?? ""}
              decide={decide}
              approve="Merge"
              reject="Ignore"
            />
          ))
        : view.items.map((item, index) => (
            <PairReview
              key={tokens[index]}
              {...item}
              token={tokens[index] ?? ""}
              decide={decide}
              approve="Separate"
              reject="Keep merged"
            />
          ))}
    </>
  );
}

interface PairReviewProps {
  duplicate: ListedTicket;
  original: ListedTicket;
  reason?: string;
  token: string;
  decide: Decide;
  approve: string;
  reject: string;
}

function PairReview(props: PairReviewProps) {
  const { duplicate, original, reason, token, decide, approve, reject } = props;
  const label = `Tickets ${duplicate.id} and ${original.id}`;
  return (
    <section aria-label={label}>
      <div className="pair">
        <TicketCard ticket={original} position="Original, kept" />
        <TicketCard ticket={duplicate} position="Duplicate" />
      </div>
      {reason && (
        <p className="muted">
          <strong>Assistant's reason:</strong> {reason}
        </p>
      )}
      <Decision
        label={label}
        approve={approve}
        reject={reject}
        onDecide={(decision) => decide(token, decision)}
      />
    </section>
  );
}

function TicketCard({ ticket, position }: { ticket: ListedTicket; position: string }) {
  return (
    <article>
      <Expandable ticket={ticket}>
        <span className="muted">
          #{ticket.id} · {position}
        </span>
        <strong>{ticket.title}</strong>
        <span className="muted">
          {ticket.requester}, {new Date(ticket.createdAt).toLocaleString()}
        </span>
      </Expandable>
    </article>
  );
}

/** Shows the essentials of a ticket. Clicking them reveals its description. */
function Expandable({ ticket, children }: { ticket: ListedTicket; children: ReactNode }) {
  const readDescription = useContext(Descriptions);
  const [complete, setComplete] = useState<string>();
  const [status, setStatus] = useState<"idle" | "loading" | "failed">("idle");

  // A long description arrives cut. The rest is loaded the first time it is needed.
  const load = async () => {
    if (!ticket.shortened || complete !== undefined || status === "loading") return;
    setStatus("loading");
    const description = await readDescription(ticket.id);
    setComplete(description);
    setStatus(description === undefined ? "failed" : "idle");
  };

  return (
    <details onToggle={(event) => event.currentTarget.open && load()}>
      <summary>
        <span className="essentials">{children}</span>
      </summary>
      <div className="description">
        <p>{complete ?? (ticket.description || "No description.")}</p>
        {status === "loading" && <p className="muted">Loading the rest…</p>}
        {status === "failed" && (
          <p className="failed">The rest could not be loaded. Close and reopen to try again.</p>
        )}
      </div>
    </details>
  );
}

type ClassifyItems = Extract<ProposalView, { kind: "classify" }>["items"];

function ClassificationReview(props: { items: ClassifyItems; token: string; decide: Decide }) {
  const { items, token, decide } = props;
  const [rows, setRows] = useState(() => items.map(({ proposed }) => ({ proposed, kept: true })));
  const [locked, setLocked] = useState(false);
  const kept = rows.filter((row) => row.kept).map((row) => row.proposed);

  const update = (index: number, change: { kept?: boolean; proposed?: Classification }) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...change } : row)));

  return (
    <>
      <h1>{items.length === 1 ? "Classify this ticket?" : `Classify ${items.length} tickets?`}</h1>
      <ul>
        {items.map(({ ticket }, index) => {
          const row = rows[index];
          if (!row) return null;
          const { proposed } = row;
          return (
            <li key={ticket.id} className={row.kept ? "" : "skipped"}>
              <div className="ticket">
                <input
                  type="checkbox"
                  aria-label={`Classify ticket ${ticket.id}`}
                  checked={row.kept}
                  disabled={locked}
                  onChange={(event) => update(index, { kept: event.target.checked })}
                />
                <Expandable ticket={ticket}>
                  <strong>
                    #{ticket.id} {ticket.title}
                  </strong>
                  <span className="muted">
                    Now:{" "}
                    {ticket.category ? `${ticket.category}, ${ticket.priority}` : "not classified"}
                  </span>
                </Expandable>
              </div>
              <Choice
                label={`Category of ticket ${ticket.id}`}
                options={CATEGORIES}
                value={proposed.category}
                disabled={locked || !row.kept}
                onChange={(category) => update(index, { proposed: { ...proposed, category } })}
              />
              <Choice
                label={`Priority of ticket ${ticket.id}`}
                options={PRIORITIES}
                value={proposed.priority}
                disabled={locked || !row.kept}
                onChange={(priority) => update(index, { proposed: { ...proposed, priority } })}
              />
            </li>
          );
        })}
      </ul>
      <Decision
        label="Classification"
        approve={kept.length === 1 ? "Classify 1 ticket" : `Classify ${kept.length} tickets`}
        reject="Reject all"
        canApprove={kept.length > 0}
        onDecide={async (decision) => {
          setLocked(true);
          const outcome = await decide(token, decision, decision === "approve" ? kept : undefined);
          setLocked(!outcome.canRetry);
          return outcome;
        }}
      />
    </>
  );
}

function Choice<T extends string>(props: {
  label: string;
  options: readonly T[];
  value: T;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <select
      aria-label={props.label}
      value={props.value}
      disabled={props.disabled}
      onChange={(event) => props.onChange(event.target.value as T)}
    >
      {props.options.map((option) => (
        <option key={option}>{option}</option>
      ))}
    </select>
  );
}

function Decision(props: {
  label: string;
  approve: ReactNode;
  reject: ReactNode;
  canApprove?: boolean;
  onDecide: (decision: "approve" | "reject") => Promise<Outcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>();

  const choose = async (decision: "approve" | "reject") => {
    setBusy(true);
    setOutcome(await props.onDecide(decision));
    setBusy(false);
  };

  return (
    <div className="decision" aria-live="polite">
      {outcome && <p className={outcome.status}>{outcome.message}</p>}
      {(!outcome || outcome.canRetry) && (
        <>
          <button
            type="button"
            className="primary"
            disabled={busy || props.canApprove === false}
            aria-label={`${props.approve}: ${props.label}`}
            onClick={() => choose("approve")}
          >
            {props.approve}
          </button>
          <button
            type="button"
            disabled={busy}
            aria-label={`${props.reject}: ${props.label}`}
            onClick={() => choose("reject")}
          >
            {props.reject}
          </button>
        </>
      )}
    </div>
  );
}
