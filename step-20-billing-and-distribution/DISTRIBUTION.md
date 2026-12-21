# Distribution: Stockroom in the Claude and ChatGPT directories

Status: **a draft for a first submission, not submitted.** Nothing here was sent to either directory.
The checklist below is written from the step-20 brief, OpenAI's plugin guideline 5.1 as the brief quotes it, and the review
points the build-mcp-server and build-mcp-app skills list. The two directories' own current pages were **not** re-read for
this draft, so check each line against them before submitting (see "What is still missing").

## 1. Checklist

Done = built and tested in this repo. Open = needs a decision, an account or a document before submitting.

| # | Item | Status | Where |
|---|------|--------|-------|
| 1 | Remote server over HTTPS at a stable URL | Done (workers.dev URL; a custom domain is better for a listing) | `NOTES.md` live URL |
| 2 | OAuth sign-in with a consent screen, client registration (CIMD and dynamic) | Done | `src/auth.ts`, `src/pages.ts` |
| 3 | Every tool has a clear name, description, schema and annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) | Done, checked by a test | `test/sales.test.ts`, `test/evals.test.ts` |
| 4 | No tool takes a company or user ID; the server decides who the caller is | Done, checked by a test and architecture rule 5 | `ARCHITECTURE.md` |
| 5 | Companies are isolated (token, query filter and forced row-level security) | Done | `test/tenancy/`, `test/rls.test.ts` |
| 6 | Destructive actions ask for the user's confirmation | Done (sealed two-call token, not an in-protocol elicitation) | `SECURITY.md` R2 |
| 7 | Errors are readable by the model and leak no secrets | Done | `SECURITY.md` R5 |
| 8 | Rate limits and plan limits, with a recoverable message | Done | `SECURITY.md` R7, R14 |
| 9 | Widgets render text as text, hold no secrets, declare no outside domains | Done | `src/widgets.ts`, `SECURITY.md` R11 |
| 10 | Payment happens on the payment provider's page, outside the chat | Done (Stripe Checkout, link only, test mode) | `SECURITY.md` R15 |
| 11 | Audit log and structured logs with no personal data in them | Done | `OBSERVABILITY.md`, `SECURITY.md` R6 |
| 12 | Privacy policy at a public URL | **Open**: draft in section 2, not published | |
| 13 | Terms of service at a public URL | **Open**: draft in section 2, not published | |
| 14 | A support contact (email) and a name for the company that runs the server | **Open** | |
| 15 | Test account for reviewers with sample data and every plan | **Open**: plan in section 3 | |
| 16 | Screenshots and a short description for each listing | **Open**: list in section 4 | |
| 17 | Stripe in live mode, with a reviewed refund and cancellation process | **Open**: only test mode exists | |
| 18 | A custom domain, so the listing does not depend on `workers.dev` | **Open** | `RELEASE_CHECKLIST.md` "Later" |
| 19 | Elicitation: a URL-mode elicitation for the upgrade and a form-mode one before a costly action | **Open**: not built; the upgrade is a plain link and the year-long report asks through its workflow | `SECURITY.md` known limits |

## 2. Privacy policy and terms (draft, to be reviewed by a lawyer before use)

**These are drafts.** They describe what the code does today. They are not legal advice, have not been reviewed, and need a
named company, a contact address and a governing law before they are published.

### Privacy policy (draft)

*Stockroom is run by [company name, to fill in]. Contact: [email, to fill in].*

- **What we collect.** Your name and email address (to sign you in), your company membership and role, the sales data your
  company puts in Stockroom (customers, products, orders, imports), a log of which tool was called by whom and when, and
  usage counts for your company's plan.
- **What we do not collect.** We never see or store your card number: payment is on Stripe's own page. The audit log holds
  no tool arguments and no order or customer text.
- **How we use it.** To run Stockroom for your company, to enforce plan limits, to keep it secure, and to fix faults.
- **Who sees it.** Only members of your company see its data. Our service providers process it for us: Cloudflare
  (hosting, queues, storage), Neon (database), Stripe (payments) and, for search, Cloudflare Workers AI. We do not sell data.
- **The AI client.** When you use Stockroom through Claude or ChatGPT, that service receives the tool results you ask for
  and handles them under its own policy.
- **Where and how long.** Company data is kept while the company is a customer. Audit and usage records are kept [period,
  to decide]. On request we delete a company's data [process and time, to decide].
- **Your rights.** You can ask to see, correct or delete your personal data at [email, to fill in].
- **Security.** Company data is isolated by row-level security, access is by short-lived OAuth tokens, and secrets are never
  logged. See `SECURITY.md` for the threat list.

### Terms of service (draft)

- **The service.** Stockroom lets a company's members query and change its sales data through AI clients, within a plan.
- **Plans and billing.** Free, Pro (US$29 a month) and Team (US$99 a month) have monthly limits on tool calls and on reports
  and imports. Paid plans renew monthly through Stripe until cancelled. A cancellation returns the company to Free at the
  next webhook from Stripe; work still queued is stopped at its next check. [Refund policy, to decide.]
- **Who may upgrade.** Only a company admin may start an upgrade.
- **Acceptable use.** No attempts to reach another company's data, to bypass limits, or to send harmful content. We may
  suspend a company that does.
- **Your data.** It stays yours. You allow us to process it to run the service.
- **No warranty and limits of liability.** [To be written by a lawyer.]
- **Changes.** We will give notice before changing prices or these terms.
- **Governing law and contact.** [To fill in.]

## 3. Test account plan for reviewers

Reviewers need to try every tool without our help and without real money.

1. Make three demo companies, each seeded with the demo data (`npm run db:seed`): **Reviewer Free**, **Reviewer Pro** and **Reviewer Team**.
2. Make one sign-in per company, with a known email and a password the review form can carry, and make that user an admin. Add a second user to Reviewer Free as a plain member, to show the 403 message for an upgrade.
3. Put Reviewer Pro and Team on their plans with a test-mode purchase made once before submission, or by a documented operator script (not built yet), never by editing the database by hand during review.
4. Keep Stripe in test mode for review. Give the reviewer Stripe's test card `4242 4242 4242 4242`, any future expiry, any CVC.
5. Write a one-page script for them: ask for the plan (`get_my_plan`), list orders, run a report (blocked on Free, allowed on Pro), try an upgrade as the member (refused) and as the admin (Stripe link), then reach the Free limit.
6. Rotate the passwords after review and delete the three companies.

## 4. Screenshots each listing needs

Capture at the sizes each directory asks for (check the current size rules). Crop out emails, keys and personal names.

- [ ] The KPI card answering "how are we doing this quarter?"
- [ ] The sales chart (a breakdown by month)
- [ ] The orders table
- [ ] The order form creating an order
- [ ] The report task with progress and its result
- [ ] The plan card on Free, with usage bars
- [ ] A plan-limit message with the upgrade path (Claude listing only)
- [ ] The Stripe Checkout page in test mode (Claude listing only)
- [ ] The plan card on Pro after the purchase (Claude listing only)
- [ ] A permission or confirmation prompt for a destructive tool

## 5. ChatGPT listing: limits stay, plans and upgrade links go

OpenAI's plugin guideline 5.1, as the step brief states it: a listed ChatGPT plugin may not show plans, promote upgrades or
link to checkout. The server therefore has a setting for a listing build.

- **Setting:** the Worker binding `BILLING_UPGRADE_LINKS` in `cloudflare.config.ts`. `"on"` is the default for the
  Claude build. `"off"` is for a ChatGPT listing. (It is one deployment's setting, so a ChatGPT listing needs its own
  deployment with `"off"`; one deployment cannot tell which client is calling.)
- **With `"off"`:**
  - Limits still apply on every call. The message says the plan limit was reached and that the admin manages the plan on
    Stockroom's website. It never names a price, a plan to buy, or a link.
  - `get_my_plan` still shows usage and the reset date, without a price or an upgrade note, and `canUpgrade` is false.
  - `upgrade_plan` refuses and says plans are managed on the website. No Stripe call is made.
  - The Stripe webhook keeps working, so a company that pays on the website is upgraded.
- **Tested:** the code path exists (`upgradeLinksOn` in `src/billing.ts`). **Not covered by a test yet.** That is a gap to close before submitting.

## 6. What is still missing before this could be submitted

1. The current Claude and ChatGPT directory pages have to be read again and each line of section 1 checked against them.
2. The privacy policy and terms need a named company, contact, retention periods, refund terms and a lawyer's review, then public URLs.
3. A test account for reviewers (section 3), including a way to put a company on a paid plan without touching the database.
4. Screenshots at the right sizes (section 4).
5. A custom domain and a live-mode Stripe account with real products, plus a cancellation and refund process.
6. URL-mode and form-mode elicitation for the upgrade and for the costly report. Today these are a plain link and the existing report confirmation.
7. A test for the `"off"` listing mode, and a decision on how to deploy a second Worker for ChatGPT.
8. A live check, in both clients, of how each one shows the plan card's "open Stripe" button.
