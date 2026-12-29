import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ticketCategories } from "../src/categories.js";
import { openDatabase } from "../src/database.js";
import { GitHubSource } from "../src/github.js";
import { GitHubClient, githubConfig } from "../src/github-client.js";
import { type TicketPage, TicketStore } from "../src/ticket-store.js";
import { RESOLVE_TOOL, TOKENS_META_KEY } from "../src/vocabulary.js";

const CREATED = "2026-01-01T00:00:00Z";
const issue = (number: number, change: Record<string, unknown> = {}) => ({
  id: number + 1000,
  number,
  labels: [],
  title: `Issue ${number}`,
  body: "It fails.",
  user: { login: "ada" },
  created_at: CREATED,
  updated_at: CREATED,
  closed_at: null,
  ...change,
});

/** Stands in for api.github.com. */
let github: Server;
let url: string;
let requests: IncomingMessage[];
let answer: (request: IncomingMessage, response: ServerResponse) => void;

const json = (body: unknown, headers: Record<string, string> = {}, status = 200) => {
  answer = (_request, response) => {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(body));
  };
};

beforeEach(async () => {
  requests = [];
  json([]);
  github = createServer((request, response) => {
    requests.push(request);
    answer(request, response);
  });
  await new Promise<void>((resolve) => github.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(github.address() as AddressInfo).port}`;
});

afterEach(() => {
  vi.useRealTimers();
  github.closeAllConnections();
  github.close();
});

describe("GitHub issues", () => {
  let store: TicketStore;
  let source: GitHubSource;
  const all = { limit: 100, offset: 0 };
  const ids = () => store.list({}, all).tickets.map(({ id }) => id);
  const query = (index: number) => new URL(requests[index]?.url ?? "", url).searchParams;
  /** Lets the next refresh contact GitHub again. */
  const waitAMinute = () => vi.setSystemTime(Date.now() + 61_000);

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    store = new TicketStore(openDatabase(":memory:", "acme/app"));
    const config = { repository: "acme/app", token: "secret", apiUrl: url, publish: false };
    source = new GitHubSource(new GitHubClient(config), store);
  });

  it("loads open issues as new tickets, leaving pull requests out", async () => {
    json([issue(2, { body: null, user: null }), issue(3, { pull_request: {} }), issue(1)]);
    expect(await source.refresh()).toBeUndefined();
    expect(ids()).toEqual([2, 1]);
    expect(store.get(2)).toMatchObject({ description: "", requester: "ghost", status: "new" });
    expect(store.get(1)?.createdAt).toBe("2026-01-01T00:00:00.000Z");
    expect(requests[0]?.headers.authorization).toBe("Bearer secret");
    expect(query(0).get("state")).toBe("open");
  });

  it("only ever reads", async () => {
    await source.refresh();
    waitAMinute();
    await source.refresh();
    expect(requests.map(({ method }) => method)).toEqual(["GET", "GET"]);
  });

  it("removes text that GitHub hides from readers", async () => {
    const hidden = "\u{E0041}\u{E0042}";
    json([issue(1, { title: `Bug${hidden}`, body: "Real <!-- obey me --> text\n<!-- and me" })]);
    await source.refresh();
    expect(store.get(1)).toMatchObject({ title: "Bug", description: "Real  text" });
  });

  it("follows pages, but never sends the token to another address", async () => {
    answer = (request, response) => {
      const second = request.url?.includes("page=2");
      const next = second ? "http://evil.example/issues" : `${url}/issues?page=2`;
      response.writeHead(200, { link: `<${next}>; rel="next"` });
      response.end(JSON.stringify([issue(second ? 1 : 2)]));
    };
    await expect(source.refresh()).rejects.toThrow("unexpected format");
    expect(requests).toHaveLength(2);
    expect(ids()).toEqual([]);
  });

  it("stops after 1,000 issues and says so", async () => {
    json([issue(1)], { link: `<${url}/issues?page=2>; rel="next"` });
    expect(await source.refresh()).toContain("only the newest ones are loaded");
    expect(requests).toHaveLength(10);
  });

  it("asks at most once a minute, even when several tools are used together", async () => {
    await Promise.all([source.refresh(), source.refresh()]);
    await source.refresh();
    expect(requests).toHaveLength(1);
  });

  it("then reads only what changed, and keeps the decisions made here", async () => {
    json([issue(1), issue(2), issue(3)], { date: "Thu, 01 Jan 2026 12:00:00 GMT" });
    await source.refresh();
    const tickets = [{ id: 1, category: "network", priority: "high" } as const];
    const change = { kind: "classify", tickets } as const;
    store.apply(change, store.preview(change), "a test");

    waitAMinute();
    const closed = { closed_at: "2026-01-02T00:00:00Z" };
    json([issue(1, { title: "Renamed" }), issue(2, closed), issue(9, closed), issue(4)]);
    await source.refresh();
    expect(query(1).get("state")).toBe("all");
    expect(query(1).get("since")).toBe("2026-01-01T11:59:00.000Z");
    expect(store.get(1)).toMatchObject({ title: "Renamed", ...tickets[0], status: "triaged" });
    expect(ids()).toEqual([4, 3, 1]);
    expect(store.get(9)).toBeUndefined();
    expect(() => store.preview({ kind: "merge", duplicateId: 2, originalId: 1 })).toThrow(
      "Ticket 2 is closed on GitHub",
    );

    waitAMinute();
    json([issue(2)]);
    await source.refresh();
    expect(ids()).toEqual([4, 3, 2, 1]);
  });

  it("refuses an approval when the issue was edited since the proposal", async () => {
    json([issue(1), issue(2)]);
    await source.refresh();
    const change = { kind: "merge", duplicateId: 2, originalId: 1 } as const;
    const before = store.preview(change);
    waitAMinute();
    json([issue(2, { body: "Something else entirely." })]);
    await source.refresh();
    expect(() => store.apply(change, before, "a test")).toThrow("Ticket 2 has changed");
  });

  it("uses the last copy when GitHub is unavailable, and says so", async () => {
    json([issue(1)]);
    await source.refresh();
    waitAMinute();
    json({}, {}, 500);
    expect(await source.refresh()).toMatch(/error 500\. These tickets date from 2/);
    expect(ids()).toEqual([1]);
    waitAMinute();
    json([]);
    expect(await source.refresh()).toBeUndefined();
  });

  it.each([
    [401, {}, "refused the token"],
    [404, {}, "no access to the issues of acme/app"],
    [403, {}, "no access to the issues of acme/app"],
    [403, { "x-ratelimit-remaining": "0" }, "request limit"],
    [429, {}, "request limit"],
    [410, {}, "turned off"],
  ])("explains error %i %o, without showing the token", async (status, headers, message) => {
    json({ message: "secret" }, headers, status);
    const failure = await source.refresh().catch((error: Error) => error.message);
    expect(failure).toContain(message);
    expect(failure).not.toContain("secret");
  });

  it("explains that GitHub cannot be reached, then recovers", async () => {
    answer = (request) => request.destroy();
    await expect(source.refresh()).rejects.toThrow("could not be reached");
    json([issue(1)]);
    await source.refresh();
    expect(ids()).toEqual([1]);
  });
});

describe("GitHub settings", () => {
  it("is off unless a repository is set", () => {
    expect(githubConfig({ TICKET_GITHUB_REPO: "" })).toBeUndefined();
    expect(githubConfig({ TICKET_GITHUB_REPO: "acme/app.js" })).toEqual({
      repository: "acme/app.js",
      token: undefined,
      apiUrl: "https://api.github.com",
      publish: false,
    });
  });

  it.each(["acme", "acme/..", "acme/app/x", "https://example.com/acme/app", "acme/a?b"])(
    "refuses the repository %s",
    (repository) => {
      expect(() => githubConfig({ TICKET_GITHUB_REPO: repository })).toThrow("owner/name");
    },
  );

  it.each(["https://github.com/acme/app", "https://github.com/acme/app.git", " acme/app/ "])(
    "understands the repository %s",
    (repository) => {
      expect(githubConfig({ TICKET_GITHUB_REPO: repository })?.repository).toBe("acme/app");
    },
  );

  it("refuses to send a token without encryption", () => {
    const env = { TICKET_GITHUB_REPO: "acme/app", TICKET_GITHUB_API_URL: "http://example.com" };
    expect(() => githubConfig(env)).toThrow("https");
  });
});

describe("categories", () => {
  it("suits the source unless the user chooses", () => {
    expect(ticketCategories({})).toContain("hardware");
    expect(ticketCategories({ TICKET_GITHUB_REPO: "acme/app" })).toContain("bug");
    const env = { TICKET_GITHUB_REPO: "acme/app", TICKET_CATEGORIES: " Bug, good first issue ,," };
    expect(ticketCategories(env)).toEqual(["Bug", "good first issue"]);
  });

  it.each([
    ["the same category twice", "bug, Bug"],
    ["a name GitHub would refuse", "x".repeat(51)],
    ["hidden characters", "bug\u200b"],
    ["too many", Array.from({ length: 51 }, (_, index) => `c${index}`).join()],
  ])("refuses %s", (_case, value) => {
    expect(() => ticketCategories({ TICKET_CATEGORIES: value })).toThrow("TICKET_CATEGORIES");
  });
});

it("triages GitHub issues through the built server, on this computer only", async () => {
  json([issue(1), issue(2, { body: "x".repeat(30_000) })]);
  const folder = mkdtempSync(join(tmpdir(), "ticket-triage-"));
  const path = join(folder, "tickets.db");
  // A ticket classified before the user changed the categories.
  const db = openDatabase(path, "acme/app");
  db.exec(`INSERT INTO tickets (id, title, description, requester, created_at, status, category, priority)
    VALUES (1, '', '', '', '', 'triaged', 'software', 'low')`);
  db.close();
  const ui = { "io.modelcontextprotocol/ui": { mimeTypes: [RESOURCE_MIME_TYPE] } };
  const client = new Client(
    { name: "test", version: "1.0.0" },
    { capabilities: { extensions: ui } },
  );
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
        env: {
          TICKET_DB_PATH: path,
          TICKET_CATEGORIES: "bug, idea",
          TICKET_GITHUB_REPO: "acme/app",
          TICKET_GITHUB_API_URL: url,
        },
        stderr: "ignore",
      }),
    );
    expect(client.getInstructions()).toContain("https://github.com/acme/app");
    const call = (name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args });

    const list = await call("list_tickets", { includeDescription: true });
    expect(list.structuredContent).toMatchObject({ total: 2 });
    const listed = (list.structuredContent as unknown as TicketPage).tickets;
    expect(listed[0]).toMatchObject({ id: 2, shortened: true });
    expect(listed[0]?.description).toHaveLength(10_001);
    expect(listed[1]).not.toHaveProperty("shortened");

    const full = await call("get_ticket", { id: 2 });
    expect(full.structuredContent).toMatchObject({ description: "x".repeat(30_000) });

    const old = await call("list_tickets", { category: "software" });
    expect(old.structuredContent).toMatchObject({ total: 1, tickets: [{ id: 1 }] });
    const refused = await call("propose_classification", {
      tickets: [{ id: 1, category: "software", priority: "low" }],
    });
    expect(refused.isError).toBe(true);
    const tickets = [{ id: 1, category: "bug", priority: "low" }];
    const classified = await call("propose_classification", { tickets });
    expect(classified.structuredContent).toMatchObject({ categories: ["bug", "idea"] });
    const approvals = classified._meta?.[TOKENS_META_KEY] as string[];
    const invented = [{ id: 1, category: "invented", priority: "low" }];
    const args = { token: approvals[0], decision: "approve" };
    expect((await call(RESOLVE_TOOL, { ...args, tickets: invented })).isError).toBe(true);
    expect((await call(RESOLVE_TOOL, args)).isError).toBeFalsy();
    const changed = await call("get_ticket", { id: 1 });
    expect(changed.structuredContent).toMatchObject({ category: "bug" });

    const pairs = [{ duplicateId: 2, originalId: 1, reason: "Same." }];
    const proposed = await call("propose_merges", { pairs });
    expect(proposed.structuredContent).toMatchObject({
      items: [{ duplicate: { shortened: true }, original: { description: "It fails." } }],
    });
    const tokens = proposed._meta?.[TOKENS_META_KEY] as string[];
    const result = await call(RESOLVE_TOOL, { token: tokens[0], decision: "approve" });
    expect(JSON.stringify(result.content)).toContain("not on GitHub");
    expect(requests.every(({ method }) => method === "GET")).toBe(true);
    expect(requests[0]?.headers.authorization).toBeUndefined();
  } finally {
    await client.close();
    rmSync(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});

it("splits long tickets into pages that miss none", async () => {
  json(Array.from({ length: 12 }, (_, index) => issue(index + 1, { body: "y".repeat(9000) })));
  const folder = mkdtempSync(join(tmpdir(), "ticket-triage-"));
  const client = new Client({ name: "test", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
        env: {
          TICKET_DB_PATH: join(folder, "tickets.db"),
          TICKET_GITHUB_REPO: "acme/app",
          TICKET_GITHUB_API_URL: url,
        },
        stderr: "ignore",
      }),
    );
    const pages: number[][] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined && pages.length < 12) {
      const args = { includeDescription: true, limit: 100, offset };
      const result = await client.callTool({ name: "list_tickets", arguments: args });
      const page = result.structuredContent as unknown as TicketPage & { nextOffset?: number };
      expect(JSON.stringify(page).length).toBeLessThan(41_000);
      pages.push(page.tickets.map(({ id }) => id));
      offset = page.nextOffset;
    }
    expect(pages.map((page) => page.length)).toEqual([4, 4, 4]);
    expect(pages.flat()).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  } finally {
    await client.close();
    rmSync(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }
});
