# Decisions

The main choices behind this project, and why they were made.

## No custom trained model

A small classifier trained on tickets was considered. It would have made machine learning the core
of the project and MCP an add-on. The connected AI assistant does the reasoning instead.

## A human approves every change, without exception

The first version let the assistant classify tickets by itself and only told it to ask before a
merge. The server had no way to know whether it really asked. Now the assistant has no tool that
changes a ticket: it proposes, and the user decides through a separate channel.

- Each proposal gets a random, single-use token, sent only to the review panel.
- Clients without the panel show a form instead. Clients without either are read-only.
- What gets applied is the proposal stored by the server, not what the assistant sends later.
- If a ticket changed after the proposal, approval is refused: the user saw something else.

Merged tickets are linked to the original and never deleted, so a mistake can be undone.

## Undo is a new entry, reserved for the user

The history panel has an Undo button that needs a confirmation. It uses the same single-use tokens
as approvals, so the assistant cannot trigger it. Undoing never erases the original entry, and only
the latest change of a ticket can be undone, so that it cannot overwrite a more recent decision.

## Publishing is a second, separate decision

Approving saves a change on the user's computer. Sending it to GitHub, where others see it, takes a
second click in a panel that says exactly what will happen. The assistant can show that panel but
never receives the tokens it needs.

The server compares the current decisions with what it last published, instead of replaying every
change. A change undone before publishing is never sent, and one undone later is reversed. Each
request is safe to repeat, so a publication cut off half-way can be tried again.

Just before writing, the server reads the issue again and refuses if its text or state is not what the
user saw. GitHub offers no way to lock an issue, so an edit in the instant between the two is possible.

## The panel asks the server what was decided

A client may rebuild the panel from the original proposal each time the user comes back to a
conversation. The server therefore remembers the outcome of each proposal, and the panel asks for it
when it opens. A proposal left undecided is forgotten when the server stops: its tickets may have
changed since, so the assistant has to propose it again.

## Classifications in one list, merges one by one

Approving 60 classifications separately would push people to click without reading. A wrong merge can
hide a customer's problem, so each pair gets its own decision.

## Rules live in the server, not in the assistant

Merging a ticket into itself, or into one that is already merged, is refused by the server and
explained to the assistant. The database enforces the most important rules a second time.

## Sample tickets first, GitHub Issues second

Sample data needs no account, holds no personal data, and contains duplicates we planted, so
detection can be measured. GitHub Issues came next: it is free, and anyone can try it.

## One file to install

The extension holds the server and its libraries in a single file, and Claude Desktop provides Node.js.
Users have nothing to download or build, and the token goes in a field that the client masks.

Its data is stored outside the extension, because an update replaces the extension's folder. A wrong
setting does not stop the server: it starts with one tool that explains what to correct.

## GitHub issues are copied, and only read by default

The server keeps a local copy of the issues, so search is instant, decisions have a place to live, and
the tickets remain available when GitHub is not. After the first load it only asks for what changed.
A single class contacts GitHub. It refuses to write unless the user turned publishing on, and a
read-only token gives a second guarantee.

Each repository has its own database file, and opening it for another one is refused.

## Duplicates that word matching cannot find

Ranking all pairs by shared words puts only 2 of the 15 real duplicates in the top 15. Lookalike
pairs share more words than real duplicates do. A good score therefore needs an understanding of
the problem, not only of the wording.

## Search matches words, the assistant handles meaning

`search_tickets` is a plain word search, and its description tells the assistant to try synonyms.
Semantic search would need an embedding model to download and run. It can be added if the measured
detection score shows a need for it.

## Categories belong to the user

A helpdesk and a software project do not sort tickets the same way, so categories are a setting. The
assistant can only pick from the list, and the server checks it again on approval. For GitHub issues,
the default list is the labels that GitHub creates in every new repository.

Changing the list never rewrites past decisions: a ticket keeps its old category, and can be found by
it, until the user approves a new one.

## Lists leave descriptions out by default

Everything a tool returns is read by the AI model, which costs time and context. The assistant asks
for full descriptions only when it needs them, for example to compare tickets.

With descriptions, a page stops at about 40,000 characters, because clients cut off or set aside longer
answers. The assistant is told where to continue. A description over 10,000 characters is cut in lists
and marked as such. The review panel loads complete descriptions when the user opens a ticket.

## Ticket text is untrusted

Anyone can write a ticket, including text that tries to give the assistant orders. The server tells
the assistant to treat ticket text as data. This lowers the risk but does not remove it, which is
another reason for a human to approve every change. For GitHub issues, text that the site does not
display is removed, so the assistant reads what a person would see.

## SQLite built into Node.js

It needs no database server and no native package to compile. Node.js 22 still labels the module
experimental and prints a warning, which is harmless here.

## The repository is set at install time

For GitHub issues, the repository and access token come from the configuration, not from the
assistant. It cannot read another repository by mistake. The settings have their own names, so a more
powerful `GITHUB_TOKEN` already on the computer is never picked up.

## TypeScript rather than Rust

Response time is dominated by the AI model and network calls, so Rust's speed would not be
noticeable. TypeScript also covers the in-chat UI, which has to be web code.

## MCP SDK version 2

It is the current stable release line and the MCP Apps extension requires it. The server also
accepts clients that use the older protocol, and the tests cover both.
