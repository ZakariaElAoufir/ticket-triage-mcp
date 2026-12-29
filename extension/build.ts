import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { zipSync } from "fflate";
import { build } from "vite";

// Run from the project folder, after `npm run build`.
const folder = "build/extension";
const output = "build/ticket-triage-mcp.mcpb";

rmSync("build", { recursive: true, force: true });
await build({ configFile: "extension/vite.config.ts", logLevel: "warn" });
cpSync("dist/ui", join(folder, "dist/ui"), { recursive: true });
mkdirSync(join(folder, "data"));
for (const file of ["data/tickets.json", "package.json", "LICENSE"])
  cpSync(file, join(folder, file));

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const manifest = { ...JSON.parse(readFileSync("extension/manifest.json", "utf8")), version };
writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest, null, 2));

await tryOut();

// An extension is a ZIP file with another name.
const paths = readdirSync(folder, { recursive: true, encoding: "utf8" });
const files = paths.filter((path) => statSync(join(folder, path)).isFile());
writeFileSync(
  output,
  zipSync(
    Object.fromEntries(
      files.map((path) => [path.replaceAll("\\", "/"), readFileSync(join(folder, path))]),
    ),
    { level: 9 },
  ),
);
console.log(`${output} is ready (version ${version}).`);

/** Starts the extension with its settings left empty, as Claude Desktop does after installing it. */
async function tryOut() {
  const home = mkdtempSync(join(tmpdir(), "ticket-triage-"));
  const values: Record<string, string> = { __dirname: folder, HOME: home };
  for (const [key, setting] of Object.entries<{ default: unknown }>(manifest.user_config)) {
    values[`user_config.${key}`] = String(setting.default);
  }
  const fill = (text: string) =>
    text.replace(/\$\{([^}]+)\}/g, (_match, name: string) => {
      const value = values[name];
      if (value === undefined) throw new Error(`The manifest uses an unknown value: ${name}`);
      return value;
    });
  const { args, env } = manifest.server.mcp_config as {
    args: string[];
    env: Record<string, string>;
  };
  const client = new Client({ name: "build", version: "1.0.0" });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: args.map(fill),
        env: Object.fromEntries(Object.entries(env).map(([key, value]) => [key, fill(value)])),
        stderr: "inherit",
      }),
    );
    const { structuredContent } = await client.callTool({ name: "list_tickets", arguments: {} });
    if ((structuredContent as { total?: number } | undefined)?.total !== 100) {
      throw new Error("The extension does not list the sample tickets.");
    }
  } finally {
    await client.close();
    rmSync(home, { recursive: true, maxRetries: 5, retryDelay: 100 });
  }
}
