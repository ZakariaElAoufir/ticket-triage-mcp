import * as z from "zod/v4";
import { TicketError } from "./ticket-store.js";

export interface GitHubConfig {
  /** "owner/name" */
  repository: string;
  token: string | undefined;
  apiUrl: string;
  /** Whether the user allows changes to be sent to GitHub. Off unless they ask for it. */
  publish: boolean;
}

const TIMEOUT_MS = 10_000;

export const issueSchema = z.object({
  id: z.int().positive(),
  number: z.int().positive(),
  title: z.string(),
  body: z.string().nullish(),
  user: z.object({ login: z.string() }).nullish(),
  labels: z.array(z.union([z.string(), z.object({ name: z.string() })])),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  closed_at: z.iso.datetime().nullish(),
  state_reason: z.string().nullish(),
  pull_request: z.unknown().optional(),
});
export type Issue = z.infer<typeof issueSchema>;

/** Reads the settings chosen by the user. The assistant cannot change them. */
export function githubConfig(env: NodeJS.ProcessEnv): GitHubConfig | undefined {
  // The address of the repository is accepted too, since it is what people copy.
  const repository = env.TICKET_GITHUB_REPO?.trim()
    .replace(/^https:\/\/github\.com\//, "")
    .replace(/(\.git)?\/?$/, "");
  if (!repository) return undefined;
  if (!/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(repository)) {
    throw new Error('TICKET_GITHUB_REPO must look like "owner/name".');
  }
  const apiUrl = (env.TICKET_GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const { protocol, hostname } = new URL(apiUrl);
  if (protocol !== "https:" && hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error("TICKET_GITHUB_API_URL must use https, to protect the token.");
  }
  const token = env.TICKET_GITHUB_TOKEN?.trim() || undefined;
  const choice = env.TICKET_GITHUB_PUBLISH || "false";
  if (choice !== "true" && choice !== "false") {
    throw new Error('TICKET_GITHUB_PUBLISH must be "true" or "false".');
  }
  if (choice === "true" && !token) {
    throw new Error("TICKET_GITHUB_PUBLISH needs a token in TICKET_GITHUB_TOKEN.");
  }
  return { repository, token, apiUrl, publish: choice === "true" };
}

/** A failure explained to the user. */
export class GitHubError extends TicketError {}

/** The only place that contacts GitHub. */
export class GitHubClient {
  constructor(private readonly config: GitHubConfig) {}

  get repository(): string {
    return this.config.repository;
  }

  get canPublish(): boolean {
    return this.config.publish;
  }

  /** Address of a page of this repository's issues, or of what is below them. */
  issuesUrl(path = ""): string {
    return `${this.config.apiUrl}/repos/${this.config.repository}/issues${path}`;
  }

  async read(url: string): Promise<Response> {
    const response = await this.send("GET", url);
    if (!response.ok) throw new GitHubError(this.explain(response, "read"));
    return response;
  }

  async readIssue(number: number): Promise<Issue> {
    const response = await this.read(this.issuesUrl(`/${number}`));
    return parseAnswer(issueSchema, await response.json());
  }

  /** Changes something on GitHub. Refused unless the user turned publishing on. */
  async write(method: "POST" | "PATCH" | "DELETE", path: string, body?: object): Promise<void> {
    if (!this.config.publish) throw new GitHubError("Publishing to GitHub is turned off.");
    const response = await this.send(method, this.issuesUrl(path), body);
    // Removing something that is already gone is a success.
    if (response.ok || (method === "DELETE" && response.status === 404)) return;
    throw new GitHubError(this.explain(response, "change"));
  }

  private async send(method: string, url: string, body?: object): Promise<Response> {
    // The token must never be sent anywhere else.
    if (new URL(url).origin !== new URL(this.config.apiUrl).origin) throw unexpectedFormat();
    try {
      return await fetch(url, {
        method,
        headers: {
          accept: "application/vnd.github+json",
          "user-agent": "ticket-triage-mcp",
          "x-github-api-version": "2022-11-28",
          ...(this.config.token && { authorization: `Bearer ${this.config.token}` }),
          ...(body && { "content-type": "application/json" }),
        },
        ...(body && { body: JSON.stringify(body) }),
        // Following a redirection could turn a change into a mere reading.
        redirect: method === "GET" ? "follow" : "manual",
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GitHubError("GitHub could not be reached.");
    }
  }

  private explain({ status, headers }: Response, action: "read" | "change"): string {
    if (
      status === 429 ||
      headers.has("retry-after") ||
      (status === 403 && headers.get("x-ratelimit-remaining") === "0")
    ) {
      return "GitHub's request limit is reached. Try again later, or set TICKET_GITHUB_TOKEN to raise it.";
    }
    if (status === 401) return "GitHub refused the token in TICKET_GITHUB_TOKEN.";
    if (status === 403 || status === 404) {
      return `GitHub gives no access to the issues of ${this.repository}. Check its name, and that the token can ${action} its issues.`;
    }
    if (status === 410)
      return `Issues are turned off in ${this.repository}, or this one was deleted.`;
    if (status >= 300 && status < 400) {
      return `${this.repository} was renamed or moved. Update TICKET_GITHUB_REPO.`;
    }
    return `GitHub answered with error ${status}.`;
  }
}

export function parseAnswer<T extends z.ZodType>(schema: T, answer: unknown): z.output<T> {
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw unexpectedFormat();
  return parsed.data;
}

const unexpectedFormat = () => new GitHubError("GitHub sent an answer in an unexpected format.");
