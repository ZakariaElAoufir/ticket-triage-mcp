import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeIssue {
  id: number;
  number: number;
  title: string;
  body: string;
  user: { login: string };
  labels: { name: string }[];
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  state_reason: string | null;
}

/** Answers for one request instead of the fake, when it returns true. */
type Intercept = (request: IncomingMessage, response: ServerResponse) => boolean;

/** A small GitHub that remembers its issues. It handles only what the server uses. */
export async function startFakeGitHub(numbers: number[]) {
  const date = "2026-01-01T00:00:00Z";
  const issues = new Map(
    numbers.map((number): [number, FakeIssue] => [
      number,
      {
        id: number + 1000,
        number,
        title: `Issue ${number}`,
        body: "It fails.",
        user: { login: "ada" },
        labels: [],
        created_at: date,
        updated_at: date,
        closed_at: null,
        state_reason: null,
      },
    ]),
  );
  /** Every change received, such as "PATCH /2 {...}". */
  const writes: string[] = [];
  const fake = { issues, writes, url: "", intercept: undefined as Intercept | undefined, close };

  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    const path = decodeURIComponent((request.url ?? "").replace("/repos/acme/app/issues", ""));
    if (request.method !== "GET") writes.push(`${request.method} ${path} ${body}`.trim());
    if (fake.intercept?.(request, response)) return;
    const { status, answer } = handle(request.method ?? "", path, body && JSON.parse(body));
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;

  function close() {
    server.closeAllConnections();
    server.close();
  }

  function handle(method: string, path: string, body: Record<string, unknown>) {
    if (path.startsWith("?")) return { status: 200, answer: [...issues.values()] };
    const [, number, , label] = path.split("/");
    const issue = issues.get(Number(number));
    if (!issue) return { status: 404, answer: {} };
    if (method === "POST") {
      issue.labels.push(...(body.labels as string[]).map((name) => ({ name })));
    } else if (method === "DELETE") {
      const kept = issue.labels.filter(({ name }) => name !== label);
      if (kept.length === issue.labels.length) return { status: 404, answer: {} };
      issue.labels = kept;
    } else if (method === "PATCH") {
      issue.closed_at = body.state === "closed" ? date : null;
      issue.state_reason = body.state_reason as string;
    }
    return { status: 200, answer: issue };
  }
}
