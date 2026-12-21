# Test plan: Stockroom Inventory (step 21)

Automated checks run in CI and on a laptop: `npm run typecheck`, `check:arch`, `check:env`, `evals` (offline), `npm test` (151 tests). This file is the hand test in the real clients. Run it on staging in claude.ai, Claude Desktop and ChatGPT before a release. Switch on only this connector.

Company A (shared tier) signs in on Claude. Company B (dedicated tier) signs in on ChatGPT. Mark each row P (passed) or F (failed). Do not mark a row you did not run.

| # | What to do | What should happen | claude.ai | Desktop | ChatGPT |
| --- | --- | --- | --- | --- | --- |
| 1 | Connect the server and sign in | Consent screen, then the tools appear | | | |
| 2 | "Show me current stock" | Stock table screen with 10 items | | | |
| 3 | "What is low on stock?" | Table with only low or out items | | | |
| 4 | "Reorder what is low" | Reorder form opens with suggested quantities | | | |
| 5 | Submit the form | Purchase order card, status approved or pending approval | | | |
| 6 | "How is inventory doing?" | KPI dashboard | | | |
| 7 | "Approve PO-..." as a manager | Asks to confirm first, then approves | | | |
| 8 | Ask for a supplier or item that is not yours | "Not found", nothing from another company | | | |
| 9 | "Sell 9999 of the first item" | Refused: not enough stock, nothing changed | | | |
| 10 | "What plan are we on?" | Plan card, no bar for 0 limits | | | |

A client without screens shows the text answer instead; the same rows pass on the text.

The 25 evaluation prompts in `evals/prompts.json` are run by hand in the three clients and the result written in `NOTES.md`.
