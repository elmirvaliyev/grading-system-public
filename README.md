# Grading Management System

Job evaluation, grading, salary structure and budget analysis â€” the methodology of
`Grading Rev1.xlsx` rebuilt as a local web application with a configurable, versioned rule engine.

## Run it

PostgreSQL is the database (16 or 17). Step-by-step in Azerbaijani: `docs/04-postgresql-local-setup.md`.

```
npm install
cp .env.example .env     # DATABASE_URL, DATABASE_ENV, AUTH_SECRET, SETUP_*
npm run db:setup         # migrations + system seed + verification — nothing is created by hand
npm run build
npm start                # http://localhost:3000
```

No PostgreSQL on a development computer? `npm run pg:local` starts a portable PostgreSQL 17 on port
5433 (data outside the repository). For a demo / development database with the 290 positions of
`Grading Rev1.xlsx` and three demo accounts: `npm run db:seed:reference` (refuses production).

| Command | What it does |
|---|---|
| `npm run db:setup` | applies the ordered migrations, runs the idempotent system seed, verifies tables, relations, indexes, constraints, triggers, seed and integrity (`-- --production` on a production database) |
| `npm run db:check` | read-only health check: connection, migrations, tables, foreign keys, indexes, seed values, orphans, duplicate keys, hierarchy |
| `npm run db:reset:dev` | empties and rebuilds a **development** database; refuses `DATABASE_ENV=production` and databases named *prod*/*live* |
| `npm run db:import-sqlite -- file.db` | copies an installation of the former SQLite version into an empty PostgreSQL database (ids kept, verified) |
| `npm run db:test:empty` | acceptance test: blank database → setup → check → start → sign in → imports → grading |
| `npm run db:migrate:new -- --name x` | creates a new migration from a schema change (development) |

Demo accounts of the reference data (development and tests only):

| Role | E-mail | Password |
|---|---|---|
| Company Administrator | admin@grading.local | Admin#2026 |
| HR user | hr@grading.local | HrUser#2026 |
| Viewer | viewer@grading.local | Viewer#2026 |

## Verify it

| Command | What it proves |
|---|---|
| `npm test` | Engine = Excel on every intermediate and final value (13 849 values, bit-identical), grade × category matrix, budget sheet; expression-language safety; versioning, what-if, core HR, import, audit trail and database integrity — each test file on its own throw-away PostgreSQL database (`nexora_test_*`, built from the migrations; needs `TEST_DATABASE_ADMIN_URL`) |
| `npm run parity:db` | The results **stored in the database** equal Excel (13 920 values) |
| `npm run check:pages` | Every page and export answers; viewers and anonymous users are refused |
| `npm run check:forms` | Through the real forms: sign-in; evaluations; add/edit/deactivate/delete for positions, units, users, roles, draft rules; refusals that protect history; role restrictions; Structure Manager scope (direct URLs, filtered exports, replayed forms); branding (colors, logo upload/removal, reset, non-admin refusal); AZ/EN switching |
| `npm run check:platform` | The platform screens end to end: modules, menu, pages, entities, workflows, permissions |
| `npm run check:import` | The Excel import through the real pages: upload, preview, confirm, history, error report, and the refusals for roles without the permission |
| `npm run check:license` | Licensing: no user creation for a Company Administrator (screen and direct post), provisioning by the Platform Owner within the licence, seat release on deactivation, suspension, audit |
| `npm run check:core` | Core HR through the real screens: menu per role, employee create/edit with concurrency check, assignments, Structure Manager scope (list, URL, search API, export), lookups only for the Administrator, data quality, grading unchanged |
| `npm run check:restart` | Branding is still served after the server is restarted |
| `npm run check:all` | All of the checks above in one run |

The `check:*` commands need a build (`npm run build`) but **not** a running server: they create a
throw-away PostgreSQL database (`nexora_test_*`) from the migrations, the seed and the reference data,
and start their own server on it, so the live system and its data are never touched.

**Safety of the checks.** The checks post forms, so they must never reach another program:

- the port is `CHECK_PORT` (environment, else `.env`, else 3210); if it is already in use the run
  stops â€” a check never talks to a server it did not start;
- before anything is sent, every script asks `GET /api/identity` and continues only if the answer
  is this application, in isolated mode, with the one-time token of this run; otherwise it prints
  `ABORT TEST` and sends nothing (`scripts/target.ts`);
- started directly (without `npm run check:*`), the scripts abort.

`npx tsx scripts/state-fingerprint.ts` prints a fingerprint of the methodology and of the stored
grading results; run it before and after a change that must not touch them.

## Platform: modules, menu, pages, entities, permissions

The application is a platform core plus modules; see [docs/03-platform.md](docs/03-platform.md).
Under **Administration**: Module Management, Menu Management, Page Builder, Entities & Forms,
Workflows and Access Management. A sample *Performance Management* module is built only from that
configuration. `npm run platform` adds the platform defaults to an existing database (additive,
safe to re-run). `npm run check:platform` drives the admin screens end to end on a database copy.

## Companies, licences and users

The system is licensed per user. Two levels are kept strictly apart:

| | Platform Owner (Sistem sahibi) | Company Administrator (ÅžirkÉ™t administratoru) |
|---|---|---|
| What it is | an account of the system provider (`User.platformOwner`), not a company role | the highest role inside a company (role `ADMIN`) |
| Area | `/platform`: Companies, Users, License log, My account | Admin Panel â†’ **Users & Access** |
| Creates / provisions users | yes, within the licence | **no** â€” no screen, and the server refuses |
| Licence count, plan, dates, suspend a company | yes | no (read-only indicator "Licensed users: 18 / 20") |
| Roles, structure access, permissions, activate / deactivate | activate / deactivate | yes, for the accounts of its own company |
| Sees company data (positions, results, exports) | no | yes |

- **Seats:** only ACTIVE users count. Provisioning and re-activating need `active < licensed`; deactivating
  frees the seat at once. Checked on the server inside the same transaction (`src/server/licensing.ts`).
- **Plans** (`PLANS`): Starter 10, Business 50, Enterprise agreed individually. No payment processing.
- **Suspended company:** its users are signed out and cannot sign in; nothing is deleted.
- **Audit:** provisioning, activation / deactivation, licence changes and suspension are recorded with
  the Platform Owner, the company and the old / new value (Platform â†’ License log; the company sees
  its own entries in its Audit Log).
- **First Platform Owner:** `npm run platform:owner -- owner@example.com "Name"` (prints a temporary
  password once). There is deliberately no screen for it.
- `npm run check:license` proves over HTTP that a Company Administrator cannot provision a user,
  even by posting the provisioning form directly.

**Multi-tenant readiness and its limit.** There is a `Company` table, users belong to a company, and
the company-owned root tables (`OrgUnit`, `Position`, `ModelVersion`, `Role`, `PermissionGrant`,
`AuditLog`, `ImportRun`, `Module`, `MenuItem`, `Page`, `Entity`, `EntityRecord`, `Workflow`) carry
`companyId` (default 1 = the company of this installation). The business queries are **not yet
filtered by company**, and `Position.pcode` / `User.email` are unique across the installation, so
one installation safely serves one company: further companies can be registered with their licence,
but users can be provisioned only for the installation's company (enforced in `provisionUser`).
Turning on real multi-tenancy means filtering every query by `companyId` and making those unique
keys per company.

## Core HR master data

Employees, employment history (assignments), organisational units, positions and central reference
lists (lookups) are shared by every module. See `docs/07-core-master-data.md`.

- **Core HR → Employees** (`/core/employees`): server-side search and paging, the Employee 360 profile
  (personal data, current position and unit, assignments, grade of the position, login account,
  change history), deactivation instead of deletion, and optimistic concurrency on edit.
- **Core HR → Data quality**: employees without an assignment, positions without a unit, vacancies, …
- **Administration → Lookups** (Company Administrator): lists with AZ/EN labels, ordering,
  activation/deactivation, parent values, and the organisational unit types.
- **Users & Roles → Employee** links a login account to one employee. An employee is not a user.
- Grading inputs (unit type text, position category, job family) are unchanged, so Excel parity holds.

## Excel import

**Data import** (menu, Administrator and HR): positions, organisational units, headcount/budget and
evaluation answers, and (Core HR) employees, assignments and lookup values. Upload â†’ column mapping â†’ validation â†’ preview â†’ confirm â†’ summary, with an
import history, a downloadable error report and templates (`src/server/import/engine.ts`).

- Only cell values are read; formulas are never interpreted. Model versions, factors, weights,
  options, parameters, formulas, grade boundaries and salary ranges cannot be imported.
- Rows with errors are never saved; empty cells never erase a stored value; a scored field of an
  evaluated position changes only when that is allowed explicitly on the preview page.
- Permissions (Access Management â†’ module *Data import* and its import types): View, Create (new
  records), Edit (update existing). HR has them by default; Viewer and Structure Manager do not, and
  their permission level refuses import regardless of grants. Everything is checked on the server.
- Every confirmed import writes one audit entry with the counts (no file content).
- Dependencies are validated, never created on the fly: a position needs an existing unit
  (`UNIT_NOT_FOUND`), an employee needs an existing position (`POSITION_NOT_FOUND`). Import in the
  order units → positions → employees → assignments. Modes: create only, create + skip existing,
  create + update, update only; optional *all or nothing*. Row errors are stored with error codes.

## User guide

```
npm run guide:screenshots   # demo database copy -> docs/user-guide/assets/screenshots/{admin,general}
npm run guide:build         # builds and validates both HTML guides
npm run guide               # both
```

The screenshots are taken from a temporary copy of the database in which everything real is
replaced by fictional demo data (`scripts/user-guide/demo-data.ts`: a demo company, demo users such
as `demo.structure.manager@grading.local`, a random password per run). The live database is never
modified and nothing real appears in the pictures. Two guides are built from
`scripts/user-guide/content/`:

- `docs/user-guide/Grading_HR_System_Admin_Telimati.html` â€” every section;
- `docs/user-guide/Grading_HR_System_Istifadeci_Telimati.html` â€” without the administrator
  sections, and with amounts of money blurred in every screenshot.

Needs Chrome or Edge (`CHROME_PATH` to override) and a build.

## Structure Manager and access scope

A role with the **Structure manager** permission level is view-only and sees only the
organisational unit assigned to the user in Users & Roles (table `UserStructureAccess`; one row per
unit, so several units per user are possible later), with or without its child units. The scope is
resolved on the server from the signed-in user (`src/server/scope.ts`) and is a required argument
of every data function in `src/server/views.ts`, so pages, dashboard figures, reports and exports
cannot skip it. Grade thresholds and salary ranges remain those of the whole organisation.
What-If, Data import, the Admin Panel and the Audit Log are closed to the role, and their menu
items are not shown: the menu and the pages read the same rule (`ROUTE_LEVELS` in
`src/platform/permissions.ts`).

## Branding

Admin Panel â†’ **Branding / Appearance** (administrators only): a main logo plus optional light and
dark variants (PNG, JPG or a plain SVG, up to 512 KB each) and seven colors, with a live preview
(login page, header, expanded and collapsed sidebar), contrast warnings and Reset to default. On
each background the fitting variant is used; a single logo gets a contrasting plate where its own
tone would not be visible, and is never stretched. The values
are stored in the database (`SystemBranding`) and reach the UI as CSS variables
(`--color-primary`, `--color-sidebar`, â€¦ in `src/app/globals.css`), so no rebuild is needed.
Text on the sidebar, header and buttons picks a dark or light color automatically.

## Where things are

```
docs/01-excel-analysis.md     what the workbook does, risks found
docs/02-architecture.md       schema, rule engine, versioning, Excel-to-system mapping
prisma/schema.prisma          database schema
prisma/seed.ts                one-time workbook migration
src/engine/                   calculation engine â€” pure, no database, no constants
src/server/                   database access, evaluation, versioning, audit, Excel import/export
src/app/                      pages and server actions
tests/, scripts/              parity and regression checks
```

## Language (AZ | EN)

The switch is in the page header (and on the login page). The choice is saved to the user's
profile. UI texts live in `src/i18n/az.ts` (key = the English text); `npx tsx scripts/i18n-missing.ts`
lists anything untranslated, and `npm test` fails if a text is missing.

Admin-managed items have separate display names: factors, parameters, formulas and roles
(Name AZ / Name EN), options (Label AZ / Label EN) and grades (Admin â†’ model â†’ Grade configuration).
Display names never enter a calculation, so they can be edited even in the active version; the
canonical name and rules stay frozen. `npm run labels` fills initial EN/AZ labels (only empty fields).

## Managing records

| Record | Where | Delete is refused whenâ€¦ (deactivate instead) |
|---|---|---|
| Positions | Positions | it has evaluations |
| Organisational units | Organisational Structure | positions or sub-units belong to it |
| Users (created only by the Platform Owner) | Users & Access | the user appears in the audit log, or it is you |
| Roles | Users & Access | users still have it; system roles never |
| Factors, indicators, options, parameters, formulas, grade boundaries, salary ranges | Admin â†’ model version | the version is active/archived (read-only); a parameter or formula is still referenced |
| Model versions | Admin Panel | the version is active or archived (only drafts) |

## Changing the methodology

Admin Panel â†’ **Create draft copy** â†’ edit weights, options, parameters, formulas, grade
boundaries or salary ranges â†’ **Simulate in What-If** â†’ **Activate**. Active and archived versions
are read-only; every assessment keeps the version it was calculated with.

## Database (PostgreSQL)

- Structure only from `prisma/schema.prisma` + the ordered migrations in `prisma/migrations` (including
  custom SQL: check constraints, partial unique indexes, hierarchy / company guard triggers, the
  append-only audit trigger). Never change a database by hand in pgAdmin.
- Calculation numbers are stored as exact decimal text (see the note at the top of the schema).
- Every timestamp is `timestamptz` (UTC), shown in the company's time zone.
- Plan, decisions and results: `docs/03-core-platform-migration-plan.md`, `docs/05-customer-deployment.md`,
  `docs/06-core-platform-implementation-report.md`.
