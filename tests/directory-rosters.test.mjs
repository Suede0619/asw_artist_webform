import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createStore } from '../server/store.mjs';
import { reconcileDirectoryRosters } from '../server/directory-rosters.mjs';

const migration = await readFile(new URL('../server/schema/011-directory-rosters.sql', import.meta.url), 'utf8');

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'asw-rosters-'));
  let db;
  t.after(async () => {
    await db?.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  return async () => {
    await db?.close();
    db = createStore({ dataDir });
    db.sqlite.exec(migration);
    return db;
  };
}

test('concurrent startup and a restart preserve all eight directory histories without duplicate rows', async t => {
  const open = await fixture(t);
  const db = await open();
  const rosters = {};
  for (const city of ['taos', 'santa-fe']) {
    for (const category of ['gallery', 'experience', 'food', 'lodging']) {
      rosters[city + '/' + category] = ['cedar', 'river'];
    }
  }
  const [first, second] = await Promise.all([100, 200].map(at => reconcileDirectoryRosters(db, rosters, at)));
  assert.deepEqual(second, first);
  assert.equal(Object.keys(first).length, 8);
  rosters['taos/food'] = ['river', 'cedar', 'river'];
  const restarted = await open();
  assert.deepEqual(await reconcileDirectoryRosters(restarted, rosters, 300), first);
  assert.equal((await restarted.prepare('SELECT COUNT(*) AS n FROM directory_rosters').get()).n, 8);
});

test('changes affect only their directory and retain the history of delisted and returning venues', async t => {
  const open = await fixture(t);
  const db = await open();
  const record = (ids, at) => reconcileDirectoryRosters(db, { 'taos/gallery': ids, 'santa-fe/gallery': [] }, at);
  await record(['cedar'], 100);
  await record(['cedar', 'river'], 200);
  await record(['river'], 200);
  await record([], 300);
  await record([], 400);
  const restored = await reconcileDirectoryRosters(await open(), { 'taos/gallery': ['cedar'], 'santa-fe/gallery': [] }, 500);
  assert.deepEqual(restored, {
    'taos/gallery': [
      { at: 100, ids: ['cedar'] },
      { at: 200, ids: ['cedar', 'river'] },
      { at: 201, ids: ['river'] },
      { at: 300, ids: [] },
      { at: 500, ids: ['cedar'] },
    ],
    'santa-fe/gallery': [{ at: 100, ids: [] }],
  });
});

test('a failed write rolls back all directories in the release', async t => {
  const open = await fixture(t);
  const db = await open();
  db.sqlite.exec(`CREATE TRIGGER simulate_failure BEFORE INSERT ON directory_rosters
    WHEN NEW.directory = 'taos/food' BEGIN SELECT RAISE(ABORT, 'write failed'); END;`);
  await assert.rejects(reconcileDirectoryRosters(db, { 'taos/gallery': ['cedar'], 'taos/food': ['river'] }), /write failed/);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM directory_rosters').get()).n, 0);
});
