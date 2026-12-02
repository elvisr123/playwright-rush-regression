import { test } from '@playwright/test';
import { runMultiAccountCreation, scenarioForAccounts } from '../helpers/multiAccountCreation';
import {
  findMultiAccountScenario,
  MultiAccountScenario,
  MultiAccountSide,
  WORKDAY_SCENARIOS,
} from '../config/multiAccountScenarios';

// Creates WORKDAY two-account identities: one RUSH Workday account plus one
// account in another source, each in its own lifecycle — the W1-W162 table
// (WORKDAY_SCENARIOS in tests/config/multiAccountScenarios.ts). Kept separate
// from create-multi-account-identities.spec.ts at the user's request
// (2026-11-27: "for workday multiple account I want separate file").
//
//   npx playwright test tests/sql/create-workday-multi-account-identities.spec.ts
//   (npm run multi:create-workday is the same command)
//
// Same run as the other multi-account spec (tests/helpers/multiAccountCreation.ts):
// shared name/DOB/Correlation_Key, per-source User_ID (Workday 006xxx), live-DB
// collision checks, optional SSMS screenshots + Word report per account, and the
// shared temp/multi_account_manifest.json (Workday entries are W1-W162, so they
// never clash with the 205-row table's numbers). No aggregation — aggregate
// RUSH Workday and the other source manually afterwards.
//
// Known open issue: a Workday PREHIRE identity once showed up in SailPoint as
// Active (see AGENTS.md) — check Workday prehire/futurehire accounts after
// aggregating.

// ---------------------------------------------------------------------------
// EDIT HERE, then run:
//   npx playwright test tests/sql/create-workday-multi-account-identities.spec.ts
//
// One entry = one new identity with a Workday account and one other account.
// List as many as you want created in one run; the same pair listed twice
// creates two separate identities; re-running creates new ones again.
//
// One side must be workday; the other one of:
//   'rush' | 'copley' | 'nerm' | 'echo' | 'ellucian'
// lifecycle: 'processing' | 'futurehire' | 'prehire' | 'active' | 'termed' | 'inactive'
//   termed / inactive are CREATED AS ACTIVE — change them by hand afterwards.
//   processing is created as processing (Primary_Position NO).
//   NERM has no futurehire; Ellucian only processing/active/termed/inactive.
// Every pair is checked before anything is created; an unsupported pair
// fails with the list of valid ones.
const IDENTITIES_TO_CREATE: MultiAccountSide[][] = [
  [{ sourceKey: 'workday', lifecycle: 'active' }, { sourceKey: 'rush', lifecycle: 'active' }],
];

// Bulk mode — ignores IDENTITIES_TO_CREATE. true = all 162 Workday scenarios,
// W1-W162 (resumable: scenarios already in the manifest are skipped).
const CREATE_ALL_WORKDAY_SCENARIOS = false;

// true = INSERT + verification SELECT in the open, connected SSMS window
// (screenshotted) and a Word creation report per account uploaded to
// VDI_Automation_Evidence — Windows/VDI only, close old SSMS tabs first.
// false = fast direct INSERT over the DB connection, no screenshots/report
// (the practical choice for all 162).
// false since 2026-12-02 (user: "dont save to sharepoint and ssms = false") — the
// SharePoint upload only happens on the SSMS path, so this turns both off.
const USE_SSMS = false;
// ---------------------------------------------------------------------------

// Run one scenario by its No. without editing this file (2026-12-02,
// user-requested "command to run each scenario one by one"):
//   PowerShell:  $env:WD_SNO="W5"; npx playwright test tests/sql/create-workday-multi-account-identities.spec.ts
// Accepts W5 or 5, or a comma list (W5,W6). When set, it wins over
// IDENTITIES_TO_CREATE and CREATE_ALL_WORKDAY_SCENARIOS. Each run creates a
// new identity — re-running the same No. creates another one.
function scenariosFromEnv(): MultiAccountScenario[] | undefined {
  const raw = process.env.WD_SNO?.trim();
  if (!raw) return undefined;
  return raw.split(',').map((token) => {
    const digits = token.trim().replace(/^w/i, '');
    if (!/^\d+$/.test(digits)) throw new Error(`WD_SNO: "${token}" is not a scenario No. like W5.`);
    return findMultiAccountScenario(`W${Number(digits)}`);
  });
}

function selectedScenarios(): MultiAccountScenario[] {
  const fromEnv = scenariosFromEnv();
  if (fromEnv) return fromEnv;
  if (CREATE_ALL_WORKDAY_SCENARIOS) return WORKDAY_SCENARIOS;
  if (IDENTITIES_TO_CREATE.length === 0) throw new Error('IDENTITIES_TO_CREATE is empty — list at least one pair.');
  return IDENTITIES_TO_CREATE.map((accounts, i) => scenarioForAccounts(accounts, i, WORKDAY_SCENARIOS));
}

test('Create Workday multi-account identities — INSERT + DB verify', async () => {
  await runMultiAccountCreation({
    scenarios: selectedScenarios(),
    bulkMode: !process.env.WD_SNO?.trim() && CREATE_ALL_WORKDAY_SCENARIOS,
    useSsms: USE_SSMS,
  });
});
