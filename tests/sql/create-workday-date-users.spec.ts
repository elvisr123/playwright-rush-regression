import { test, expect } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { runGenerator } from '../helpers/generatorClient';
import {
  findRowsByName,
  findRowsByUserId,
  getStagingRow,
  isDbConfigured,
  runGeneratedInsert,
} from '../helpers/dbClient';
import { allocateUserIds, describeUserIdPicks, userIdMap } from '../helpers/userIdAllocator';
import { LifecycleState } from '../config/lifecycles';

// Workday-only users with fixed Start_Date / End_Date, to watch SailPoint move
// them between lifecycle states as the dates pass (requested 2026-12-10):
//
//   Test user  Start_Date  End_Date    Expected Dec 10  Expected Dec 11
//   User 1     01/08/2027  Blank       futurehire       prehire
//   User 2     12/12/2026  Blank       prehire          active
//   User 3     11/01/2026  12/10/2026  active           termed
//
// `lifecycle` is the state each user is CREATED in (the Dec 10 column): it sets
// Status / IIQDisabled. Start_Date / End_Date are the exact values above.
//
// Direct INSERT over the DB connection — no SSMS, no SharePoint (same as the
// Workday multi-account spec since 2026-12-02). Every run creates NEW users.
//
//   All three:  npx playwright test tests/sql/create-workday-date-users.spec.ts
//   Only some:  $env:WD_DATE_USERS="1,3"; npx playwright test tests/sql/create-workday-date-users.spec.ts
//
// The Stage_Keys are printed at the end and saved to temp/workday_date_users.json.

interface DateUser {
  name: string;
  lifecycle: LifecycleState;
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD or 'BLANK'
  expected: string;
}

const DATE_USERS: DateUser[] = [
  { name: 'User 1', lifecycle: 'futurehire', startDate: '2027-01-08', endDate: 'BLANK', expected: 'Dec 10 futurehire -> Dec 11 prehire' },
  { name: 'User 2', lifecycle: 'prehire', startDate: '2026-12-12', endDate: 'BLANK', expected: 'Dec 10 prehire -> Dec 11 active' },
  { name: 'User 3', lifecycle: 'active', startDate: '2026-11-01', endDate: '2026-12-10', expected: 'Dec 10 active -> Dec 11 termed' },
];

const TABLE = 'My_Rush_Jobs';
const SOURCE = 'workday';
const OUT_FILE = path.resolve('temp', 'workday_date_users.json');

function selectedUsers(): DateUser[] {
  const raw = process.env.WD_DATE_USERS?.trim();
  if (!raw) return DATE_USERS;
  return raw.split(',').map((token) => {
    const n = Number(token.trim().replace(/^user\s*/i, ''));
    const user = DATE_USERS[n - 1];
    if (!user) throw new Error(`WD_DATE_USERS: "${token}" is not 1-${DATE_USERS.length}.`);
    return user;
  });
}

test('Create Workday date-transition users — INSERT + DB verify', async () => {
  test.skip(!isDbConfigured(), 'Needs DB_SERVER/DB_DATABASE/DB_USERNAME/DB_PASSWORD — run this from inside the VDI.');
  test.setTimeout(600_000);
  fs.mkdirSync(path.dirname(OUT_FILE), { recursive: true });

  const created: Record<string, string>[] = [];
  const problems: string[] = [];

  for (const user of selectedUsers()) {
    console.log(`\n--- ${user.name}: ${user.lifecycle}, Start ${user.startDate}, End ${user.endDate} ---`);
    const picks = await allocateUserIds(TABLE, [SOURCE]);
    console.log(`  User_ID: ${describeUserIdPicks(picks)}`);
    const generated = runGenerator([SOURCE], user.lifecycle, {
      userIds: userIdMap(picks),
      startDate: user.startDate,
      endDate: user.endDate,
    });
    const r = generated.rows[0];
    const fullName = `${generated.firstName} ${generated.lastName}`;

    // Live-DB collision checks (the generator only checks the local audit log).
    const given = r.row['Given_Name'];
    const family = r.row['Family_Name'];
    if (given && family && (await findRowsByName(TABLE, given, family)).length > 0) {
      problems.push(`${user.name}: name "${given} ${family}" already exists — re-run.`);
      continue;
    }
    if (await getStagingRow(TABLE, r.stageKey)) {
      problems.push(`${user.name}: Stage_Key ${r.stageKey} already exists — re-run.`);
      continue;
    }
    if (r.row['User_ID'] && (await findRowsByUserId(TABLE, r.row['User_ID'])).length > 0) {
      problems.push(`${user.name}: User_ID ${r.row['User_ID']} already exists — re-run.`);
      continue;
    }

    const affected = await runGeneratedInsert(TABLE, r.insertSql);
    const dbRow = await getStagingRow(TABLE, r.stageKey);
    if (affected !== 1 || !dbRow) {
      problems.push(`${user.name}: INSERT affected ${affected} row(s); row found afterwards: ${!!dbRow}.`);
      continue;
    }
    // The dates are the point of these users — confirm they landed exactly.
    const dbStart = (dbRow['Start_Date'] ?? '').slice(0, 10);
    const dbEnd = (dbRow['End_Date'] ?? '').slice(0, 10);
    const wantEnd = user.endDate === 'BLANK' ? '' : user.endDate;
    if (dbStart !== user.startDate) problems.push(`${user.name}: Start_Date in DB is "${dbStart}", expected ${user.startDate}.`);
    if (dbEnd !== wantEnd) problems.push(`${user.name}: End_Date in DB is "${dbEnd || 'NULL'}", expected ${wantEnd || 'NULL'}.`);

    console.log(
      `  ${fullName}: ${r.stageKey}, User_ID ${dbRow['User_ID']}, Start ${dbStart}, End ${dbEnd || 'NULL'}, ` +
        `Status ${dbRow['Status']}, IIQDisabled ${dbRow['IIQDisabled']}, Lex_ID ${dbRow['Lex_ID']}`
    );
    created.push({
      user: user.name,
      name: fullName,
      stageKey: r.stageKey,
      userId: dbRow['User_ID'] ?? '',
      startDate: user.startDate,
      endDate: user.endDate,
      createdAs: user.lifecycle,
      expected: user.expected,
      createdAt: new Date().toISOString(),
    });
  }

  if (created.length > 0) {
    const previous = fs.existsSync(OUT_FILE) ? (JSON.parse(fs.readFileSync(OUT_FILE, 'utf8')) as Record<string, string>[]) : [];
    fs.writeFileSync(OUT_FILE, JSON.stringify([...previous, ...created], null, 2), 'utf8');
    console.log(`\nCreated ${created.length} user(s) — saved to ${OUT_FILE}:`);
    for (const c of created) console.log(`  ${c.user}  ${c.stageKey}  ${c.name}  (${c.expected})`);
    console.log('Next: aggregate RUSH Workday in the sandbox.');
  }
  expect(problems, problems.join('\n')).toEqual([]);
});
