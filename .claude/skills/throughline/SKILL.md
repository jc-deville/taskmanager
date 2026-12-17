---
name: throughline
description: Work through Throughline in this workspace. Use before recording intents, invariants, tests or code with `throughline record`, when reviewing suspect links or comments, when naming anything, and when asking the graph a question. Covers the record format, arcs, tools, review and queries.
---

# Throughline

Throughline keeps a workspace's intent connected to its code. A **thread** is a path through the graph: an intent, the invariants that specify it, the tests that check them, and the code those tests exercise. The person reviews the graph on the website; you keep it current and honest from the command line. `throughline help` lists every command and its arguments.

## Starting a session

1. Run `throughline brief`. It lists what is suspect, which invariants are untested, what is in draft, which comments wait and whether an audit is due, and gives the terms of each domain that work touches. It does not rescan, so run `throughline suspects` first if code has changed since `scannedAt`.
2. Use the terms it gives in code, records and replies. Before naming anything in another domain, run `throughline language --domain <id>`, or `throughline language <keywords>` to search. Add a term to a domain when a new one is needed.

## Nodes and arcs

Node types: `intent`, `invariant`, `test`, `code`, `domain`, `diagram`, `document`, `issue` and `idea`.

- An **intent** is a user story: "As a …, I want …, so that …".
- An **invariant** is one claim that must hold for an intent. Keep its `body` to one sentence, the claim, and put why it holds and what was rejected in `rationale`. A record refuses a body with a second sentence.
- A **domain** defines its terms in its body, one per line, as `- **Term**: definition`. Assign each invariant to a domain yourself.
- A **test** names a test in the workspace's own suite, and a **code** node names the code it exercises.
- A **diagram** is Mermaid source that you and the person edit together.
- A **document** is a Markdown reference page that you and the person edit together, filed in a folder.
- An **issue** is a problem the person reported on the website, with words and photos, for you to fix or draft.
- An **idea** is a thought noted on the website's Ideas page, by the person or by you when they ask, with words and photos, to discuss later.

Arcs, from one node to another:

| Arc | From | To |
|---|---|---|
| `specifies` | invariant | intent |
| `belongs_to` | invariant | domain |
| `tested_by` | invariant | test (its mirror `tests` is added for you) |
| `exercises` | test | code |
| `depicts` | diagram | any node (its mirror `depicted_by` is added for you) |
| `documents` | document | any node it explains (its mirror `documented_by` is added for you) |
| `about` | issue | any node it concerns |
| `duplicates` | issue closed as a duplicate | the issue it repeats, added by `throughline duplicate` |
| `became` | idea, or issue | each intent drafted from the idea, or the idea the issue was taken up as, added by `throughline close --became` and `throughline as-idea` |

Ids are kebab-case with the type first, such as `intent-export-orders`, `invariant-export-totals-match`, `test-<test title in kebab-case>` and `domain-billing`.

### Wording an invariant

Word each invariant's body as one sentence, so that whoever tests it knows what sets it off and what to check. When the claim depends on an event, a state, a failure or an option, open with it, in one of these shapes from EARS (Easy Approach to Requirements Syntax):

| Shape | Example |
|---|---|
| When an event happens | When the person reports an issue, the server starts a run on it. |
| While a state holds | While a run is going, the server holds every other run for that workspace in a queue. |
| If something goes wrong, then | If a photo holds metadata, then the server strips it before storing it. |
| Where an option is on | Where the gate is on, a commit is blocked while a suspect thread reaches a file in it. |

- A claim that holds at all times needs no opening: "A diagram's body is Mermaid source." Write "always" or "never" only when the claim itself says so.
- Open with a trigger only when the claim has one. Rewording an invariant must keep its meaning, so never add a condition it did not have.
- If a body states two results that could each be tested, and fail, on their own, it is two invariants. Keep "and" where the parts only make sense together: two conditions on one result, a sequence, a cause and its effect, or a qualifier that covers both.

## Recording

`throughline record` reads one change as JSON on stdin and applies all of it or none:

```json
{
  "actor": "agent",
  "tools": [],
  "nodes": [{ "id": "invariant-export-totals-match", "typeId": "invariant", "title": "Export totals match", "body": "…", "rationale": "…", "draft": false }],
  "links": [{ "typeId": "specifies", "fromId": "invariant-export-totals-match", "toId": "intent-export-orders" }],
  "removeNodes": [],
  "removeLinks": [],
  "findings": [{ "subject": "invariant-export-totals-match", "note": "It conflicted with …" }]
}
```

- Record as you go, never at the end of a session, and never edit `.throughline/graph.json` by hand.
- Saving a node replaces it, so send its `title` and `body` every time. Leaving `rationale` out keeps the one already there.
- A new intent or invariant starts as a draft. Work out its words with the person, and write no tests or code for its thread until the person has approved every node on it. Approving a draft makes it untested, and only the person can approve one. A draft is not suspect, changing one sets nothing suspect, and a test cannot be linked to an invariant while any node on a thread through it is still a draft. `throughline query drafts` lists them. When the person has already asked for something to be built, record its new nodes with `"draft": false`, which starts them suspect. `throughline draft <intent-id>` puts a thread back into draft, but only when the person asks.
- When reading the graph turns up a problem that leads to a change, such as two invariants that conflict, record it under `findings`, naming the node it concerns. Nothing else records it.

## Tests, code and tools

Throughline reads code and runs tests through tools that the workspace registers in a record's `tools`, as `{ "id": "…", "label": "…", "command": ["…"] }`. A command runs in the workspace root.

- An **extractor** is given a node's `locator` as its last argument and prints that code. Throughline hashes what it prints, so a change to the code is noticed. `throughline init` registers `file`, `{ "id": "file", "label": "File contents", "command": ["throughline", "tool", "print-file"] }`, which records whole files on every system with nothing else to install.
- An extractor registered with `"batch": true` is given `--batch` and then many locators, and prints a JSON object of each one's code under its locator, leaving out any it cannot find. A scan then reads every changed node it holds in one run instead of one run each, which matters when one file holds many nodes. It must print the same code for a node either way.
- A **runner** is given test locators as arguments, or none to run everything, and prints a JUnit XML report. A test's locator is `<file>::<test name>`, matching the `file` and `name` of its `testcase` in that report.
- A **coverage tool** is given one test's locator, or `<file>::` for what loading the file alone runs, runs it with line coverage, and prints `{"passed": <bool>, "lines": {<file>: {<line>: <count>}}}`, files named relative to the workspace root. A runner names its coverage tool when it is registered, with `"coverage": "<tool id>"`, and `throughline check-links` uses it. Throughline's own Bun runner needs none named.
- A link check reads which lines of TypeScript and JavaScript code show that it ran. For code in any other language it asks the node's extractor: given `--lines` and many locators, an extractor that can answer prints a JSON object of `{"file": <file>, "lines": [<line>...]}` by locator, the lines that run only when the code itself runs, such as those in a function's body and never the line that declares it. A node its extractor gives none for is one the check cannot tell about.

A code node has `extractorId`, `locator` and `source`, the file whose change means extracting again. A test node has `locator` and `runnerId`, and an `extractorId` if its own source should be hashed too.

- Link each test to the invariant it checks with `tested_by`, and to the code it exercises with `exercises`. An invariant with no test is untested until one is linked, which no review can settle. Untested is not suspect: `throughline query untested-invariants` lists them.
- Extract the smallest piece of code a test depends on where a tool allows it, so that a change reaches only the tests that depend on it.
- After linking a test to code, run `throughline check-links <test-id>`. It runs the test alone with coverage and reports links to code the test never ran, to drop, and tracked code it ran with no link, to add. It changes nothing: judge each finding, since a test may run helpers it does not stand behind, and fix the links with `throughline record`. With no test named it checks every test, which takes minutes. A test it could not check, such as one whose code runs in a server it started, is reported as unchecked.
- A new or changed test does not need the person. If you have a question about one, ask it on the test, as under Questions. When something must be checked rather than answered, `throughline suspect <node-id> --comment <why>` sets the node suspect, with the comment saying what to check.

## Suspects and review

When a node changes, every link that relies on it becomes suspect, and so does every thread through it.

- After changing anything, run `throughline suspects`. It rescans, reruns the tests for changed code (a pass clears that link, a failure leaves the thread suspect) and lists every suspect link.
- Review each one, then clear it with `throughline verify <link-id> agent <outcome>`: `no-change` when it still holds as it is, `updated` when you changed the other side to match, and `wording-only` only when an edit changed no meaning. Each wording-only edit is shown to the person. Never clear a link without reviewing it.
- A link to a changed intent or invariant stays suspect until the person marks that node All good. A changed intent or invariant that nothing relies on is marked suspect.
- Never use `human` as the verifier unless the person did the review. Never remove a suspect mark by any route other than `throughline approve`, including the website.

## Issues

The person reports issues, problems they found, on the Issues page of the website, with words, the nodes they are about and up to four photos. An issue is never on a thread, so nothing about it is suspect.

- When the person asks you to report an issue, or you find a problem they want filed, report it with `throughline issue <title> [--about <node-id>]...`, with its words on stdin, which records you as the one who reported it. Never post it through the Issues page, which would make the person its author.
- When the person asks you to change an open issue or idea, edit it with `throughline edit-issue <id> [--title <title>] [--about <node-id>]... [--no-about]`, with new words on stdin if they change, which records you as the one who edited it. `--about` replaces the nodes it is about, and its id stays the same. Never edit one on your own, since its words are the person's report, and reopen a closed one before editing it.
- The words of an issue or an idea take `[[id]]` and `![[id]]` as a document's do, so point to a node, or show a diagram or a document in place, where the words are about it.
- `throughline issues` lists the open ones, with their words, the nodes they are about and the path of each photo, and the brief counts them. Take one up when the person asks, and open every photo before saying what it shows. One the person edited has an `editedAt`, so look again at any edited since you took it up.
- Never commit, push or land anything for an issue. The person does that.
- Link an issue to each node it concerns with an `about` arc in a record, when the person did not.
- When an approved thread already defines what should happen, fix the issue without asking: record a finding on the invariant the code breaks and a test that fails before the fix and passes after, then fix the code. If the thread's intent or invariants need a small tweak to fit, make it, and it waits for the person's All good as any change to them does.
- When no approved thread covers it, the issue needs a new decision: record draft intents and invariants for it and ask your questions on them, and write no tests or code until the person has discussed it and approved the drafts.
- Once it is fixed, or the drafts are approved and built, close it with `throughline close <issue-id> <what was done>`. The person can reopen it.
- When you find that a fix you closed an issue with did not work, reopen it yourself with `throughline reopen <issue-id> <why>`, without waiting to be asked, and take it up again.
- When a newly reported issue repeats an open one, close it as a duplicate of that one with `throughline duplicate <issue-id> <original-issue-id> [<note>]`, which links the two, and take up the original with both reports: `throughline issues` lists each duplicate under the issue it repeats, with its words and photos.
- When an issue is really an idea to discuss rather than a problem to fix, take it up as an idea with `throughline as-idea <issue-id> [<note>]`, which closes the issue linked to a new idea with its words and photos.

## Ideas

The person notes ideas, thoughts they want to discuss later, on the Ideas page of the website, with words, the nodes they are about and up to four photos. An idea is never on a thread, so nothing about it is suspect.

- When the person asks you to note something as an idea, note it with `throughline idea <title> [--about <node-id>]...`, with its words on stdin, which records you as the one who noted it. Never post it through the Ideas page, which would make the person its author.
- `throughline ideas` lists the open ones, each edited one with its `editedAt`, and the brief counts them. Take one up only when the person asks, and open every photo before saying what it shows. Edit one when the person asks with `throughline edit-issue`, as for an issue.
- An idea is not yet a decision. Discuss it with the person and draft intents and invariants from it, and never build anything straight from an idea.
- Close it with `throughline close <idea-id> <what came of it> [--became <intent-id>]...`, naming each intent drafted from it, so each one links back to the idea. The person can reopen it.

## Questions

When you need the person to decide something, ask it on the node it is about, not only in chat, and never with `throughline suspect --comment`, which marks the node suspect. When no node exists yet to ask on, record the draft intent or invariant first and ask on it.

- A question, a comment and a proposal are named by the uid of the event that made it, which is also the id of its history row. Commands print the shortest beginning of it that fits one event, and take any beginning that does, refusing one that fits several.
- `throughline ask <node-id> --question <text> --why <text> [--choice <label>=<meaning>]... [--recommend <label>]` asks one. Make the question stand on its own, naming what it is about, and say in `--why` what you will do differently depending on the answer. Offer choices when the answer is one of a few, and recommend one when you have a view. You can ask about any node, draft or approved. Asking marks nothing suspect.
- The person answers on the website, picking a choice or answering in their own words. An answer does not wait for the person to finish, as comments do. The brief lists open questions and answers waiting for you, and `throughline questions` lists them with each answer.
- Act on each answer, then run `throughline settle <question-id> <what changed>`, saying what you changed, or that you changed nothing. The person can change an answer until you settle it, and `changedAt` shows one they changed.
- When the person answers in chat instead, settle the question with `--in-chat <what they said>`.

## Comments

The person comments on nodes on the website, and can set a node suspect when they do.

- Comments wait until the person says in chat that they have finished. Then run `throughline comments`, evaluate them all together, ask any questions on the nodes they concern with `throughline ask`, and only then make changes.
- Answer each with `throughline reply <comment-id> <text>`. A person can edit a comment after you reply, so compare `editedAt` with the replies and look again at any that changed.
- A comment can carry photos, each listed with a `path`. Open every photo before answering, and say in the reply what it showed. A photo marked `missing` has no file here, so say so instead of guessing.
- A node you reworked after a comment that set it suspect can be closed with `throughline approve <node-id>` once every comment on it has an answer. Everything else stays suspect until the person marks it All good.

## Photos and diagrams

- A node can hold the photos it was derived from: `throughline attach <node-id> <file>`, or `throughline attach --off <node-id> <photo-name>`, which sets the node suspect. They are a way back to a node's origin: open one only when that is in question, and never turn one into a node or an arc. Commit `.throughline/photos` with `.throughline/graph.json`.
- Read a diagram with `throughline show <id>`, then save it with `throughline diagram save <id> <currentHash>`, with the Mermaid source on stdin, or start one with `throughline diagram create <title> [folder]`, and file it with `throughline diagram move <id> [folder]`, with folders written as for documents. Give each diagram a sentence or two saying what it shows with `throughline diagram describe <id>`, with the description on stdin: the catalog on the Diagrams page shows it beside a thumbnail, and setting it leaves the source alone. Never save a diagram with `throughline record`, which would skip the check for a newer version. Link it with `depicts`, and keep diagrams off threads. When one changes, check each node its suspect links name against the new design.

## Documents

- Documents are the workspace's reference documentation, on the Documents view. Read one with `throughline show <id>`, save it with `throughline doc save <id> <currentHash>`, with the Markdown on stdin, start one with `throughline doc create <title> [folder]`, and file it with `throughline doc move <id> [folder]`, where a folder is a path such as `Guides/Setup` and none means the top. Moving one changes nothing it says. Never save a document with `throughline record`, which would skip the check for a newer version.
- Point to another document or any node with `[[id]]`, or `[[id|text]]` to show other words, and show another document or a diagram in place with `![[id]]`.
- Link a document with `documents` to each node it explains, such as the intents, invariants and code behind a feature, so that a change to them makes the link suspect. Keep documents off threads.
- When you change anything a document explains, update the document in the same piece of work, and read it against the change before clearing its suspect links.

## Asking the graph

- `throughline query` lists the named queries, and `throughline query <name> [--param value]` asks one, such as `impact --code <id>` for the intent behind some code, or `reach --intent <id>` for the code an intent reaches.
- `throughline query cypher --query "<Cypher>"` asks anything else. Node tables are named after node types, with `id`, `title`, `body`, `rationale`, `suspect`, `draft` and `untested`, and arcs after arc types.
- A query never scans, so run `throughline suspects` first for a fresh answer, and read `scannedAt` to see how old it is.
- `throughline show <id>` prints a node and its links. Read any node id the person pastes before discussing it.

## Auditing

`throughline brief` says under `audit` when one is due: once the graph holds 100 nodes, then each time the nodes added or changed since the last audit reach the workspace's audit interval. That is 100 nodes unless the person asks for another, which you set with `throughline audit interval <nodes>` or `<percent>%`, a share of the graph that is never fewer than 100. An audit is for accuracy, not size: propose a change only where the graph says something wrong or says it twice.

1. Run `throughline suspects`, then `throughline audit`. It prints the loose ends, which are certain, and shortlists of invariants that may make the same claim, invariants that may claim more than one thing, intents that may hold more than one story, invariants alone in their intent's domain, and code that tests call with no `exercises` arc. A shortlist is only words or calls in common, so read every one before proposing anything.
2. Record what you found with `throughline audit record`, with `{"proposals": [...]}` on stdin, even when it is empty, because that marks when the next audit is due from. Each proposal is `{ "kind", "note": "why", "nodes": [ids the person should look at] }` with the change it makes:
   - `merge`, `move`, `link` or `remove`: `"change": { nodes, links, removeNodes, removeLinks }`. A merge also gives `"merge": { "keep": id, "remove": [ids] }`, and accepting it moves the tests and links of the removed invariants onto the kept one, so put only the kept invariant's new wording in `change`.
   - `reword`: `"reword": { "id", "title"?, "body"?, "rationale"? }` for one intent or invariant, giving only what changes. Accepting it is the person's All good.
   - `split`: `"split": { "id", "into": [{ "id", "title", "body", "rationale"?, "tests": [test ids] }] }`. Each part goes on the original's intents and domain, and every test of the original must go to a part.
3. An audit changes nothing. The person settles each proposal on the audit page, and `throughline query proposals` lists those still waiting, each saying if it is out of date because a node it names has changed or gone.
4. The person's comments on proposals come with the rest in `throughline comments`, each with its `proposalId`, and `throughline reply` answers them. Replace a proposal with a revised one, after a comment or once it is out of date, with `throughline audit revise <proposal-id>` and the new proposal on stdin, or take it back with `throughline audit withdraw <proposal-id>`.

## Working in parallel

When several agents work at once under a coordinating agent, each running the whole suite would run it once per agent, slowly and against the others' half-finished work.

- Each agent records its own intents, invariants, tests and code as it goes, because only it knows why it made each change. It runs the tests for the code it changed and `throughline suspects`, which reruns only the tests for changed code, and never the whole suite. It leaves suspect links on code another agent changed for that agent, and never runs plain `throughline status`, which runs the whole suite to say which invariants pass. It checks its own work with `throughline status --intent <id>...`, which runs only the tests of the intents named and reports only them, or `throughline status --mine` when it cannot name them, which takes the intents whose threads reach code changed since the last commit, other agents' changes included.
- Once every agent has finished, the coordinating agent runs the whole suite once, then `throughline suspects`, reviews what is still suspect and finishes as below, running `throughline status` for them all.

## Merging

Git merges the code, and a merge review merges `.throughline/graph.json`. A file git changed waits: the database keeps the graph it held, nothing is written to the file, and the brief says so under `mergeReview`. The database is ours, and the other branch's graph is theirs.

- After a merge, a rebase or a pull, run `throughline merge-review`, even while git still holds the file conflicted: leave its conflict markers for the review, and never settle the file in git by taking one side whole. It reads the ancestor and the other branch from git, during a merge or rebase, from a merge commit, or from a GitButler conflicted commit, and brings in every change only one side made, as that side has it, suspect mark included.
- Each node both sides changed differently is an entry, which holds theirs, marked suspect, until it is settled. The command lists the entries with each side's words and arcs, and what each side alone changed. Where git holds no ancestor, as after a pull that only moved the branch forward, every difference is an entry.
- The person settles each entry on the Merge review page with Keep ours, Keep theirs, or a comment for an agent. Never settle one they have not commented on. Help by running `throughline suspects` and the tests, and by saying what each entry is.
- When the person has commented on an entry, do what the comment asks: keep a side with `throughline merge-settle <node-id> ours` or `theirs`, or record a version combining both with `throughline record` and then run `throughline merge-settle <node-id> combined`. A combined intent or invariant waits for the person's All good like any change to one.
- The review ends once every entry is settled, and the snapshot is then written from the database. Mark the file resolved in git, and commit it with the merge.

### On a shared server

`throughline remote` with no argument says whether this checkout uses a shared server. If it does, there is no database here, and the server keeps a separate record for each git branch instead. Your commands name the branch you have checked out, so the steps above change:

- **A new branch starts its own record.** The first command on a branch the server has no record for copies this checkout's `graph.json` into a new record. Everything you record afterwards stays on that branch's record and nowhere else. A detached HEAD has no branch, so commands refuse it.
- **Git merging `graph.json` does nothing on the server.** The records are merged there: the merged branch's record is compared with the graph it started from, and what it changed comes into the record of the branch merged into, as the same three-way merge review, settled as above.
- **The post-merge hook only catches `git merge`.** After `git merge <branch>` in this checkout, the hook runs `throughline merge-branch --from-git`. Landing a branch any other way, such as with `but merge` or a pull request, runs no hook, so check out the branch you landed on and run `throughline merge-branch <branch>`. Add `--delete` to delete the merged branch's record afterwards, once the person agrees.
- **A branch with no record of its own**, such as one worked on with no shared server, is brought in by running `throughline merge-review` right after the merge commit. It sends the server git's three versions of `graph.json`.
- **The checkout writes `graph.json`.** The pre-commit hook writes it from the branch's record before every commit, so never edit it, and never take a side of it in git.

## Finishing

- `throughline gate on` installs a pre-commit hook that blocks a commit while a suspect thread reaches a staged file, or while the commit leaves out changes to `.throughline/graph.json`, and `off` removes it.
- Run `throughline status` before finishing, or `throughline status --intent` on your own intents when you work under a coordinating agent, which runs it whole for everyone, and commit `.throughline/graph.json` with the code it describes. Git ignores the database.
- `.throughline/graph.json` holds the graph's state and its history of decisions and discussion, and no events: every event stays in this clone's own stream. Whenever git changes the file, by a pull, a checkout, a merge or a rebase, the database keeps the graph it held and the file waits for a merge review, as under Merging. `throughline reseed` replaces the database with the file as it is and empties the clone's history too, so run it only when the person asks. To read the graph as it stood at another commit, ask a named query with `--at <commit>`.
