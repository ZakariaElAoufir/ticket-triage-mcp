import { createContext, type ReactNode, useContext, useState } from "react";
import type { ListedTicket } from "../src/ticket-store.js";
import type { ReadDescription } from "./use-review.js";

export const Descriptions = createContext<ReadDescription>(async () => undefined);

/** Shows the essentials of a ticket. Clicking them reveals its description. */
export function Expandable({ ticket, children }: { ticket: ListedTicket; children: ReactNode }) {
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
