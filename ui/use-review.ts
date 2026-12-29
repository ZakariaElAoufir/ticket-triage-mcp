import type { CallToolResult } from "@modelcontextprotocol/client";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useRef, useState } from "react";
import type { ProposalView } from "../src/proposal-view.js";
import type { Classification } from "../src/ticket-store.js";
import { RESOLVE_TOOL, TOKENS_META_KEY } from "../src/vocabulary.js";

export interface Outcome {
  status: "approved" | "rejected" | "failed";
  message: string;
  canRetry?: boolean;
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

/** Connects to the host, receives the proposal, and sends the user's decisions. */
export function useReview() {
  const [result, setResult] = useState<CallToolResult>();
  const decisions = useRef<string[]>([]);

  const { app, error } = useApp({
    appInfo: { name: "ticket-triage-review", version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created) => {
      created.ontoolresult = setResult;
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

  const tokens = result?._meta?.[TOKENS_META_KEY];
  return {
    connectionFailed: error !== null,
    problem: result?.isError ? textOf(result) : undefined,
    view: result?.structuredContent as ProposalView | undefined,
    tokens: Array.isArray(tokens) ? (tokens as string[]) : [],
    decide,
  };
}

function textOf(result: CallToolResult): string {
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}
