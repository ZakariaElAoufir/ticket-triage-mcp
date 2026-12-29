import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, type ClientCapabilities, type ElicitResult } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Ticket } from "../src/ticket-store.js";
import { RESOLVE_TOOL, STATUS_TOOL, TOKENS_META_KEY } from "../src/vocabulary.js";

const entryPoint = fileURLToPath(new URL("../dist/index.js", import.meta.url));

const PANEL: ClientCapabilities = {
  extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [RESOURCE_MIME_TYPE] } },
};
const FORMS: ClientCapabilities = { elicitation: { form: {} } };

const CLASSIFICATION = {
  tickets: [
    { id: 41, category: "network", priority: "high" },
    { id: 47, category: "network", priority: "high" },
  ],
};
const PAIRS = {
  pairs: [
    { duplicateId: 47, originalId: 41, reason: "Both lose the VPN since the client update." },
    { duplicateId: 50, originalId: 55, reason: "Mail to outside bounces." },
  ],
};

/**
 * Run by one test file per protocol, so both run at the same time: "auto" uses the current protocol
 * revision, "legacy" is what older hosts still speak.
 */
export function describeApproval(mode: "auto" | "legacy"): void {
  describe(`user approval (${mode} client)`, () => {
    let folder: string;
    let client: Client;

    beforeEach(() => {
      folder = mkdtempSync(join(tmpdir(), "ticket-triage-"));
    });

    afterEach(async () => {
      await client.close();
      rmSync(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
    });

    const connect = async (
      capabilities: ClientCapabilities,
      answer?: (message: string) => ElicitResult,
    ) => {
      client = new Client(
        { name: "test", version: "1.0.0" },
        { capabilities, versionNegotiation: { mode } },
      );
      if (answer) {
        client.setRequestHandler("elicitation/create", async ({ params }) =>
          answer(params.message),
        );
      }
      await client.connect(
        new StdioClientTransport({
          command: process.execPath,
          args: [entryPoint],
          env: { TICKET_DB_PATH: join(folder, "tickets.db") },
          stderr: "ignore",
        }),
      );
    };

    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args });
    const get = async (id: number) =>
      (await call("get_ticket", { id })).structuredContent as unknown as Ticket;
    const tokensOf = (result: Awaited<ReturnType<typeof call>>) =>
      result._meta?.[TOKENS_META_KEY] as string[];

    describe("in the review panel", () => {
      beforeEach(() => connect(PANEL));

      it("is the only place able to change tickets", async () => {
        const { tools } = await client.listTools();
        const changing = tools.filter((tool) => !tool.annotations?.readOnlyHint);
        expect(changing.map((tool) => tool.name)).toEqual([RESOLVE_TOOL]);
        expect(changing[0]?._meta?.ui).toEqual({ visibility: ["app"] });
      });

      it("displays a self-contained page", async () => {
        const { tools } = await client.listTools();
        const tool = tools.find(({ name }) => name === "propose_merges");
        const panel = tool?._meta?.ui as { resourceUri: string } | undefined;
        const { contents } = await client.readResource({ uri: panel?.resourceUri ?? "" });
        expect(contents).toMatchObject([
          { mimeType: RESOURCE_MIME_TYPE, text: expect.stringMatching(/^<!doctype html>/i) },
        ]);
        expect(JSON.stringify(contents)).not.toMatch(/<(script|link)[^>]+(src|href)=/);
      });

      it("applies a classification after approval, with the user's corrections", async () => {
        const proposed = await call("propose_classification", CLASSIFICATION);
        expect(proposed.structuredContent).toMatchObject({
          kind: "classify",
          items: [{ ticket: { id: 41 }, proposed: { id: 41 } }, { ticket: { id: 47 } }],
        });
        expect((await get(41)).status).toBe("new");

        const kept = [{ id: 47, category: "access", priority: "low" }];
        const [token] = tokensOf(proposed);
        await call(RESOLVE_TOOL, { token, decision: "approve", tickets: kept });
        expect((await get(41)).status).toBe("new");
        expect(await get(47)).toMatchObject({ status: "triaged", ...kept[0] });
      });

      it("decides on each pair separately", async () => {
        const [first, second] = tokensOf(await call("propose_merges", PAIRS));
        await call(RESOLVE_TOOL, { token: first, decision: "approve" });
        await call(RESOLVE_TOOL, { token: second, decision: "reject" });
        expect((await get(47)).duplicateOf).toBe(41);
        expect((await get(50)).duplicateOf).toBeNull();
      });

      it("undoes a merge after approval", async () => {
        const [merge] = tokensOf(await call("propose_merges", PAIRS));
        await call(RESOLVE_TOOL, { token: merge, decision: "approve" });
        const [unmerge] = tokensOf(await call("propose_unmerge", { id: 47 }));
        expect((await get(47)).duplicateOf).toBe(41);
        await call(RESOLVE_TOOL, { token: unmerge, decision: "approve" });
        expect(await get(47)).toMatchObject({ status: "new", duplicateOf: null });
      });

      it("undoes a change from the history, once and only with the panel's token", async () => {
        const [merge] = tokensOf(await call("propose_merges", PAIRS));
        await call(RESOLVE_TOOL, { token: merge, decision: "approve" });

        const shown = await call("list_history", {});
        const [undo] = tokensOf(shown);
        const { _meta, ...visible } = shown;
        expect(undo).toBeTruthy();
        expect(JSON.stringify(visible)).not.toContain(undo);
        expect((await get(47)).duplicateOf).toBe(41);

        await call(RESOLVE_TOOL, { token: undo, decision: "approve" });
        expect(await get(47)).toMatchObject({ status: "new", duplicateOf: null });
        const again = await call(RESOLVE_TOOL, { token: undo, decision: "approve" });
        expect(again.isError).toBe(true);
        expect(tokensOf(await call("list_history", {}))).toEqual(["", ""]);
      });

      it("never shows the token to the assistant", async () => {
        const { _meta, ...visible } = await call("propose_merges", PAIRS);
        const tokens = _meta?.[TOKENS_META_KEY] as string[];
        expect(tokens).toHaveLength(2);
        for (const token of tokens) expect(JSON.stringify(visible)).not.toContain(token);
      });

      it("remembers each decision, even after the server restarts", async () => {
        const statuses = async (tokens: string[]) => {
          const { structuredContent } = await call(STATUS_TOOL, { tokens });
          const { proposals } = structuredContent as unknown as {
            proposals: { status: string; message: string }[];
          };
          return proposals;
        };
        const merges = tokensOf(await call("propose_merges", PAIRS));
        const outdated = tokensOf(await call("propose_merges", PAIRS));
        const waiting = tokensOf(await call("propose_classification", CLASSIFICATION));
        const [first, second] = merges;
        await call(RESOLVE_TOOL, { token: first, decision: "approve" });
        await call(RESOLVE_TOOL, { token: second, decision: "reject" });
        await call(RESOLVE_TOOL, { token: outdated[0], decision: "approve" });

        const tokens = [...merges, outdated[0] ?? "", ...waiting, "unknown"];
        const before = await statuses(tokens);
        expect(before.map(({ status }) => status)).toEqual([
          "approved",
          "rejected",
          "failed",
          "open",
          "closed",
        ]);
        expect(before[0]?.message).toContain("Ticket 47 is merged into ticket 41");
        expect(before[2]?.message).toContain("has changed");

        await client.close();
        await connect(PANEL);
        const after = await statuses(tokens);
        expect(after.slice(0, 3)).toEqual(before.slice(0, 3));
        // Never decided, and the server forgot it: it can only be proposed again.
        expect(after[3]?.status).toBe("closed");
      });

      it("refuses an approval without the right token", async () => {
        await call("propose_merges", PAIRS);
        for (const token of ["", "47", "00000000-0000-0000-0000-000000000000"]) {
          const result = await call(RESOLVE_TOOL, { token, decision: "approve" });
          expect(result.isError).toBe(true);
        }
        expect((await get(47)).status).toBe("new");
      });
    });

    describe("in a form", () => {
      const accept = (approve: boolean): ElicitResult => ({
        action: "accept",
        content: { approve },
      });

      it("asks one question per pair and applies only what is approved", async () => {
        const questions: string[] = [];
        await connect(FORMS, (message) => {
          questions.push(message);
          return accept(message.startsWith("Merge ticket 47"));
        });
        const result = await call("propose_merges", PAIRS);
        expect(questions).toHaveLength(2);
        expect(questions.join()).toContain("VPN disconnects every 10 minutes");
        expect(result.content).toEqual([
          {
            type: "text",
            text: "Approved. Ticket 47 is merged into ticket 41.\nRejected. Nothing was changed.",
          },
        ]);
        expect((await get(47)).duplicateOf).toBe(41);
        expect((await get(50)).duplicateOf).toBeNull();
      });

      it.each<[string, ElicitResult]>([
        ["declined", { action: "decline" }],
        ["cancelled", { action: "cancel" }],
        ["left unapproved", accept(false)],
      ])("changes nothing when the form is %s", async (_case, answer) => {
        await connect(FORMS, () => answer);
        await call("propose_classification", CLASSIFICATION);
        expect((await get(41)).status).toBe("new");
      });
    });

    it("is read-only when the client cannot ask the user", async () => {
      await connect({});
      const result = await call("propose_merges", PAIRS);
      expect(result).toMatchObject({ isError: true });
      expect(JSON.stringify(result)).toContain("read-only");
      expect(result._meta?.[TOKENS_META_KEY]).toBeUndefined();
      expect((await get(47)).status).toBe("new");
    });
  });
}
