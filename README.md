# ticket-triage-mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant triage support tickets and
spot duplicates, with a human approving every change.

![The assistant proposes a merge, the user clicks Merge then Publish, and the duplicate is closed on GitHub](docs/demo.gif)

- **The assistant proposes, you decide.** It has no tool that changes a ticket by itself.
- **The review happens in the chat**, in a panel where you can correct or refuse each proposal.
- **Every change is recorded** and can be undone.
- **Duplicates are found by meaning.** In [one measured run](#measure-duplicate-detection), Claude
  Opus 5.6 found all 15 hidden duplicates among 100 sample tickets, with no false alarm.

It works on the open issues of a GitHub repository, or on 100 fictional tickets to try it without an
account.

## Install it in Claude Desktop

1. Download `ticket-triage-mcp.mcpb` from the
   [latest release](https://github.com/ZakariaElAoufir/ticket-triage-mcp/releases/latest).
2. In Claude Desktop, open **Settings → Desktop app → Extensions → Advanced settings**, and choose the
   file to install. Double-clicking it does not work with every version of Claude Desktop.
3. Enter a GitHub repository, or leave it empty to try the sample tickets.

Then ask "show me the newest tickets". Nothing else needs to be installed.

Your decisions are kept in `.ticket-triage-mcp`, in your home folder, so an update does not erase them.

## Run it from the source code

For other MCP clients, or to change the code. Requires Node.js 22.13 or later.

```sh
git clone https://github.com/ZakariaElAoufir/ticket-triage-mcp.git
cd ticket-triage-mcp
npm install
npm run build
```

Then add the server to your MCP client's configuration, using the absolute path to this folder:

```json
{
  "mcpServers": {
    "ticket-triage": {
      "command": "node",
      "args": ["/absolute/path/to/ticket-triage-mcp/dist/index.js"]
    }
  }
}
```

Restart the client, then ask your assistant to "show me the network tickets".

## Use your GitHub issues

Without settings, the server uses the sample tickets. The extension has a form to choose a repository.
When running from the source code, add an `env` block next to `args`:

```json
"env": {
  "TICKET_GITHUB_REPO": "owner/name",
  "TICKET_GITHUB_TOKEN": "only for a private repository"
}
```

For a private repository, create a
[fine-grained token](https://github.com/settings/personal-access-tokens) limited to that repository,
with read-only access to its issues. A public repository needs no token, but GitHub then allows only
60 requests an hour.

- **Nothing is written to GitHub** unless you turn on [publishing](#publish-to-github). Approved
  classifications and merges are saved on your computer.
- **The list stays up to date.** Changes made on GitHub are read at most once a minute.
- **Issues are copied** to a local file named after the repository. The ones the assistant reads are
  also sent to the AI model you use.
- **The first load stops at 1,000 items**, newest first, pull requests included. The assistant is told
  when some are missing.
- **Hidden text is removed**, such as HTML comments, because it could give the assistant orders that
  you would not see on GitHub.

## Publish to GitHub

Publishing is off by default. To turn it on, use a token with **write** access to the issues of that
one repository, and add this to the `env` block:

```json
"TICKET_GITHUB_PUBLISH": "true"
```

Then ask "show me the unpublished changes". A panel lists what is waiting and what each change will do.
Nothing is sent until you click **Publish**, and what you leave out stays waiting.

| Approved here  | Published on GitHub                                                       |
| -------------- | ------------------------------------------------------------------------- |
| Classification | Adds the category and the priority as labels, such as `priority: high`    |
| Merge          | Closes the issue as a duplicate, linked to the original                   |
| Undo           | Removes the labels it added, or reopens the issue, once you publish again |

- **An issue edited or closed in the meantime is not touched.** You are asked to look at it again.
- **Labels that people added are never removed.**
- **GitHub may notify people**, and undoing does not take a notification back.
- Publishing needs a client that supports MCP Apps.

## Choose your categories

| Tickets        | Default categories                                            |
| -------------- | ------------------------------------------------------------- |
| Sample tickets | `access`, `email`, `hardware`, `network`, `software`, `other` |
| GitHub issues  | `bug`, `enhancement`, `documentation`, `question`, `other`    |

To use your own, add them to the same `env` block, separated by commas:

```json
"TICKET_CATEGORIES": "bug, feature, performance, security"
```

Tickets that are already classified keep their category until you approve a new one.

## Nothing changes without your approval

The assistant can read tickets freely, but it can only **propose** changes. You decide:

| Your client supports         | How you approve                                                    |
| ---------------------------- | ------------------------------------------------------------------ |
| MCP Apps                     | In a review panel inside the chat, where you can correct proposals |
| Forms only (MCP elicitation) | In a form shown by the client                                      |
| Neither                      | You cannot: tickets are read-only                                  |

Classifications are approved as one list, merges one pair at a time. Every change is recorded in the
ticket's history, and a merge can be undone. Ask "show me the history" to see
all changes at once. In the panel you can filter them by text,
action or day, and undo any ticket's latest change. An undo is
added to the history: nothing is erased.

| Tool                     | What it does                                                 |
| ------------------------ | ------------------------------------------------------------ |
| `list_tickets`           | List tickets, filtered by status, category, priority or date |
| `get_ticket`             | Read one ticket in full, with its history                    |
| `search_tickets`         | Find tickets containing given words                          |
| `list_history`           | Show all recent changes, in a panel when supported           |
| `propose_classification` | Propose categories and priorities                            |
| `propose_merges`         | Propose merging duplicates into their originals              |
| `propose_unmerge`        | Propose undoing a merge                                      |
| `show_unpublished`       | Show what is waiting to be published, when publishing is on  |

Two more tools are reserved for the review panel. `resolve_proposal` applies your decision, and needs a
single-use token that the assistant never receives. `proposal_status` lets the panel show what you
already decided when you come back to a conversation.

**What this relies on:** the client must keep that token away from the assistant and pass on your real
answers, as the MCP specification requires. An assistant with direct access to your files could also
edit the database without going through this server.

## Sample data

[data/tickets.json](data/tickets.json) holds 100 fictional IT support tickets, written with AI
assistance. They include typos and vague messages, plus:

- **15 duplicate pairs**: the same problem described in different words
- **8 lookalike pairs**: similar wording, but different problems

The expected answers are in [eval/answer-key.json](eval/answer-key.json). The server never reads
that file, so the assistant cannot get the answers through it. An assistant that can also browse
this folder could, so measure in a client without file access.

The sample tickets are stored in a local SQLite file, `tickets.db`, at the root of the project. Set
`TICKET_DB_PATH` to store it elsewhere, and run `npm run db:reset` to discard all changes and
restore the sample tickets.

## Measure duplicate detection

1. Run `npm run db:reset`.
2. In a client without access to this folder, ask: "Read all the tickets with their descriptions, find
   every pair of duplicates, and propose merging them."
3. Approve every proposal without judging it: the goal is to measure the assistant, not you.
4. Run `npm run score`. It compares the merged pairs with the answer key.

Result of one run with Claude Opus 5.6 in Claude Desktop, on 29 December 2026:

| Measure                   | Result   |
| ------------------------- | -------- |
| Duplicates found          | 15 of 15 |
| False alarms              | 0        |
| Lookalikes wrongly merged | 0 of 8   |

The assistant could have opened files in that client, but the session log shows it used only this
server's ticket tools to read the data.

This is a single run on 100 fictional tickets written with AI assistance. Real tickets are messier, so
do not expect a perfect score on them.

## Develop

| Command          | What it does                                |
| ---------------- | ------------------------------------------- |
| `npm run check`  | Lint, type check, build and test            |
| `npm test`       | Build, then test the real server over stdio |
| `npm run format` | Format and fix lint issues                  |

The reasoning behind the main choices is in [DECISIONS.md](DECISIONS.md).

## License

[MIT](LICENSE)
