const HELPDESK = ["access", "email", "hardware", "network", "software", "other"];
// Labels that GitHub creates in every new repository, plus "other".
const GITHUB = ["bug", "enhancement", "documentation", "question", "other"];

const MAX_CATEGORIES = 50;
// The longest label GitHub accepts.
const MAX_LENGTH = 50;

/** The categories to choose from, set by the user. The assistant cannot change them. */
export function ticketCategories(env: NodeJS.ProcessEnv): string[] {
  const names = (env.TICKET_CATEGORIES ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 0) return env.TICKET_GITHUB_REPO?.trim() ? GITHUB : HELPDESK;

  const invalid = names.find((name) => name.length > MAX_LENGTH || /\p{C}/u.test(name));
  if (invalid) throw new Error(`TICKET_CATEGORIES: "${invalid}" is too long or not plain text.`);
  if (new Set(names.map((name) => name.toLowerCase())).size < names.length) {
    throw new Error("TICKET_CATEGORIES has the same category twice.");
  }
  if (names.length > MAX_CATEGORIES) {
    throw new Error(`TICKET_CATEGORIES accepts at most ${MAX_CATEGORIES} categories.`);
  }
  return names;
}
