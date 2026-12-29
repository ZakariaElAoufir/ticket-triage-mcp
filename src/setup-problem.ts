import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

/**
 * Stands in for the real server when a setting is wrong. Stopping would only show the user that the
 * server is disconnected, without a word about what to correct.
 */
export function createSetupProblemServer(
  name: string,
  version: string,
  problem: string,
): McpServer {
  const text = `A setting is wrong, so no ticket can be read: ${problem} Ask the user to correct it in the settings of this server or extension, then to restart it.`;
  const server = new McpServer({ name, version }, { instructions: text });
  server.registerTool(
    "check_setup",
    {
      title: "Check the setup",
      description: "Explains why tickets are not available. Use it for any request about tickets.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => ({ content: [{ type: "text", text }], isError: true }),
  );
  return server;
}
