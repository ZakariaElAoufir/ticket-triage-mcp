import * as z from "zod/v4";
import {
  type GitHubClient,
  GitHubError,
  type Issue,
  issueSchema,
  parseAnswer,
} from "./github-client.js";
import { type SyncedTicket, TicketError, type TicketStore } from "./ticket-store.js";

const REFRESH_MS = 60_000;
// 1,000 issues per refresh, to stay well within GitHub's limit of 60 requests an hour without a token.
const MAX_PAGES = 10;
// Reads slightly further back each time, in case GitHub lists a change with a delay.
const OVERLAP_MS = 60_000;

/** Copies the open issues of one repository into the local database. It never writes to GitHub. */
export class GitHubSource {
  private lastAttempt = Number.NEGATIVE_INFINITY;
  private running: Promise<void> | undefined;
  private failure: string | undefined;

  constructor(
    private readonly client: GitHubClient,
    private readonly store: TicketStore,
  ) {}

  get repository(): string {
    return this.client.repository;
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
    const issues: Issue[] = [];
    let startedAt = Date.now();
    let next: string | undefined = this.client.issuesUrl(`?${query}`);

    for (let page = 0; next && page < MAX_PAGES; page++) {
      const response = await this.client.read(next);
      // GitHub's clock rather than this computer's, which may be wrong.
      if (page === 0) startedAt = Date.parse(response.headers.get("date") ?? "") || startedAt;
      issues.push(...parseAnswer(z.array(issueSchema), await response.json()));
      next = nextPage(response.headers.get("link"));
    }
    return { issues, startedAt, complete: next === undefined };
  }
}

function nextPage(link: string | null): string | undefined {
  return link?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
}

export function toTicket(issue: Issue): SyncedTicket {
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
