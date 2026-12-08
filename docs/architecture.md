# Architecture

How Saddlio is put together, and the rule for deciding where new work goes. Read this before adding a feature.

## The method

Two axes.

1. **Domain breadth.** The jobs the club needs done, each one an encapsulated component with a clear owner in the code.
2. **Vertical depth.** For each component, which layers it needs: UI, API, async work, storage, and MCP.

For a new component, answer four questions. Does it need to be shown in the UI? Does it need background work? Does it need an API? Does it need MCP tools? The answers decide which layers get built. The tool in each layer is a replaceable choice. The component map is what lasts.

## The stack, and the decision to keep it

| Layer   | Today                                                             |
| ------- | ----------------------------------------------------------------- |
| UI      | React 18, Vite, React Router (`apps/web`)                         |
| API     | NestJS on Node, TypeScript, zod validation (`apps/api`)           |
| Rules   | Pure TypeScript with no framework (`packages/domain`)             |
| Async   | One background job (timer, or Vercel cron) with a Postgres outbox |
| Storage | Postgres. Uploaded files on local disk or S3                      |
| MCP     | None yet                                                          |

**Decision, 8 December 2026: keep this stack.** The client has no stack constraint. A move to .NET, RabbitMQ or Elasticsearch would cost weeks and buy nothing, because Saddlio is mostly booking transactions and not data ingestion or monitoring. Revisit only if a client or team constraint appears, or if the two open additions below become necessary.

## Components

| #   | Component               | Owns                                                               | API code                      | Rules                                  |
| --- | ----------------------- | ------------------------------------------------------------------ | ----------------------------- | -------------------------------------- |
| 1   | Identity and access     | sign-in, two-step login, password reset, roles, branches, staff    | `auth/`, `admin/`             |                                        |
| 2   | Rider and family        | riders, children and guardians, medical form and waiver, approval  | `riders/`                     | `eligibility`                          |
| 3   | Skills and assessment   | levels, assessments, level history                                 | `assessments/`                | `assessment`                           |
| 4   | Horses                  | horse record, care events, level and arena fit, assignment         | `horses/`                     | `horse`                                |
| 5   | Scheduling and capacity | arenas, hours, ride types, slots, classes, weekly series           | `schedule/`, `rides/`         | `scheduling`, `capacity`, `recurrence` |
| 6   | Booking lifecycle       | book, hold, waitlist, reschedule, cancel, attendance, review       | `bookings/`                   | `waitlist`, `cancellation`             |
| 7   | Money                   | packages and ledger, invoices, receipts, installments, adjustments | `payments/`                   | `ledger`                               |
| 8   | Incidents               | incident, actions, evidence files                                  | `incidents/`                  |                                        |
| 9   | Communications          | message outbox, templates, preferences, email provider             | `notifications/`              |                                        |
| 10  | Reporting and audit     | daily and table reports, audit log                                 | `reports/`, `common/audit.ts` |                                        |

Rules live in `packages/domain/src`. The API calls them inside database transactions, so the same rules can serve the mobile apps and any other client later.

## Components by layer

| Component          | UI (`apps/web/src/pages`)                                           | Async                                    | Storage                                          | MCP |
| ------------------ | ------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------------ | --- |
| 1 Identity         | Login, Security, Staff, StaffProfile                                | reset-code email only                    | accounts, MFA, refresh tokens, rate limits       | no  |
| 2 Rider and family | People, NewRider, RiderDialog                                       | document-expiry reminders, welcome email | riders, guardians, documents, files (disk or S3) | no  |
| 3 Skills           | Progress, AssessmentDialog, SkillLevels                             | none                                     | assessments, level history                       | no  |
| 4 Horses           | Horses, HorseRecord, AssignHorse, HorseLevels                       | none                                     | horses, assignments, care events                 | no  |
| 5 Scheduling       | Calendar, ArenaSetup, ArenaSlots, ClassDialog, SlotDialog           | slot top-up                              | occurrences, slots, series                       | no  |
| 6 Booking          | Bookings, BookSlots, Reschedule, RepeatBooking, Attendance, Reviews | hold expiry, waitlist offers, reminders  | bookings, waitlist                               | no  |
| 7 Money            | Money, Invoices, PayPackage, MoneyDue, ReceiptSheet                 | package expiry, installments             | ledger, invoices, receipts                       | no  |
| 8 Incidents        | Incidents                                                           | none                                     | incidents, incident files                        | no  |
| 9 Communications   | Comms, MessageSettings                                              | outbox with retries and de-duplication   | outbox, templates, preferences                   | no  |
| 10 Reporting       | Reports, TableReport                                                | none (on demand)                         | audit log                                        | no  |

Every component has an API. The customer and staff mobile apps are not started. They will use the same API.

## Where the rules are enforced

A feature is not finished until its rules hold in the lowest layer that can enforce them.

- **Database.** Branch isolation uses row-level security. The API connects as the limited `trot_app` role and sets the caller's branches for each transaction (`db.scoped`). A full slot and a horse who is not free are refused by triggers (`TR001`, `TR002`), whichever screen made the booking. Ledger, receipts and the audit log cannot be edited.
- **API.** Every route needs sign-in unless marked public, and lists the roles allowed. Customers reach only their own family's records, and another family's record answers 404, the same as an id that does not exist. All input is validated, unknown fields are dropped, and errors never carry a stack trace.
- **UI.** Presentation only. It hides what a role cannot use, but never decides who is allowed.

See `docs/security.md` for the full list of controls.

## Async work

All background work runs in `apps/api/src/jobs/jobs.service.ts`, started by a timer (`JOBS_INTERVAL_SECONDS`) or by Vercel cron (`/api/internal/jobs`, which needs `CRON_SECRET`). One server runs it at a time (a Postgres advisory lock). Each branch is its own transaction, and a run is safe to repeat. It releases unpaid holds, passes on unanswered waitlist offers, expires packages, queues reminders for classes, packages and documents that are about to expire, tops up slots and sends queued messages.

Messages go through a Postgres outbox with leases, retries and de-duplication keys. A channel is one small provider class (`notifications/providers.ts`), so SMS or push is added without touching callers. The rate limiter also keeps its counters in Postgres, so limits hold across any number of servers.

## Deployment

- **Self-hosted:** Docker images for the API and the web app, with a Postgres database (`docs/deployment.md`).
- **Vercel demo:** the web app as static files and the API as one function that handles every `/api` request (`docs/vercel-demo.md`).

## Open additions

These are not decided. Each would add a layer and replace nothing.

1. **MCP tools.** Read-only tools for managers would be the first: the daily report, horse workload, availability, the reschedule preview and money due.
2. **A workflow engine such as Temporal.** Worth it only if the waitlist offers, installments or two-person assessment approvals grow into long, multi-step flows. They are handled by polling today.
3. **Mobile apps** (`apps/mobile`, not started).

## Adding a component

1. Name the job in one sentence and give it an owner folder in `apps/api/src`.
2. Put its decisions in `packages/domain` as pure functions with tests.
3. Answer the four layer questions and fill in a row in both tables above.
4. Enforce its rules in the database where a rule must hold for every client.
5. Add an access test: another family and another branch both get 404.
