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

There is no separate "publish" step yet, because the local database is the only destination. It will
come with GitHub Issues: approved changes will wait locally until the user publishes them.

## Classifications in one list, merges one by one

Approving 60 classifications separately would push people to click without reading. A wrong merge can
hide a customer's problem, so each pair gets its own decision.

## Rules live in the server, not in the assistant

Merging a ticket into itself, or into one that is already merged, is refused by the server and
explained to the assistant. The database enforces the most important rules a second time.

## Sample tickets first, GitHub Issues second

Sample data needs no account, holds no personal data, and contains duplicates we planted, so
detection can be measured. The ticket source will be replaceable, to add GitHub Issues later.

## Duplicates that word matching cannot find

Ranking all pairs by shared words puts only 2 of the 15 real duplicates in the top 15. Lookalike
pairs share more words than real duplicates do. A good score therefore needs an understanding of
the problem, not only of the wording.

## Search matches words, the assistant handles meaning

`search_tickets` is a plain word search, and its description tells the assistant to try synonyms.
Semantic search would need an embedding model to download and run. It can be added if the measured
detection score shows a need for it.

## Lists leave descriptions out by default

Everything a tool returns is read by the AI model, which costs time and context. The assistant asks
for full descriptions only when it needs them, for example to compare tickets.

## Ticket text is untrusted

Anyone can write a ticket, including text that tries to give the assistant orders. The server tells
the assistant to treat ticket text as data. This lowers the risk but does not remove it, which is
another reason for a human to approve every change.

## SQLite built into Node.js

It needs no database server and no native package to compile. Node.js 22 still labels the module
experimental and prints a warning, which is harmless here.

## The repository is set at install time

For GitHub Issues, the repository and access token will come from configuration, not from the
assistant. It cannot act on the wrong repository by mistake.

## TypeScript rather than Rust

Response time is dominated by the AI model and network calls, so Rust's speed would not be
noticeable. TypeScript also covers the in-chat UI, which has to be web code.

## MCP SDK version 2

It is the current stable release line and the MCP Apps extension requires it. The server also
accepts clients that use the older protocol, and the tests cover both.
