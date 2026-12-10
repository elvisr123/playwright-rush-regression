import { test, Page } from '@playwright/test';
import * as fs from 'fs';
import { Document, ImageRun, Packer, Paragraph, TextRun } from 'docx';
import sizeOf from 'image-size';
import {
  highlightFields,
  highlightExactTexts,
  highlightMultipleAccountRows,
  highlightTabCount,
  getIdentityNameFromSearchResult,
  markAccountRowLink,
  getAllAccountSourceNames,
} from '../../helpers/screenshotEvidence';
import {
  captureSection,
  capturePaginatedSection,
  expandAllScrollAreas,
  screenshotContent,
  waitForLoadingToFinish,
  waitForStableSearchResults,
} from '../../helpers/pageActions';
import {
  localReportPath,
  uploadFileToSharePointFolder,
  removeLocalReportCopy,
} from '../../helpers/sharepointUpload';
import { SOURCES, SourceKey } from '../../config/sources';
import {
  findMultiAccountScenario,
  formatScenarioNo,
  MULTI_ACCOUNT_MANIFEST_PATH,
  readMultiAccountManifest,
  ScenarioNo,
} from '../../config/multiAccountScenarios';
import { WORKDAY_CREATED_STAGE_KEYS } from '../../config/workdayCreatedStageKeys';

// Multi-account scenario — sandbox screenshot evidence.
//   npx playwright test tests/sources/multi-account/document.spec.ts --headed

// EDIT HERE: one entry per scenario, documented in order (report is saved as Lifecycle_State_<No.>).
//   sNo       — the scenario's No.: 1-205, or 'W1'-'W162' for a Workday scenario (report: Lifecycle_State_W001)
//   stageKeys — its two Stage_Keys
//   accounts  — only for a No. outside the 205-row table (206+): each source's lifecycle
//   hold      — optional 'Legal Hold' / 'Manager Hold': added to the use case, its field highlighted
//   useCase   — optional text after "Use Case:" (default: sources + lifecycles [+ hold])
type Hold = 'Legal Hold' | 'Manager Hold';
interface ScenarioToDocument {
  sNo: ScenarioNo;
  stageKeys: string[];
  accounts?: { sourceKey: SourceKey; lifecycle: string }[];
  hold?: Hold;
  useCase?: string;
}
const SCENARIOS: ScenarioToDocument[] = [
  { sNo: 10, stageKeys: ['RL-9001179511199005ER', 'CL-9001179511199005ER'] },
];
const HOLD_FIELD: Record<Hold, string> = { 'Legal Hold': 'Legal_Hold', 'Manager Hold': 'Manager_Hold' };

// Workday batch mode (user, 2026-12-07: "start taking screenshots from 1 to 100 avoiding the scenarios
// with termed and inactive since they are not updated from active to termed/inactive yet"):
//   PowerShell:  $env:WD_DOC="W1-W100"; npx playwright test tests/sources/multi-account/document.spec.ts --headed --workers=1
// Accepts Nos. and ranges, comma-separated (W1-W10,W37). When set, it replaces SCENARIOS above:
// Stage_Keys come from tests/config/workdayCreatedStageKeys.ts (the user's list of created
// identities), else from temp/multi_account_manifest.json (the NEWEST entry per No., so re-created
// identities win over older ones); any scenario with a termed/inactive account is skipped, and
// reports go to WORKDAY_UPLOAD_FOLDER_URL below (which wins over SHAREPOINT_FOLDER_URL in .env).
const WORKDAY_UPLOAD_FOLDER_URL =
  'https://netorgft1314491.sharepoint.com/sites/AsbRushISC/Shared%20Documents/Forms/AllItems.aspx?id=%2Fsites%2FAsbRushISC%2FShared%20Documents%2FASB%2FRush%5FTestCases%2FWorkDay%5FDec%5F2026%2FEvidence%5FWorkday%5FDec%5F2026%2FRushWorkday%5Fmultipleaccount';
// WD_DOC_INCLUDE_TERMED=true documents termed/inactive scenarios too — use it once
// those accounts have actually been changed from active in the sandbox.
const NOT_YET_UPDATED_LIFECYCLES = /^true$/i.test(process.env.WD_DOC_INCLUDE_TERMED?.trim() ?? '')
  ? []
  : ['termed', 'inactive'];

function workdayNosFromEnv(): ScenarioNo[] | undefined {
  const raw = process.env.WD_DOC?.trim();
  if (!raw) return undefined;
  const nos: ScenarioNo[] = [];
  for (const token of raw.split(',').map((t) => t.trim()).filter(Boolean)) {
    const m = /^w?(\d+)(?:\s*-\s*w?(\d+))?$/i.exec(token);
    if (!m) throw new Error(`WD_DOC: "${token}" is not a No. or range like W5 or W1-W100.`);
    const from = Number(m[1]);
    const to = m[2] ? Number(m[2]) : from;
    if (to < from) throw new Error(`WD_DOC: range "${token}" runs backwards.`);
    for (let n = from; n <= to; n++) nos.push(`W${n}`);
  }
  return nos;
}

/** WD_DOC's scenarios with their Stage_Keys (saved list, else newest manifest entry); logs every No. it leaves out and why. */
function workdayScenariosFromManifest(nos: ScenarioNo[]): ScenarioToDocument[] {
  const entries = readMultiAccountManifest()?.entries ?? [];
  const picked: ScenarioToDocument[] = [];
  const skipped: string[] = [];
  for (const sNo of nos) {
    const scenario = findMultiAccountScenario(sNo);
    const notUpdated = scenario.accounts.filter((a) => NOT_YET_UPDATED_LIFECYCLES.includes(a.lifecycle));
    if (notUpdated.length) {
      skipped.push(`${sNo}: ${notUpdated.map((a) => a.lifecycle).join('/')} (not updated yet)`);
      continue;
    }
    const saved = WORKDAY_CREATED_STAGE_KEYS[sNo];
    if (saved) {
      picked.push({ sNo, stageKeys: [...saved] });
      continue;
    }
    const entry = [...entries].reverse().find((e) => e.sNo === sNo);
    if (!entry) {
      skipped.push(`${sNo}: not in ${MULTI_ACCOUNT_MANIFEST_PATH} or workdayCreatedStageKeys.ts (not created yet?)`);
      continue;
    }
    if (entry.accounts.length !== scenario.accounts.length) {
      skipped.push(`${sNo}: newest manifest entry has only ${entry.accounts.length} account(s) (partial INSERT)`);
      continue;
    }
    if (!entry.dbVerified) console.log(`WARNING: ${sNo}'s newest manifest entry is NOT DB-VERIFIED — documenting it anyway.`);
    picked.push({ sNo, stageKeys: entry.accounts.map((a) => a.stageKey) });
  }
  console.log(`WD_DOC: documenting ${picked.length} scenario(s): ${picked.map((s) => s.sNo).join(', ') || '(none)'}`);
  if (skipped.length) console.log(`WD_DOC: skipped ${skipped.length}:\n  ${skipped.join('\n  ')}`);
  return picked;
}

const WD_DOC_NOS = workdayNosFromEnv();
const SCENARIOS_TO_RUN: ScenarioToDocument[] = WD_DOC_NOS ? workdayScenariosFromManifest(WD_DOC_NOS) : SCENARIOS;

// SHAREPOINT_FOLDER_URL in .env wins; the path below is the fallback. WD_DOC runs use the Workday folder.
const UPLOAD_FOLDER_URL = WD_DOC_NOS
  ? WORKDAY_UPLOAD_FOLDER_URL
  : process.env.SHAREPOINT_FOLDER_URL?.trim() ||
    'https://netorgft1314491.sharepoint.com/sites/AsbRushISC/Shared%20Documents/Forms/AllItems.aspx?id=%2Fsites%2FAsbRushISC%2FShared%20Documents%2FASB%2FRush%5FTestCases%2FEnhancement%5FNov%5F18%5F2026%2FEvidence%5FNov%5F18%2FLifecycle%5FState';

const PREFIX_TO_SOURCE: Record<string, SourceKey> = {
  RL: 'rush',
  CL: 'copley',
  NE: 'nerm',
  EC: 'echo',
  ES: 'ellucian',
  WD: 'workday',
};

const HEADING: Record<SourceKey, string> = {
  rush: 'Rush Lawson',
  copley: 'Copley Lawson',
  nerm: 'Non-Employee',
  echo: 'Echo',
  ellucian: 'Ellucian',
  workday: 'Workday',
};

const ACTIVE_FLAG: Record<SourceKey, string> = {
  rush: 'Active Rush Infor',
  copley: 'Active Copley Infor',
  nerm: 'Active NonEmployee',
  echo: 'Active Provider',
  ellucian: 'Active Student',
  workday: 'Active Workday',
};

const DETAIL_FIELDS = [
  'Lifecycle State',
  'Identity State',
  'Identity Profile',
  'Manager',
  'Start Date',
  'End Date',
  'Auth Source',
  'authsource',
  'Distinguished Name',
];
const HR_ACCOUNT_FIELDS = ['Start_Date', 'End_Date', 'IIQDisabled'];
const AD_ACCOUNT_FIELDS = ['distinguishedName', 'Distinguished Name'];
// Termed/inactive accounts: Relationship_Status is checked (console warning on mismatch) but NOT
// highlighted in the screenshot (user, 2026-11-23: "dont highlight relationship status attribute"). Expected values:
const RELATIONSHIP_STATUS: Partial<Record<string, string>> = {
  termed: 'Terminate',
  inactive: 'Term Final',
};

const EXTRA_ACCOUNTS: { source: string; heading: string; fields: string[] }[] = [
  { source: 'IdentityNow', heading: 'IdentityNow', fields: [] },
  { source: 'ServiceNow SaaS', heading: 'ServiceNow Saas', fields: [] },
  { source: 'TEST RUSH AD', heading: 'TEST RUSH AD', fields: AD_ACCOUNT_FIELDS },
];

function sourceKeyFor(stageKey: string): SourceKey {
  const key = PREFIX_TO_SOURCE[stageKey.split('-')[0]];
  if (!key) throw new Error(`Unknown Stage_Key prefix in "${stageKey}" (expected RL/CL/NE/EC/ES/WD).`);
  return key;
}

/** The scenario's accounts: its own list for a No. beyond the table, else the table row. */
function scenarioAccounts(s: ScenarioToDocument): { sourceKey: SourceKey; lifecycle: string }[] {
  return s.accounts ?? findMultiAccountScenario(s.sNo).accounts;
}

function useCaseText(s: ScenarioToDocument): string {
  if (s.useCase?.trim()) return s.useCase.trim();
  const words = (v: string) => v.replace(/futurehire/, 'Future Hire').replace(/^./, (c) => c.toUpperCase());
  const base = scenarioAccounts(s)
    .map((a) => `${HEADING[a.sourceKey]} ${words(a.lifecycle)}`)
    .join(' / ');
  return s.hold ? `${base} — ${s.hold}` : base;
}

/** Stops a run whose Stage_Keys don't belong to the No.'s two sources (wrong No. = wrong file name). */
function checkScenarioMatchesStageKeys(s: ScenarioToDocument, sourceKeys: SourceKey[]): void {
  const expected = scenarioAccounts(s).map((a) => a.sourceKey).sort().join(' + ');
  const actual = [...sourceKeys].sort().join(' + ');
  if (expected !== actual) {
    throw new Error(`No. ${s.sNo} is ${expected}, but its stageKeys are ${actual} — check SCENARIOS.`);
  }
}

/** Back on the identity's Accounts list with its rows rendered (goBack can land early or elsewhere). */
async function openAccountsList(page: Page): Promise<void> {
  const header = page.getByText('Source Name', { exact: true }).first();
  if (!(await header.isVisible().catch(() => false))) {
    await page.getByText('Accounts', { exact: true }).first().click().catch(() => {});
  }
  await header.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  await waitForLoadingToFinish(page);
}

/** The value next to an exact-match label, read without touching the page's styling. */
async function readFieldValue(page: Page, label: string): Promise<string | undefined> {
  return page.evaluate((label) => {
    const wanted = label.toLowerCase();
    const el = Array.from(document.querySelectorAll('*')).find(
      (e) => e.children.length === 0 && e.textContent?.trim().toLowerCase() === wanted
    );
    return el?.nextElementSibling?.textContent?.trim();
  }, label);
}

async function captureAccount(
  page: Page,
  sourceName: string,
  fields: string[],
  path: string,
  expectedRelationship?: string
): Promise<boolean> {
  await openAccountsList(page);
  let listed: string[] = [];
  for (let attempt = 0; attempt < 10 && listed.length === 0; attempt++) {
    listed = await getAllAccountSourceNames(page);
    if (listed.length === 0) await page.waitForTimeout(1000);
  }
  // The list can show a source in different case from config ('Rush Workday' vs 'RUSH Workday',
  // 2026-12-07) — match case-insensitively, then use the name exactly as listed.
  // getAllAccountSourceNames can miss rows (seen on W2, 2026-12-07), so fall back to the page's own
  // text, still case-insensitively.
  sourceName =
    listed.find((n) => n.toLowerCase() === sourceName.toLowerCase()) ??
    (await page.evaluate((wanted) => {
      const el = Array.from(document.querySelectorAll('*')).find(
        (e) => e.children.length === 0 && e.textContent?.trim().toLowerCase() === wanted.toLowerCase()
      );
      return el?.textContent?.trim();
    }, sourceName)) ??
    sourceName;
  // getAllAccountSourceNames only sees linked source names, and IdentityNow's is plain text — so also
  // accept an exact text match in the list.
  const present =
    listed.includes(sourceName) ||
    (await page.getByText(sourceName, { exact: true }).first().isVisible().catch(() => false));
  const marked = present && (await markAccountRowLink(page, sourceName, 'target-account-link'));
  if (!marked) {
    console.log(`No ${sourceName} account on this identity — skipped.`);
    return false;
  }
  await page.locator('[data-marker="target-account-link"]').click();
  await waitForLoadingToFinish(page);
  await expandAllScrollAreas(page);
  if (fields.length) await highlightFields(page, fields);
  if (expectedRelationship) {
    const actual = (await readFieldValue(page, 'Relationship_Status')) ?? '(not found)';
    if (actual.trim().toLowerCase() !== expectedRelationship.toLowerCase()) {
      console.log(`WARNING: ${sourceName} Relationship_Status is "${actual}", expected "${expectedRelationship}".`);
    }
  }
  await screenshotContent(page, path);
  await page.goBack();
  await waitForLoadingToFinish(page);
  return true;
}

/**
 * The shared SharePoint Chrome profile intermittently closes mid-upload ("Target page, context or
 * browser has been closed") and the next attempt usually succeeds — so retry with a settle in between.
 * The report stays in temp/ until an upload lands.
 */
// The whole upload step (all retries) is cut off after this — user, 2026-11-16: "if it doesnt upload
// within 3 minutes. end the session and let me know the issue" — cut to 1 minute the same day ("wait for 1 min and then end the run").
const UPLOAD_LIMIT_MS = 60_000;

async function uploadReport(reportPath: string, reportFileName: string): Promise<void> {
  const deadline = Date.now() + UPLOAD_LIMIT_MS;
  let lastError = '';
  for (let attempt = 1; attempt <= 3 && Date.now() < deadline; attempt++) {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('upload did not finish within the 1-minute limit')), deadline - Date.now());
    });
    try {
      const published = await Promise.race([
        uploadFileToSharePointFolder(reportPath, reportFileName, UPLOAD_FOLDER_URL),
        timedOut,
      ]);
      if (published) removeLocalReportCopy(reportPath);
      else console.log(`SharePoint publish skipped — report kept at ${reportPath}`);
      return;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      console.log(`Upload attempt ${attempt} failed: ${lastError}`);
      if (Date.now() + 8000 < deadline) await new Promise((r) => setTimeout(r, 8000));
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(
    `UPLOAD NOT DONE within 1 minute — ${reportFileName} is kept at ${reportPath}. Last error: ${lastError}`
  );
}

function text(value: string): Paragraph {
  return new Paragraph({ children: [new TextRun(value)], spacing: { after: 120 } });
}

function image(path: string): Paragraph {
  const buffer = fs.readFileSync(path);
  const { width = 1, height = 1 } = sizeOf(buffer);
  const w = 620;
  return new Paragraph({
    children: [new ImageRun({ type: 'png', data: buffer, transformation: { width: w, height: Math.round((height / width) * w) } })],
    spacing: { after: 200 },
  });
}

/** Admin -> Sources -> <source>. The Sources click can land before the nav is ready, leaving the
 *  list unrendered, so confirm the source link appeared and re-click Sources if it didn't. */
async function openSource(page: Page, sourceName: string): Promise<void> {
  const sourceLink = page.getByRole('link', { name: sourceName });
  for (let attempt = 1; attempt <= 3; attempt++) {
    const sources = page.getByRole('link', { name: 'Sources', exact: true });
    await sources.waitFor({ state: 'visible', timeout: 30000 });
    await sources.click();
    await waitForLoadingToFinish(page);
    const appeared = await sourceLink
      .waitFor({ state: 'visible', timeout: 20000 })
      .then(() => true)
      .catch(() => false);
    if (appeared) {
      await sourceLink.click();
      return;
    }
    console.log(`Sources list didn't render "${sourceName}" — retrying (${attempt}/3).`);
  }
  throw new Error(`Sources list never showed "${sourceName}" after 3 attempts.`);
}

// One test per scenario, in order, in one worker — SharePoint uploads share one Chrome profile and
// must never run in parallel (see AGENTS.md).
test.describe.configure({ mode: 'default' });

if (SCENARIOS_TO_RUN.length === 0) {
  test('Multi-account — sandbox evidence — nothing to document', () => {
    throw new Error('No scenarios to document — see the WD_DOC log above for what was skipped and why.');
  });
}

for (const scenario of SCENARIOS_TO_RUN) {
  test(`Multi-account — sandbox evidence — Lifecycle_State_${scenario.sNo}`, async ({ page }) => {
    await documentScenario(page, scenario);
  });
}

async function documentScenario(page: Page, scenario: ScenarioToDocument): Promise<void> {
  test.setTimeout(600_000);
  const STAGE_KEYS = scenario.stageKeys;
  const sourceKeys = STAGE_KEYS.map(sourceKeyFor);
  checkScenarioMatchesStageKeys(scenario, sourceKeys);
  const sourceNames = sourceKeys.map((k) => SOURCES[k]);
  const label = STAGE_KEYS.join('_');
  await page.setViewportSize({ width: 1600, height: 2000 });

  await page.goto('https://rush-sb.identitynow.com/ui/d/mysailpoint');
  const adminLink = page.getByRole('link', { name: 'Admin' });
  await adminLink.waitFor({ state: 'visible', timeout: 30000 });
  await adminLink.click();
  await openSource(page, sourceNames[0]);
  await page.getByRole('link', { name: 'Accounts', exact: true }).click();
  await page.waitForSelector('[data-testid="search-bar-input"]', { timeout: 15000 });
  await page.getByTestId('search-bar-input').fill(STAGE_KEYS[0]);
  if (!(await waitForStableSearchResults(page, 5, 20000))) {
    throw new Error(`Search results never settled for ${STAGE_KEYS[0]}`);
  }
  const identityName = await getIdentityNameFromSearchResult(page);
  if (!identityName) throw new Error(`No identity found for ${STAGE_KEYS[0]}`);
  await page.getByRole('link', { name: identityName }).click();

  const children: Paragraph[] = [text(`Use Case: ${useCaseText(scenario)}`), text(`User: ${STAGE_KEYS.join(' / ')}`)];

  const detailsPath = `temp/${label}_details.png`;
  await captureSection(page, {
    waitForText: 'COST CENTER',
    highlightFn: () => highlightFields(page, [...DETAIL_FIELDS, ...sourceKeys.map((k) => ACTIVE_FLAG[k])]),
    screenshotPath: detailsPath,
  });
  children.push(text('Identity Attributes:'), image(detailsPath));

  const roles = await capturePaginatedSection(page, {
    clickAction: () => page.getByText('Access', { exact: true }).click(),
    highlightFn: () => highlightTabCount(page, 'Roles'),
    screenshotPathPrefix: `temp/${label}_roles`,
    captionBase: 'Roles',
  });
  children.push(text('Access->Roles:'), ...roles.images.map((i) => image(i.path)));

  const entitlements = await capturePaginatedSection(page, {
    clickAction: () => page.getByRole('button', { name: /Entitlements/ }).click(),
    highlightFn: () => highlightTabCount(page, 'Entitlements'),
    screenshotPathPrefix: `temp/${label}_entitlements`,
    captionBase: 'Entitlements',
  });
  children.push(text('Entitlements:'), ...entitlements.images.map((i) => image(i.path)));

  const accountsPath = `temp/${label}_accounts.png`;
  await captureSection(page, {
    clickAction: () => page.getByText('Accounts', { exact: true }).click(),
    highlightFn: async () => {
      await highlightExactTexts(page, sourceNames);
      await highlightMultipleAccountRows(page, sourceNames);
    },
    screenshotPath: accountsPath,
  });
  children.push(text('Accounts:'), image(accountsPath));
  // Log every account row's status (user, 2026-12-10: watch whether AD/ServiceNow got disabled).
  const accountStatuses = await page.evaluate(() => {
    const cands = Array.from(document.querySelectorAll('*')).filter((el) => {
      const t = el.textContent || '';
      return (t.includes('Enabled') || t.includes('Disabled')) && el.querySelectorAll('a').length >= 2;
    });
    const rows = cands.filter((r) => !cands.some((o) => o !== r && r.contains(o)));
    return rows.map((row) => {
      const links = Array.from(row.querySelectorAll('a'));
      const status = /Disabled/.test(row.textContent || '') ? 'Disabled' : 'Enabled';
      return `${links[1]?.textContent?.trim() ?? '?'}=${status}`;
    });
  });
  console.log(`${scenario.sNo} account statuses: ${accountStatuses.join(', ') || '(none read)'}`);

  for (let i = 0; i < sourceKeys.length; i++) {
    const path = `temp/${label}_${sourceKeys[i]}.png`;
    const lifecycle = scenarioAccounts(scenario).find((a) => a.sourceKey === sourceKeys[i])?.lifecycle ?? '';
    const expectedRelationship = RELATIONSHIP_STATUS[lifecycle];
    const fields = [
      ...HR_ACCOUNT_FIELDS,
      ...(scenario.hold ? [HOLD_FIELD[scenario.hold]] : []),
    ];
    if (await captureAccount(page, sourceNames[i], fields, path, expectedRelationship)) {
      children.push(text(`${HEADING[sourceKeys[i]]}:`), image(path));
    }
  }
  for (const extra of EXTRA_ACCOUNTS) {
    const path = `temp/${label}_${extra.source.replace(/\s+/g, '_')}.png`;
    if (await captureAccount(page, extra.source, extra.fields, path)) {
      children.push(text(`${extra.heading}:`), image(path));
    } else if (extra.source !== 'IdentityNow') {
      // user, 2026-11-17: "warn me if test rush ad and servicenow are not provisioned in accounts"
      console.log(`WARNING: ${extra.source} is not provisioned in Accounts.`);
    }
  }

  const reportFileName = `Lifecycle_State_${formatScenarioNo(scenario.sNo)}.docx`;
  const reportPath = localReportPath(reportFileName);
  fs.writeFileSync(reportPath, await Packer.toBuffer(new Document({ sections: [{ children }] })));
  console.log(`Report: ${reportPath}`);

  await uploadReport(reportPath, reportFileName);
}
