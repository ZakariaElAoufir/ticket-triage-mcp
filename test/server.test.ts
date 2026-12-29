import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };
import type { Ticket, TicketPage } from "../src/ticket-store.js";

const entryPoint = fileURLToPath(new URL("../dist/index.js", import.meta.url));

// "auto" uses the current protocol revision; "legacy" is what older hosts still speak.
describe.each(["auto", "legacy"] as const)("built server over stdio (%s client)", (mode) => {
  let folder: string;
  let client: Client;

  beforeAll(async () => {
    folder = mkdtempSync(join(tmpdir(), "ticket-triage-"));
    client = new Client({ name: "test", version: "1.0.0" }, { versionNegotiation: { mode } });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [entryPoint],
        env: { TICKET_DB_PATH: join(folder, "tickets.db") },
        stderr: "ignore",
      }),
    );
  });

  afterAll(async () => {
    await client.close();
    rmSync(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
  });

  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });

  const page = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args);
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    return result.structuredContent as unknown as TicketPage;
  };

  const ids = (tickets: Ticket[]) => tickets.map((ticket) => ticket.id);

  it("identifies itself and advertises its tools", async () => {
    expect(client.getServerVersion()).toMatchObject({
      name: packageJson.name,
      version: packageJson.version,
    });
    const { tools } = await client.listTools();
    const readOnly = tools.filter((tool) => tool.annotations?.readOnlyHint);
    expect(readOnly.map((tool) => tool.name)).toEqual([
      "list_tickets",
      "get_ticket",
      "search_tickets",
      "list_history",
      "propose_classification",
      "propose_merges",
      "propose_unmerge",
      "proposal_status",
    ]);
  });

  describe("list_tickets", () => {
    it("returns the newest tickets first, without descriptions", async () => {
      const { total, tickets } = await page("list_tickets");
      expect(total).toBe(100);
      expect(ids(tickets)).toEqual(Array.from({ length: 25 }, (_, index) => 100 - index));
      expect(tickets[0]).not.toHaveProperty("description");
    });

    it("includes descriptions on request", async () => {
      const { tickets } = await page("list_tickets", { includeDescription: true, limit: 1 });
      expect(tickets[0]?.description).toMatch(/intranet search/);
    });

    it("combines filters", async () => {
      const { total, tickets } = await page("list_tickets", {
        status: "triaged",
        category: "network",
        priority: "high",
      });
      expect(total).toBe(1);
      expect(ids(tickets)).toEqual([18]);
    });

    it("pages through results without gaps or repeats", async () => {
      const first = await page("list_tickets", { status: "new", limit: 40 });
      const second = await page("list_tickets", { status: "new", limit: 40, offset: 40 });
      expect([first.total, second.total]).toEqual([60, 60]);
      expect(new Set(ids([...first.tickets, ...second.tickets])).size).toBe(60);
    });

    it("filters by date, whatever the time zone", async () => {
      const [, , third] = (await page("list_tickets", { limit: 3 })).tickets;
      const time = Date.parse(third?.createdAt ?? "");
      const inParis = new Date(time + 3_600_000).toISOString().replace("Z", "+01:00");
      expect((await page("list_tickets", { createdSince: inParis })).total).toBe(3);
    });
  });

  describe("get_ticket", () => {
    it("returns the full ticket", async () => {
      const result = await call("get_ticket", { id: 41 });
      expect(result.structuredContent).toMatchObject({
        id: 41,
        title: "VPN disconnects every 10 minutes",
        status: "new",
        category: null,
        mergedDuplicates: [],
        history: [],
      });
    });

    it("explains that a ticket does not exist", async () => {
      const result = await call("get_ticket", { id: 999 });
      expect(result.isError).toBe(true);
      expect(result.content).toEqual([{ type: "text", text: "Ticket 999 does not exist." }]);
    });
  });

  describe("search_tickets", () => {
    it("ignores case and ranks tickets matching more words first", async () => {
      const { tickets } = await page("search_tickets", { query: "VPN macbook" });
      expect(tickets[0]?.id).toBe(75);
      expect(ids(tickets)).toEqual(expect.arrayContaining([18, 41]));
    });

    it("treats special characters as ordinary text", async () => {
      expect(ids((await page("search_tickets", { query: "80%" })).tickets)).toEqual([75]);
      expect((await page("search_tickets", { query: "' OR 1=1 --zzz" })).total).toBeLessThan(100);
      expect((await page("search_tickets", { query: "_%_" })).total).toBe(0);
    });

    it("returns an empty page when nothing matches", async () => {
      expect(await page("search_tickets", { query: "xylophone" })).toEqual({
        total: 0,
        tickets: [],
      });
    });
  });

  it("list_history starts empty", async () => {
    expect((await call("list_history")).structuredContent).toEqual({
      kind: "history",
      total: 0,
      entries: [],
    });
  });

  it.each([
    ["list_tickets", { status: "banana" }],
    ["list_tickets", { limit: 1000 }],
    ["list_tickets", { createdSince: "yesterday" }],
    ["get_ticket", { id: "abc" }],
    ["search_tickets", { query: "   " }],
    ["list_history", { since: "yesterday" }],
    ["propose_classification", { tickets: [] }],
    ["propose_classification", { tickets: [{ id: 41, category: "vpn", priority: "high" }] }],
    [
      "propose_classification",
      {
        tickets: [
          { id: 41, category: "network", priority: "high" },
          { id: 41, category: "network", priority: "low" },
        ],
      },
    ],
  ])("rejects invalid input: %s %o", async (name, args) => {
    expect((await call(name, args)).isError).toBe(true);
  });
});
