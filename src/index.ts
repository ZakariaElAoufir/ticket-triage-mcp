#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { ApprovalDesk } from "./approval-desk.js";
import { ticketCategories } from "./categories.js";
import { openDatabase } from "./database.js";
import { GitHubSource } from "./github.js";
import { GitHubClient, type GitHubConfig, githubConfig } from "./github-client.js";
import { Publisher } from "./publisher.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
import { createSetupProblemServer } from "./setup-problem.js";
import { TicketStore } from "./ticket-store.js";

// stdout carries the MCP protocol, so logs must only ever go to stderr.
const log = (message: string) => console.error(`[${SERVER_NAME}] ${message}`);

const handle = serveStdio(prepare(), { onerror: (error) => log(error.message) });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void handle.close());
}

log(`v${SERVER_VERSION} ready`);

function prepare() {
  let categories: string[];
  let config: GitHubConfig | undefined;
  try {
    categories = ticketCategories(process.env);
    config = githubConfig(process.env);
  } catch (error) {
    const problem = error instanceof Error ? error.message : String(error);
    log(problem);
    return () => createSetupProblemServer(SERVER_NAME, SERVER_VERSION, problem);
  }

  const store = new TicketStore(openDatabase(undefined, config?.repository));
  const client = config && new GitHubClient(config);
  const github = client && {
    source: new GitHubSource(client, store),
    publisher: client.canPublish ? new Publisher(client, store) : undefined,
  };
  const desk = new ApprovalDesk(
    store,
    github &&
      (github.publisher
        ? "Saved on this computer, not published to GitHub yet."
        : "Saved on this computer only, not on GitHub."),
  );
  return () => createServer(store, desk, categories, github);
}
