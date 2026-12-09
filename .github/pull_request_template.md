## What this changes

<!-- One or two plain sentences: what is different for the user? -->

## Database migration check

Does this PR add or change a file in `db/migrations/`?

- [ ] **No.** This PR has no database change. (Skip the rest of this section.)
- [ ] **Yes.** I have confirmed all of the following:
  - [ ] The migration number is the next free one and does not clash with another open PR.
  - [ ] The migration was run on a copy of the data and worked.
  - [ ] **The migration has been run on the live Neon database (production) BEFORE this PR is merged.** Merging first breaks the live site.
  - [ ] A backup (Neon branch) was made before running it.
  - [ ] Existing settings and limits still behave the same after the migration (nothing silently reset).

## Checks

- [ ] The `check` job on this PR is green (lint, typecheck, tests, browser tests).
- [ ] I added or updated a test for what changed.
