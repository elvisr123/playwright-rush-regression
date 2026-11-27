import { test } from '@playwright/test';
import { runMultiAccountCreation, scenarioForAccounts } from '../helpers/multiAccountCreation';
import {
  MULTI_ACCOUNT_SCENARIOS,
  MultiAccountScenario,
  MultiAccountSide,
  TERMED_INACTIVE_SCENARIOS,
} from '../config/multiAccountScenarios';

// Creates the two-account identities in tests/config/multiAccountScenarios.ts
// (the user's full 205-row Source1×Lifecycle1 / Source2×Lifecycle2 table).
// Each scenario = ONE identity with TWO My_Rush_Jobs rows, one per source,
// each in its own lifecycle. A termed or inactive account is created as
// ACTIVE and its lifecycle is changed by hand afterwards (user's choice,
// 2026-11-16) — the run ends with the list of Stage_Keys to change.
//
//   npx playwright test tests/sql/create-multi-account-identities.spec.ts
//   (list the pairs in IDENTITIES_TO_CREATE below; npm run multi:create is the same command)
//
// WORKDAY pairs have their own spec (user, 2026-11-27: "for workday multiple
// account I want separate file"):
//   tests/sql/create-workday-multi-account-identities.spec.ts
//
// The run itself (multi-account rules, collision checks, SSMS, reports,
// manifest) lives in tests/helpers/multiAccountCreation.ts, shared with the
// Workday spec.

// ---------------------------------------------------------------------------
// EDIT HERE, then run:
//   npx playwright test tests/sql/create-multi-account-identities.spec.ts
//
// One entry = one new identity with those two accounts. List as many as you
// want created in one run (1 for a single identity, 10 for a bulk run, ...).
// The same pair listed twice creates two separate identities; running the
// spec again creates new ones again (no skipping in this mode).
//
// sourceKey: 'rush' | 'copley' | 'nerm' | 'echo' | 'ellucian'
//   (Workday: use create-workday-multi-account-identities.spec.ts)
// lifecycle: 'active' | 'prehire' | 'futurehire' | 'termed' | 'inactive'
//   termed / inactive are CREATED AS ACTIVE — change them by hand afterwards.
// (Ellucian is active/termed/inactive only, and Copley + NERM has no NERM
// futurehire, as in the scenario table — an unsupported pair fails with the
// list of valid ones, and every pair is checked before anything is created.)
const IDENTITIES_TO_CREATE: MultiAccountSide[][] = [
  // Requested 2026-11-19: rows 143 / 144 / 198 / 199, Ellucian active on all
  // four. Each Ellucian lifecycle is listed as the table has it so the
  // manifest records the right row number; createAs() writes termed and
  // inactive as ACTIVE, so every Ellucian account is created active as asked.
  // Re-running this list makes four more new identities — this mode never
  // skips or reuses.
  [{ sourceKey: 'copley', lifecycle: 'futurehire' }, { sourceKey: 'ellucian', lifecycle: 'termed' }], // sNo 143
  [{ sourceKey: 'copley', lifecycle: 'futurehire' }, { sourceKey: 'ellucian', lifecycle: 'inactive' }], // sNo 144
  [{ sourceKey: 'echo', lifecycle: 'futurehire' }, { sourceKey: 'ellucian', lifecycle: 'termed' }], // sNo 198
  [{ sourceKey: 'echo', lifecycle: 'futurehire' }, { sourceKey: 'ellucian', lifecycle: 'inactive' }], // sNo 199
];

// Bulk modes — each ignores IDENTITIES_TO_CREATE. Resumable: scenarios
// already in temp/multi_account_manifest.json are skipped, so an interrupted
// run picks up where it stopped. If both are true, CREATE_ALL_SCENARIOS wins.
//
// true = the 142 scenarios with a termed or inactive account (every
// termed/inactive account created as active, for you to update by hand).
const CREATE_ALL_TERMED_INACTIVE = false;
// true = all 205 scenarios.
const CREATE_ALL_SCENARIOS = false;

// true = do it like create-and-insert-identity.spec.ts: run each account's
// INSERT and verification SELECT in the open, signed-in SSMS window
// (screenshotted), build a Word creation report per account (both
// screenshots + the field-by-field table) and upload it to the
// VDI_Automation_Evidence SharePoint folder. Windows/VDI only, and SSMS must
// already be open and connected. Takes a few minutes per account (2 per
// identity) and opens 2 query tabs per account — close old tabs first.
// false = fast: INSERT straight over the DB connection, no screenshots/report.
// For a big bulk run (142 identities = 284 accounts) SSMS means many hours
// and hundreds of query tabs — false is the practical choice there.
const USE_SSMS = false;
// ---------------------------------------------------------------------------

function selectedScenarios(): MultiAccountScenario[] {
  if (CREATE_ALL_SCENARIOS) return MULTI_ACCOUNT_SCENARIOS;
  if (CREATE_ALL_TERMED_INACTIVE) return TERMED_INACTIVE_SCENARIOS;
  if (IDENTITIES_TO_CREATE.length === 0) throw new Error('IDENTITIES_TO_CREATE is empty — list at least one pair.');
  return IDENTITIES_TO_CREATE.map((accounts, i) => scenarioForAccounts(accounts, i, MULTI_ACCOUNT_SCENARIOS));
}

test('Create multi-account identities — INSERT + DB verify', async () => {
  await runMultiAccountCreation({
    scenarios: selectedScenarios(),
    bulkMode: CREATE_ALL_SCENARIOS || CREATE_ALL_TERMED_INACTIVE,
    useSsms: USE_SSMS,
  });
});
