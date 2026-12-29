#!/usr/bin/env node
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { ApprovalDesk } from "./approval-desk.js";
import { openDatabase } from "./database.js";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./server.js";
import { TicketStore } from "./ticket-store.js";

const store = new TicketStore(openDatabase());
const desk = new ApprovalDesk(store);

// stdout carries the MCP protocol, so logs must only ever go to stderr.
const handle = serveStdio(() => createServer(store, desk), {
  onerror: (error) => console.error(`[${SERVER_NAME}] ${error.message}`),
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void handle.close());
}

console.error(`[${SERVER_NAME}] v${SERVER_VERSION} ready`);
