import { getUiCapability, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import {
  acceptedContent,
  type CallToolResult,
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  type InputRequiredResult,
  inputRequired,
  type McpServer,
  type ServerContext,
} from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import type { ApprovalDesk } from "./approval-desk.js";
import type { ProposalView } from "./proposal-view.js";
import { type Change, type Ticket, TicketError } from "./ticket-store.js";
import { TOKENS_META_KEY } from "./vocabulary.js";

export const REJECTED = "Rejected. Nothing was changed.";

const formSchema = z.object({
  approve: z.boolean().meta({ title: "Approve this change" }),
});

/**
 * Submits changes and gets the user's decision, never the assistant's:
 * - in the in-chat interface when the client can display it;
 * - otherwise in a form shown by the client;
 * - otherwise nothing can be changed.
 */
export async function requestApproval(
  server: McpServer,
  ctx: ServerContext,
  desk: ApprovalDesk,
  changes: Change[],
  buildView: (before: Ticket[][]) => ProposalView,
): Promise<CallToolResult | InputRequiredResult> {
  // Set only when the client comes back with the user's answers to our form.
  const answered = ctx.mcpReq.requestState<string>();
  if (answered) return applyAnswers(desk, answered.split(","), ctx);

  const canShowInterface = supportsPanel(server, ctx);
  const canShowForm = supportsForms(clientCapabilities(server, ctx));
  if (!canShowInterface && !canShowForm) {
    throw new TicketError(
      "This client cannot ask the user for approval, so tickets are read-only here. Nothing was changed.",
    );
  }

  const submitted = changes.map((change) => desk.submit(change));
  const tokens = submitted.map(({ token }) => token);
  const view = buildView(submitted.map(({ before }) => before));

  if (canShowInterface) {
    return {
      content: [
        {
          type: "text",
          text:
            "Shown to the user for approval. Nothing has been changed yet. Do not say it is done: " +
            "invite the user to decide in the panel, then stop.",
        },
      ],
      structuredContent: { ...view },
      _meta: { [TOKENS_META_KEY]: tokens },
    };
  }

  const questions = describe(view);
  return inputRequired({
    inputRequests: Object.fromEntries(
      questions.map((message, index) => [
        `change-${index}`,
        inputRequired.elicit({ message, requestedSchema: formSchema }),
      ]),
    ),
    requestState: tokens.join(","),
  });
}

/** Applies the changes held by the desk, not the tool arguments, which could have changed. */
function applyAnswers(desk: ApprovalDesk, tokens: string[], ctx: ServerContext): CallToolResult {
  const outcomes = tokens.map((token, index) => {
    const answer = acceptedContent(ctx.mcpReq.inputResponses, `change-${index}`, formSchema);
    try {
      if (answer?.approve !== true) {
        desk.reject(token);
        return REJECTED;
      }
      return summarize(desk.approve(token, "a form"), desk.reach);
    } catch (error) {
      if (!(error instanceof TicketError)) throw error;
      return `Not applied: ${error.message}`;
    }
  });
  return { content: [{ type: "text", text: outcomes.join("\n") }] };
}

export function summarize(change: Change, reach: string): string {
  return [outcome(change), reach].filter(Boolean).join(" ");
}

function outcome(change: Change): string {
  switch (change.kind) {
    case "classify":
      return `Approved. Classified: ${change.tickets
        .map(({ id, category, priority }) => `${id} (${category}, ${priority})`)
        .join(", ")}.`;
    case "merge":
      return `Approved. Ticket ${change.duplicateId} is merged into ticket ${change.originalId}.`;
    case "unmerge":
      return `Approved. Ticket ${change.id} is separated from its original.`;
    case "undo":
      return `Undone. Ticket ${change.ticketId} is back to how it was before that change.`;
  }
}

/** One question per decision. */
function describe(view: ProposalView): string[] {
  switch (view.kind) {
    case "classify": {
      const lines = view.items.map(({ ticket, proposed }) => {
        const current = ticket.category ? `${ticket.category}, ${ticket.priority}` : "unclassified";
        return `${ticket.id}: "${oneLine(ticket.title, 80)}": ${current} -> ${proposed.category}, ${proposed.priority}`;
      });
      return [`Classify these tickets?\n\n${lines.join("\n")}`];
    }
    case "merge":
      return view.items.map(
        ({ duplicate, original, reason }) =>
          `Merge ticket ${duplicate.id} into ticket ${original.id}?\n\n${quote(duplicate)}\n\n${quote(original)}\n\nAssistant's reason: ${oneLine(reason, 300)}`,
      );
    case "unmerge":
      return view.items.map(
        ({ duplicate, original }) =>
          `Separate ticket ${duplicate.id} from ticket ${original.id}?\n\n${quote(duplicate)}\n\n${quote(original)}`,
      );
  }
}

const quote = (ticket: Ticket) =>
  `${ticket.id}: "${oneLine(ticket.title, 80)}"\n"${oneLine(ticket.description, 300)}"`;

/** Keeps ticket text on one line, so it cannot imitate the rest of the question. */
function oneLine(text: string, maxLength: number): string {
  const line = text.replace(/[\s\p{C}]+/gu, " ").trim();
  return line.length > maxLength ? `${line.slice(0, maxLength - 1)}…` : line;
}

export function supportsPanel(server: McpServer, ctx: ServerContext): boolean {
  const ui = getUiCapability(clientCapabilities(server, ctx));
  return ui?.mimeTypes?.includes(RESOURCE_MIME_TYPE) ?? false;
}

function clientCapabilities(server: McpServer, ctx: ServerContext): ClientCapabilities | undefined {
  // Sent with each request by current clients (already validated by the SDK, but left untyped),
  // and once at connection by older ones.
  const envelope = ctx.mcpReq.envelope as Record<string, ClientCapabilities> | undefined;
  return envelope?.[CLIENT_CAPABILITIES_META_KEY] ?? server.server.getClientCapabilities();
}

function supportsForms(capabilities: ClientCapabilities | undefined): boolean {
  const elicitation = capabilities?.elicitation;
  // An empty object means forms only, for clients older than the "form" and "url" modes.
  return elicitation !== undefined && (elicitation.form !== undefined || !elicitation.url);
}
