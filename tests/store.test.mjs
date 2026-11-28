// The JSON store: atomic writes, queued changes, refusing a broken file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { Store } from '../lib/store.mjs';

const tmpDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'garage-store-'));

test('writes land on disk, are readable JSON, and leave no temp files', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'garage.json');
  const store = await new Store(file).load();
  assert.deepEqual(store.drafts, []);
  assert.equal(store.settings.matsumiLogging, false, 'Matsumi logging is off by default');
  await store.addDraft({ id: 'a', n: 1 });
  await store.updateSettings({ matsumiLogging: true, junk: 'ignored' });
  const onDisk = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(onDisk.drafts.length, 1);
  assert.deepEqual(onDisk.settings, { matsumiLogging: true });
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), []);
  const again = await new Store(file).load();
  assert.equal(again.get('a').n, 1);
});

test('concurrent changes are queued and none are lost', async () => {
  const dir = await tmpDir();
  const store = await new Store(path.join(dir, 'garage.json')).load();
  await Promise.all(Array.from({ length: 25 }, (_, i) => store.addDraft({ id: `d${i}` })));
  const onDisk = JSON.parse(await fs.readFile(store.file, 'utf8'));
  assert.equal(onDisk.drafts.length, 25);
  assert.equal(store.drafts.length, 25);
});

test('a failed write changes nothing in memory and leaves the old file intact', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'garage.json');
  const store = await new Store(file).load();
  await store.addDraft({ id: 'keep' });
  const before = await fs.readFile(file, 'utf8');
  // Make the rename fail: the target becomes a directory.
  await fs.rm(file);
  await fs.mkdir(file);
  await assert.rejects(store.addDraft({ id: 'lost' }));
  assert.deepEqual(store.drafts.map((d) => d.id), ['keep']);
  assert.deepEqual((await fs.readdir(dir)).filter((f) => f.endsWith('.tmp')), [], 'temp file cleaned up');
  await fs.rm(file, { recursive: true });
  await fs.writeFile(file, before);
  await store.addDraft({ id: 'next' });
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')).drafts.map((d) => d.id), ['keep', 'next']);
});

test('an error inside a change rolls it back', async () => {
  const store = await new Store(path.join(await tmpDir(), 'garage.json')).load();
  await store.addDraft({ id: 'x', result: null });
  await assert.rejects(store.updateDraft('x', (d) => { d.result = 'half'; throw new Error('nope'); }), /nope/);
  assert.equal(store.get('x').result, null);
  await assert.rejects(store.updateDraft('missing', () => {}), /no longer exists/);
});

test('a broken file is refused, not overwritten', async () => {
  const dir = await tmpDir();
  const file = path.join(dir, 'garage.json');
  await fs.writeFile(file, '{ this is not json');
  await assert.rejects(new Store(file).load(), /Could not read/);
  assert.equal(await fs.readFile(file, 'utf8'), '{ this is not json');
});

test('a daily backup is taken before the first change of the day', async () => {
  const dir = await tmpDir();
  const store = await new Store(path.join(dir, 'garage.json')).load();
  await store.addDraft({ id: '1' }); // no file yet -> nothing to back up
  await store.addDraft({ id: '2' });
  const fresh = await new Store(store.file).load();
  await fresh.addDraft({ id: '3' });
  const backups = await fs.readdir(path.join(dir, 'backups'));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^garage-\d{4}-\d{2}-\d{2}\.json$/);
});
