#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { ApprovalDesk } from "./approval-desk.js";
import { ticketCategories } from "./categories.js";
import { openDatabase } from "./database.js";
import { GitHubSource, githubConfig } from "./github.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
import { TicketStore } from "./ticket-store.js";

const categories = ticketCategories(process.env);
const config = githubConfig(process.env);
const store = new TicketStore(openDatabase(undefined, config?.repository));
const github = config && new GitHubSource(config, store);
const desk = new ApprovalDesk(store, github && "Saved on this computer only, not on GitHub.");

// stdout carries the MCP protocol, so logs must only ever go to stderr.
const handle = serveStdio(() => createServer(store, desk, categories, github), {
  onerror: (error) => console.error(`[${SERVER_NAME}] ${error.message}`),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void handle.close());
}

console.error(`[${SERVER_NAME}] v${SERVER_VERSION} ready`);
