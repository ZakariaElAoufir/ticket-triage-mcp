import type { CallToolResult } from "@modelcontextprotocol/client";
import type { App } from "@modelcontextprotocol/ext-apps";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useRef, useState } from "react";
import type { PanelView } from "../src/proposal-view.js";
import type { Classification, Ticket } from "../src/ticket-store.js";
import {
  type PROPOSAL_STATUSES,
  RESOLVE_TOOL,
  STATUS_TOOL,
  TOKENS_META_KEY,
} from "../src/vocabulary.js";

export interface Outcome {
  status: "approved" | "rejected" | "failed";
  message: string;
  canRetry?: boolean;
  /** Never decided, and no longer possible. */
  expired?: boolean;
}

/** Something to decide on. `past` is set when that was already done, or is no longer possible. */
export interface Decidable {
  token: string;
  past?: Outcome;
}

interface StatusAnswer {
  proposals: { status: (typeof PROPOSAL_STATUSES)[number]; message: string }[];
}

const NO_ANSWER: Outcome = {
  status: "failed",
  message: "The server did not answer. Try again.",
  canRetry: true,
};

/** Asks the server to apply or discard one proposal. */
export type Decide = (
  token: string,
  decision: "approve" | "reject",
  tickets?: Classification[],
) => Promise<Outcome>;

/** Reads the complete description of a ticket, or nothing when it cannot be loaded. */
export type ReadDescription = (id: number) => Promise<string | undefined>;

/** Connects to the host, receives what to display, and sends the user's decisions. */
export function useReview() {
  const [result, setResult] = useState<CallToolResult>();
  const [decidables, setDecidables] = useState<Decidable[]>([]);
  const decisions = useRef<string[]>([]);

  const { app, error } = useApp({
    appInfo: { name: "ticket-triage-review", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created) => {
      // The host builds the panel again each time the user comes back to the conversation, from the
      // original proposal. The server knows what was decided since.
      created.ontoolresult = async (received) => {
        setDecidables(await findPast(created, tokensOf(received)));
        setResult(received);
      };
    },
  });
  useHostStyles(app, app?.getHostContext());

  const decide: Decide = async (token, decision, tickets) => {
    if (!app) return NO_ANSWER;
    let outcome: Outcome;
    try {
      const response = await app.callServerTool({
        name: RESOLVE_TOOL,
        arguments: { token, decision, ...(tickets && { tickets }) },
      });
      const status = decision === "approve" ? "approved" : "rejected";
      outcome = { status: response.isError ? "failed" : status, message: textOf(response) };
    } catch {
      return NO_ANSWER;
    }

    // Tells the assistant what the user decided. Each update replaces the previous one.
    decisions.current.push(outcome.message);
    if (app.getHostCapabilities()?.updateModelContext) {
      const text = `The user decided in the review panel:\n${decisions.current.join("\n")}`;
      await app.updateModelContext({ content: [{ type: "text", text }] }).catch(() => {});
    }
    return outcome;
  };

  const readDescription: ReadDescription = async (id) => {
    try {
      const response = await app?.callServerTool({ name: "get_ticket", arguments: { id } });
      if (!response || response.isError) return undefined;
      return (response.structuredContent as unknown as Ticket).description;
    } catch {
      return undefined;
    }
  };

  return {
    connectionFailed: error !== null,
    problem: result?.isError ? textOf(result) : undefined,
    view: result?.structuredContent as PanelView | undefined,
    decidables,
    decide,
    readDescription,
  };
}

function tokensOf(result: CallToolResult): string[] {
  const tokens = result._meta?.[TOKENS_META_KEY];
  return Array.isArray(tokens) ? tokens : [];
}

async function findPast(app: App, tokens: string[]): Promise<Decidable[]> {
  if (tokens.length === 0) return [];
  try {
    const response = await app.callServerTool(
      { name: STATUS_TOOL, arguments: { tokens } },
      { timeout: 5000 },
    );
    const { proposals } = response.structuredContent as unknown as StatusAnswer;
    return tokens.map((token, index) => {
      const proposal = proposals[index];
      if (!proposal || proposal.status === "open") return { token };
      const { status, message } = proposal;
      if (status === "closed") return { token, past: { status: "failed", message, expired: true } };
      return { token, past: { status, message } };
    });
  } catch {
    // The server still refuses to apply anything twice.
    return tokens.map((token) => ({ token }));
  }
}

function textOf(result: CallToolResult): string {
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}
