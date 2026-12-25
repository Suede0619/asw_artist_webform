import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { verifiedPostgresUrl } from '../server/store.mjs';

const connectionString = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!connectionString) throw new Error('Set DATABASE_URL_UNPOOLED before applying the Postgres schema.');
if (new URL(connectionString).hostname.split('.')[0].endsWith('-pooler')) {
  throw new Error('Use the direct DATABASE_URL_UNPOOLED connection for schema migrations.');
}
const client = new pg.Client({
  connectionString: verifiedPostgresUrl(connectionString), connectionTimeoutMillis: 10000, enableChannelBinding: true,
});
try {
  await client.connect();
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(419204, 1)');
  await client.query('CREATE TABLE IF NOT EXISTS asw_schema_migrations (version integer PRIMARY KEY)');
  for (const [version, file] of [[1, '001-intake.sql'], [2, '002-editorial.sql'], [3, '003-editorial-delivery.sql'], [4, '004-mobile-visit.sql'], [5, '005-art-stripe-sandbox.sql'],
      ...(process.env.ARTIST_PILOT_EMAILS ? [[6, '006-artist-pilot.sql'], [7, '007-artist-accounts.sql'], [8, '008-artist-test-invites.sql'], [9, '009-commission.sql']] : []),
      ...(process.env.ARTIST_PILOT_EMAILS || process.env.ART_STRIPE_SANDBOX === '1' ? [[10, '010-art-settlement.sql']] : []),
      [11, '011-directory-rosters.sql'],
      [12, '012-artwork-taxonomy.sql'],
      [13, '013-photo-credits.sql'],
      [14, '014-analytics.sql']]) {
    if ((await client.query('SELECT 1 FROM asw_schema_migrations WHERE version=$1', [version])).rowCount) continue;
    await client.query(await readFile(new URL('../server/schema/' + file, import.meta.url), 'utf8'));
    await client.query('INSERT INTO asw_schema_migrations(version) VALUES($1)', [version]);
  }
  await client.query('COMMIT');
  console.log('Postgres intake, editorial, mobile visit and directory roster schemas ready.');
} catch (error) {
  await client.query('ROLLBACK').catch(() => {});
  console.error('Postgres schema migration failed.', error.code || error.name);
  process.exitCode = 1;
} finally {
  await client.end();
}
