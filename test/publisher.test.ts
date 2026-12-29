import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client, type ClientCapabilities } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openDatabase } from "../src/database.js";
import { GitHubSource } from "../src/github.js";
import { GitHubClient, githubConfig } from "../src/github-client.js";
import { Publisher } from "../src/publisher.js";
import { type Change, TicketStore } from "../src/ticket-store.js";
import { RESOLVE_TOOL, TOKENS_META_KEY } from "../src/vocabulary.js";
import { startFakeGitHub } from "./fake-github.js";

let github: Awaited<ReturnType<typeof startFakeGitHub>>;

beforeEach(async () => {
  github = await startFakeGitHub([1, 2, 3]);
});

afterEach(() => {
  vi.useRealTimers();
  github.close();
});

const labels = (number: number) => github.issues.get(number)?.labels.map(({ name }) => name);
const edit = (number: number, change: object) =>
  Object.assign(github.issues.get(number) ?? {}, change);

describe("publishing", () => {
  let store: TicketStore;
  let source: GitHubSource;
  let publisher: Publisher;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    store = new TicketStore(openDatabase(":memory:", "acme/app"));
    const config = { repository: "acme/app", token: "secret", apiUrl: github.url, publish: true };
    const client = new GitHubClient(config);
    source = new GitHubSource(client, store);
    publisher = new Publisher(client, store);
    await source.refresh();
  });

  const apply = (change: Change) => {
    vi.setSystemTime(Date.now() + 1000);
    store.apply(change, store.preview(change), "a test");
  };
  const classify = (id: number, category = "bug") =>
    apply({ kind: "classify", tickets: [{ id, category, priority: "high" }] });
  const merge = (duplicateId: number, originalId: number) =>
    apply({ kind: "merge", duplicateId, originalId });
  const undoLatest = () => {
    const entry = store
      .activity(undefined, { limit: 100, offset: 0 })
      .entries.find((e) => e.undoable);
    if (!entry) throw new Error("Nothing to undo");
    apply({ kind: "undo", entryId: entry.id, ticketId: entry.ticketId });
  };
  const steps = () => publisher.propose(50).items.map((item) => item.steps);
  const publishAll = async () => {
    const messages = [];
    for (const { token } of publisher.propose(50).items)
      messages.push(await publisher.publish(token));
    return messages;
  };
  const refreshLater = async () => {
    vi.setSystemTime(Date.now() + 61_000);
    await source.refresh();
  };

  it("sends nothing until the user publishes", () => {
    classify(1);
    merge(2, 1);
    expect(steps()).toEqual([['label "bug" and "priority: high"'], ["close as a duplicate of #1"]]);
    expect(github.writes).toEqual([]);
  });

  it("labels issues and closes duplicates with a link to the original, then records it", async () => {
    classify(1);
    merge(2, 1);
    expect(await publishAll()).toEqual([
      'Published ticket 1: label "bug" and "priority: high".',
      "Published ticket 2: close as a duplicate of #1.",
    ]);
    expect(github.writes).toEqual([
      'POST /1/labels {"labels":["bug","priority: high"]}',
      'PATCH /2 {"state":"closed","state_reason":"duplicate","duplicate_issue_id":1001}',
    ]);
    expect(steps()).toEqual([]);
    expect(store.history(2).at(-1)).toMatchObject({
      action: "published",
      detail: "on GitHub: close as a duplicate of #1 (approved in the review panel)",
    });
  });

  it("never sends a change undone before publishing", () => {
    classify(1);
    undoLatest();
    expect(steps()).toEqual([]);
  });

  it("reverses on GitHub a change undone after publishing", async () => {
    classify(1);
    merge(2, 1);
    await publishAll();
    await refreshLater();
    undoLatest();
    undoLatest();
    expect(steps()).toEqual([
      ['remove label "bug" and "priority: high"'],
      ["reopen, no longer a duplicate of #1"],
    ]);
    await publishAll();
    expect(labels(1)).toEqual([]);
    expect(github.issues.get(2)?.closed_at).toBeNull();
    expect(steps()).toEqual([]);
  });

  it("replaces its own labels, but never touches those added by people", async () => {
    edit(1, { labels: [{ name: "Bug" }, { name: "help wanted" }] });
    classify(1);
    await publishAll();
    expect(labels(1)).toEqual(["Bug", "help wanted", "priority: high"]);
    classify(1, "question");
    await publishAll();
    expect(labels(1)).toEqual(["Bug", "help wanted", "priority: high", "question"]);
    classify(1, "docs");
    await publishAll();
    expect(labels(1)).toEqual(["Bug", "help wanted", "priority: high", "docs"]);
  });

  it.each([
    ["edited", { body: "Something else." }, "just edited"],
    ["closed", { closed_at: "2026-01-02T00:00:00Z", state_reason: "completed" }, "just closed"],
  ])("refuses an issue %s since it was shown", async (_case, change, message) => {
    classify(1);
    const [item] = publisher.propose(50).items;
    edit(1, change);
    await expect(publisher.publish(item?.token ?? "")).rejects.toThrow(message);
    await expect(publisher.publish(item?.token ?? "")).rejects.toThrow("no longer open");
    expect(github.writes).toEqual([]);
  });

  it("warns when an issue or its original was edited after the decision", async () => {
    merge(2, 1);
    classify(3);
    expect(publisher.propose(50).items.map(({ edited }) => edited)).toEqual([false, false]);
    edit(1, { body: "Something else." });
    await refreshLater();
    expect(publisher.propose(50).items.map(({ edited }) => edited)).toEqual([true, false]);
  });

  it("leaves alone an issue that someone closed on GitHub", async () => {
    classify(1);
    edit(1, { closed_at: "2026-01-02T00:00:00Z" });
    await refreshLater();
    expect(steps()).toEqual([]);
  });

  it("refuses when the decision changed since it was shown", async () => {
    classify(1);
    const [item] = publisher.propose(50).items;
    classify(1, "question");
    await expect(publisher.publish(item?.token ?? "")).rejects.toThrow("has changed since");
    expect(github.writes).toEqual([]);
  });

  it("publishes once, even with a double click", async () => {
    classify(1);
    const token = publisher.propose(50).items[0]?.token ?? "";
    const results = await Promise.allSettled([publisher.publish(token), publisher.publish(token)]);
    expect(results.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
    expect(github.writes).toHaveLength(1);
  });

  it("can be tried again after a failure half-way, without doing anything twice", async () => {
    classify(2);
    merge(2, 1);
    const token = publisher.propose(50).items[0]?.token ?? "";
    github.intercept = (request, response) => {
      if (request.method !== "PATCH") return false;
      response.writeHead(500).end();
      return true;
    };
    await expect(publisher.publish(token)).rejects.toThrow("error 500");
    expect(steps()).toHaveLength(1);
    github.intercept = undefined;
    await publisher.publish(token);
    expect(labels(2)).toEqual(["bug", "priority: high"]);
    expect(steps()).toEqual([]);

    await refreshLater();
    undoLatest();
    undoLatest();
    await publishAll();
    expect(labels(2)).toEqual([]);
  });

  it("recovers when GitHub closed the issue but its answer was lost", async () => {
    merge(2, 1);
    const token = publisher.propose(50).items[0]?.token ?? "";
    github.intercept = (request) => {
      if (request.method !== "PATCH") return false;
      edit(2, { closed_at: "2026-01-02T00:00:00Z", state_reason: "duplicate" });
      request.socket.destroy();
      return true;
    };
    await expect(publisher.publish(token)).rejects.toThrow("could not be reached");
    github.intercept = undefined;
    await publisher.publish(token);
    expect(steps()).toEqual([]);
  });

  it.each([
    [403, {}, "token can change its issues"],
    [403, { "retry-after": "60" }, "request limit"],
    [301, { location: "/elsewhere" }, "renamed or moved"],
  ])("explains error %i %o", async (status, headers, message) => {
    classify(1);
    github.intercept = (request, response) => {
      if (request.method === "GET") return false;
      response.writeHead(status, headers).end();
      return true;
    };
    await expect(publishAll()).rejects.toThrow(message);
    expect(github.writes).toHaveLength(1);
  });
});

describe("the publishing setting", () => {
  const env = { TICKET_GITHUB_REPO: "acme/app", TICKET_GITHUB_TOKEN: "secret" };

  it("is off unless the user turns it on, and needs a token", () => {
    expect(githubConfig(env)?.publish).toBe(false);
    expect(githubConfig({ ...env, TICKET_GITHUB_PUBLISH: "true" })?.publish).toBe(true);
    expect(() => githubConfig({ ...env, TICKET_GITHUB_PUBLISH: "yes" })).toThrow("true");
    expect(() =>
      githubConfig({ TICKET_GITHUB_REPO: "acme/app", TICKET_GITHUB_PUBLISH: "true" }),
    ).toThrow("needs a token");
  });

  it("blocks every change when it is off", async () => {
    const config = { repository: "acme/app", token: "secret", apiUrl: github.url, publish: false };
    const client = new GitHubClient(config);
    await expect(client.write("PATCH", "/1", { state: "closed" })).rejects.toThrow("turned off");
    expect(github.writes).toEqual([]);
  });
});

describe("the built server", () => {
  let folder: string;
  let client: Client;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "ticket-triage-"));
  });

  afterEach(async () => {
    await client.close();
    rmSync(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
  });

  const PANEL = {
    extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [RESOURCE_MIME_TYPE] } },
  };
  const connect = async (publish: string, capabilities: ClientCapabilities) => {
    client = new Client({ name: "test", version: "1.0.0" }, { capabilities });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
        env: {
          TICKET_DB_PATH: join(folder, "tickets.db"),
          TICKET_GITHUB_REPO: "acme/app",
          TICKET_GITHUB_TOKEN: "secret",
          TICKET_GITHUB_PUBLISH: publish,
          TICKET_GITHUB_API_URL: github.url,
        },
        stderr: "ignore",
      }),
    );
  };
  const call = (name: string, args: Record<string, unknown> = {}) =>
    client.callTool({ name, arguments: args });
  const tokensOf = (result: Awaited<ReturnType<typeof call>>) =>
    (result._meta?.[TOKENS_META_KEY] ?? []) as string[];

  it("offers publishing only when it is on", async () => {
    await connect("false", PANEL);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).not.toContain("show_unpublished");
  });

  it("publishes only with the token that the panel receives", async () => {
    await connect("true", PANEL);
    await call("list_tickets");
    const tickets = [{ id: 1, category: "bug", priority: "low" }];
    const [approval] = tokensOf(await call("propose_classification", { tickets }));
    const approved = await call(RESOLVE_TOOL, { token: approval, decision: "approve" });
    expect(JSON.stringify(approved.content)).toContain("not published to GitHub yet");
    expect(github.writes).toEqual([]);

    const { tools } = await client.listTools();
    const changing = tools.filter((tool) => !tool.annotations?.readOnlyHint);
    expect(changing.map(({ name }) => name)).toEqual([RESOLVE_TOOL]);

    const shown = await call("show_unpublished");
    const [token] = tokensOf(shown);
    const { _meta, ...visible } = shown;
    expect(token).toBeTruthy();
    expect(JSON.stringify(visible)).not.toContain(token);
    expect(JSON.stringify(shown)).not.toContain("secret");
    expect(shown.structuredContent).toMatchObject({ kind: "publish", total: 1 });
    expect(github.writes).toEqual([]);

    const left = tokensOf(await call("show_unpublished"));
    await call(RESOLVE_TOOL, { token: left[0], decision: "reject" });
    expect(github.writes).toEqual([]);

    const result = await call(RESOLVE_TOOL, { token, decision: "approve" });
    expect(JSON.stringify(result.content)).toContain("Published ticket 1");
    expect(labels(1)).toEqual(["bug", "priority: low"]);
  });

  it("explains a wrong setting instead of stopping", async () => {
    await connect("maybe", PANEL);
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name)).toEqual(["check_setup"]);
    const result = await call("check_setup");
    expect(JSON.stringify(result.content)).toContain("TICKET_GITHUB_PUBLISH must be");
    expect(JSON.stringify(result.content)).not.toContain("secret");
  });

  it("does not publish from a client without the panel", async () => {
    await connect("true", { elicitation: { form: {} } });
    const result = await call("show_unpublished");
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("panel");
  });
});
