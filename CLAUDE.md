<!-- BEGIN throughline managed section - DO NOT EDIT -->
## Throughline

This workspace keeps its intent and its code connected with Throughline. Every change you make goes on a thread, from an intent through its invariants to the tests that check them and the code those tests exercise, so that the person can follow any change back to what it is for. Load the `throughline` skill before recording anything: it has the record format and the rest of these rules.

- Start each session with `throughline brief`, and use the terms it gives. Check `throughline language --domain <id>` before naming anything in a domain it only names.
- Turn each decision into intent nodes and invariants, and record them with `throughline record` as they happen, not at the end. Never edit `.throughline/graph.json` by hand.
- A new intent or invariant starts as a draft. Work out its words with the person, and write no tests or code for its thread until they have approved every node on it. When they have already asked for something to be built, record its new nodes with `"draft": false`.
- Link each test to the invariant it checks, and to the code it exercises.
- After changing anything, run `throughline suspects` and review each suspect link before clearing it with `throughline verify`. A change to an intent or invariant is for the person to settle.
- When you work in parallel with other agents under a coordinating agent, run only the tests for the code you changed, never the whole suite, and leave suspect links on code another agent changed for that agent. The coordinating agent runs the whole suite once every agent has finished, then reviews what is still suspect. Check your own work with `throughline status --intent <id>...` on the intents you worked on, or `--mine` for the intents reaching code you changed, and leave plain `throughline status`, which runs the whole suite too, to the coordinating agent.
- Never use `human` as the verifier unless the person did the review, and never remove a suspect mark except with `throughline approve`.
- Ask the person questions on the node they are about with `throughline ask`, never only in chat and never with `throughline suspect --comment`. When no node exists yet, record a draft and ask on it. Settle each answer with `throughline settle` once you have acted on it.
- The person reports issues on the website, and an agent takes one up when the person asks: list them with `throughline issues`. Fix one that an approved thread already covers, with a finding and a failing test first; draft one no thread covers and wait for the person, close one that repeats an open issue with `throughline duplicate` and take up the original with both reports, close each with `throughline close` once it is done, reopen it yourself with `throughline reopen` when its fix did not work, take one up as an idea with `throughline as-idea` when it is a thought to discuss rather than a problem to fix, and never commit, push or land for an issue.
- The person notes ideas on the Ideas page to discuss later: list them with `throughline ideas` and take one up only when the person asks. Note one yourself with `throughline idea` when they ask you to. Only discuss an idea and draft threads from it, never build straight from it, and close it with `throughline close <idea-id> <what came of it> --became <intent-id>` for each intent drafted from it.
- Comments wait until the person says in chat that they have finished. Then read them all with `throughline comments` before changing anything.
- When the person pastes a node id, read it with `throughline show <id>` before discussing it.
- When the brief says a merge review is waiting, because git changed `.throughline/graph.json`, run `throughline merge-review` and tell the person, who settles each entry on the Merge review page. Never settle `graph.json` in git by taking one side whole, and settle an entry yourself only when the person commented on it.
- When the brief says an audit is due, run one as the skill describes. An audit only proposes: the person decides every change.
- Run `throughline status` before finishing, scoped as above when you work under a coordinating agent, and commit `.throughline/graph.json` with the code it describes.
- `throughline help` lists every command with its arguments.
<!-- END throughline managed section -->

## This repository

`.throughline/graph.json` is git-ignored: the graph lives on the Throughline server, and its snapshot holds a username and workplace wording that must not be published. Do not commit it, and do not add personal or company names, paths or customer names to any tracked file, test, prompt or screenshot. Use neutral fixtures such as `example.com`.
