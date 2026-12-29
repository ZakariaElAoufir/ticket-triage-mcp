import { type ReactNode, useState } from "react";
import type { ProposalView } from "../src/proposal-view.js";
import type { Classification, ListedTicket } from "../src/ticket-store.js";
import { PRIORITIES } from "../src/vocabulary.js";
import { Descriptions, Expandable } from "./expandable.js";
import { HistoryList } from "./history-list.js";
import { PublicationList } from "./publication-list.js";
import { type Decidable, type Decide, type Outcome, useReview } from "./use-review.js";

export function ReviewPanel() {
  const { readDescription, ...review } = useReview();
  return (
    <Descriptions value={readDescription}>
      <Content {...review} />
    </Descriptions>
  );
}

function Content(props: Omit<ReturnType<typeof useReview>, "readDescription">) {
  const { connectionFailed, problem, view, decidables, decide } = props;

  if (connectionFailed) return <p>This panel could not connect. Ask the assistant to try again.</p>;
  if (problem) return <p>{problem}</p>;
  if (!view) return <p className="muted">Loading…</p>;
  if (view.kind === "history") {
    return <HistoryList {...view} decidables={decidables} decide={decide} />;
  }
  if (view.kind === "publish") {
    return <PublicationList {...view} decidables={decidables} decide={decide} />;
  }
  if (decidables.length === 0) {
    return <p>This proposal can no longer be approved. Ask the assistant to propose it again.</p>;
  }

  if (view.kind === "classify") {
    return <ClassificationReview {...view} {...at(decidables, 0)} decide={decide} />;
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
              key={decidables[index]?.token}
              {...item}
              {...at(decidables, index)}
              decide={decide}
              approve="Merge"
              reject="Ignore"
            />
          ))
        : view.items.map((item, index) => (
            <PairReview
              key={decidables[index]?.token}
              {...item}
              {...at(decidables, index)}
              decide={decide}
              approve="Separate"
              reject="Keep merged"
            />
          ))}
    </>
  );
}

const at = (decidables: Decidable[], index: number) => decidables[index] ?? { token: "" };

interface PairReviewProps extends Decidable {
  duplicate: ListedTicket;
  original: ListedTicket;
  reason?: string;
  decide: Decide;
  approve: string;
  reject: string;
}

function PairReview(props: PairReviewProps) {
  const { duplicate, original, reason, token, past, decide, approve, reject } = props;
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
        past={past}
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

type ClassifyView = Extract<ProposalView, { kind: "classify" }>;

function ClassificationReview(props: ClassifyView & Decidable & { decide: Decide }) {
  const { items, categories, token, past, decide } = props;
  const [rows, setRows] = useState(() => items.map(({ proposed }) => ({ proposed, kept: true })));
  const [locked, setLocked] = useState(past !== undefined);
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
              {/* After coming back, the choices would show the proposal, not what was approved. */}
              <div className="ticket">
                {!past && (
                  <input
                    type="checkbox"
                    aria-label={`Classify ticket ${ticket.id}`}
                    checked={row.kept}
                    disabled={locked}
                    onChange={(event) => update(index, { kept: event.target.checked })}
                  />
                )}
                <Expandable ticket={ticket}>
                  <strong>
                    #{ticket.id} {ticket.title}
                  </strong>
                  <span className="muted">
                    {past ? "Before" : "Now"}:{" "}
                    {ticket.category ? `${ticket.category}, ${ticket.priority}` : "not classified"}
                  </span>
                </Expandable>
              </div>
              {!past && (
                <>
                  <Choice
                    label={`Category of ticket ${ticket.id}`}
                    options={categories}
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
                </>
              )}
            </li>
          );
        })}
      </ul>
      <Decision
        label="Classification"
        approve={kept.length === 1 ? "Classify 1 ticket" : `Classify ${kept.length} tickets`}
        reject="Reject all"
        past={past}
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
  past: Outcome | undefined;
  onDecide: (decision: "approve" | "reject") => Promise<Outcome>;
}) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState(props.past);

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
