import * as z from "zod/v4";
import { type SyncedTicket, TicketError, type TicketStore } from "./ticket-store.js";

export interface GitHubConfig {
  /** "owner/name" */
  repository: string;
  token: string | undefined;
  apiUrl: string;
}

const REFRESH_MS = 60_000;
const TIMEOUT_MS = 10_000;
// 1,000 issues per refresh, to stay well within GitHub's limit of 60 requests an hour without a token.
const MAX_PAGES = 10;
// Reads slightly further back each time, in case GitHub lists a change with a delay.
const OVERLAP_MS = 60_000;

const issuesSchema = z.array(
  z.object({
    number: z.int().positive(),
    title: z.string(),
    body: z.string().nullish(),
    user: z.object({ login: z.string() }).nullish(),
    created_at: z.iso.datetime(),
    updated_at: z.iso.datetime(),
    closed_at: z.iso.datetime().nullish(),
    pull_request: z.unknown().optional(),
  }),
);
type Issue = z.infer<typeof issuesSchema>[number];

/** Reads the settings chosen by the user. The assistant cannot change them. */
export function githubConfig(env: NodeJS.ProcessEnv): GitHubConfig | undefined {
  const repository = env.TICKET_GITHUB_REPO;
  if (!repository) return undefined;
  if (!/^[\w-]+\/(?!\.{1,2}$)[\w.-]+$/.test(repository)) {
    throw new Error('TICKET_GITHUB_REPO must look like "owner/name".');
  }
  const apiUrl = (env.TICKET_GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const { protocol, hostname } = new URL(apiUrl);
  if (protocol !== "https:" && hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error("TICKET_GITHUB_API_URL must use https, to protect the token.");
  }
  return { repository, token: env.TICKET_GITHUB_TOKEN || undefined, apiUrl };
}

/** Copies the open issues of one repository into the local database. It never writes to GitHub. */
export class GitHubSource {
  private lastAttempt = Number.NEGATIVE_INFINITY;
  private running: Promise<void> | undefined;
  private failure: string | undefined;

  constructor(
    private readonly config: GitHubConfig,
    private readonly store: TicketStore,
  ) {}

  get repository(): string {
    return this.config.repository;
  }

  /**
   * Brings the local copy up to date, at most once a minute. Returns what the reader should know
   * about its limits, if anything. Without GitHub, the last copy is used.
   */
  async refresh(): Promise<string | undefined> {
    if (Date.now() - this.lastAttempt >= REFRESH_MS) {
      this.running ??= this.pull().finally(() => {
        this.running = undefined;
      });
    }
    await this.running;

    const { syncedAt, partial } = this.store.syncState();
    if (!syncedAt) throw new TicketError(this.failure ?? "The issues are not loaded yet.");
    const notices = [];
    if (this.failure) notices.push(`${this.failure} These tickets date from ${syncedAt}.`);
    if (partial) notices.push("This repository has many issues: only the newest ones are loaded.");
    return notices.join(" ") || undefined;
  }

  private async pull(): Promise<void> {
    const { syncedAt, partial } = this.store.syncState();
    // The first time, every open issue. Then whatever changed since, including closed issues.
    const query: Record<string, string> = syncedAt
      ? { state: "all", sort: "updated", direction: "asc", since: syncedAt }
      : { state: "open", sort: "created", direction: "desc" };

    let result: Awaited<ReturnType<GitHubSource["fetchIssues"]>>;
    try {
      result = await this.fetchIssues(new URLSearchParams({ ...query, per_page: "100" }));
    } catch (error) {
      this.failure = error instanceof GitHubError ? error.message : "GitHub could not be reached.";
      // Without any copy to show, the next request tries again right away.
      if (syncedAt) this.lastAttempt = Date.now();
      return;
    }

    const { issues, startedAt, complete } = result;
    // When there were too many changes for one refresh, the next one continues from the last.
    const reached = syncedAt && !complete ? issues.at(-1)?.updated_at : undefined;
    this.store.sync(
      issues.filter((issue) => !issue.pull_request).map(toTicket),
      reached ?? new Date(startedAt - OVERLAP_MS).toISOString(),
      syncedAt ? partial : !complete,
    );
    this.failure = undefined;
    this.lastAttempt = Date.now();
  }

  private async fetchIssues(query: URLSearchParams) {
    const { apiUrl, repository } = this.config;
    const issues: Issue[] = [];
    let startedAt = Date.now();
    let next: string | undefined = `${apiUrl}/repos/${repository}/issues?${query}`;

    for (let page = 0; next && page < MAX_PAGES; page++) {
      const response = await this.get(next);
      // GitHub's clock rather than this computer's, which may be wrong.
      if (page === 0) startedAt = Date.parse(response.headers.get("date") ?? "") || startedAt;
      const parsed = issuesSchema.safeParse(await response.json());
      if (!parsed.success) throw new GitHubError("GitHub sent an answer in an unexpected format.");
      issues.push(...parsed.data);
      next = nextPage(response.headers.get("link"));
    }
    return { issues, startedAt, complete: next === undefined };
  }

  /** The only place that contacts GitHub, and it can only read. */
  private async get(url: string): Promise<Response> {
    // The token must never be sent anywhere else.
    if (new URL(url).origin !== new URL(this.config.apiUrl).origin) {
      throw new GitHubError("GitHub sent an answer in an unexpected format.");
    }
    const response = await fetch(url, {
      method: "GET",
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "ticket-triage-mcp",
        "x-github-api-version": "2022-11-28",
        ...(this.config.token && { authorization: `Bearer ${this.config.token}` }),
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new GitHubError(this.explain(response));
    return response;
  }

  private explain({ status, headers }: Response): string {
    if (status === 429 || (status === 403 && headers.get("x-ratelimit-remaining") === "0")) {
      return "GitHub's request limit is reached. Try again later, or set TICKET_GITHUB_TOKEN to raise it.";
    }
    if (status === 401) return "GitHub refused the token in TICKET_GITHUB_TOKEN.";
    if (status === 403 || status === 404) {
      return `GitHub gives no access to the issues of ${this.repository}. Check its name, and that the token can read its issues.`;
    }
    if (status === 410) return `Issues are turned off in ${this.repository}.`;
    return `GitHub answered with error ${status}.`;
  }
}

/** A failure explained to the user. */
class GitHubError extends Error {}

function nextPage(link: string | null): string | undefined {
  return link?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}

function toTicket(issue: Issue): SyncedTicket {
  return {
    id: issue.number,
    title: visibleText(issue.title),
    description: visibleText(issue.body ?? ""),
    // GitHub removes the author of an issue when their account is deleted.
    requester: issue.user?.login ?? "ghost",
    createdAt: new Date(issue.created_at).toISOString(),
    closedAt: issue.closed_at ? new Date(issue.closed_at).toISOString() : null,
  };
}

/**
 * Removes what GitHub does not display: HTML comments and invisible "tag" characters. Someone could
 * use them to give the assistant orders that a person reading the issue would never see.
 */
function visibleText(text: string): string {
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/[\u{E0000}-\u{E007F}]/gu, "")
    .trim();
}
