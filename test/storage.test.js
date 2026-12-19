import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { journal } from '../bridge/delivery.js';
import { openOutbox, OUTBOX_DB_NAME } from '../mcp/outbox.js';

function sandbox(t) {
  const base = mkdtempSync(resolve('.mcp-test-storage-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

const mode = (path) => statSync(path).mode & 0o777;
const openJournal = (dir) => journal(join(dir, 'bridge.sqlite'));

for (const [name, open] of [
  ['bridge.sqlite', openJournal],
  [OUTBOX_DB_NAME, openOutbox],
]) {
  test(`${name} rejects shared and symlink directories before creating a database`, (t) => {
    const base = sandbox(t);
    for (const reserved of ['/', process.cwd(), homedir(), tmpdir(), join(homedir(), '.config')]) {
      assert.throws(() => open(reserved), /dedicated STATE_DIR/);
    }

    const shared = join(base, 'shared');
    mkdirSync(shared);
    chmodSync(shared, 0o777);
    assert.throws(() => open(shared), /dedicated STATE_DIR/);
    assert.equal(mode(shared), 0o777);
    assert.deepEqual(readdirSync(shared), []);

    const target = join(base, 'target');
    mkdirSync(target);
    chmodSync(target, 0o755);
    const alias = join(base, 'link');
    symlinkSync(target, alias);
    assert.throws(() => open(alias), /non-symlink STATE_DIR/);
    assert.throws(() => open(join(alias, 'nested')), /non-symlink STATE_DIR/);
    assert.deepEqual(readdirSync(target), []);
    assert.equal(mode(target), 0o755);
    const dangling = join(base, 'dangling');
    symlinkSync(join(base, 'missing'), dangling);
    assert.throws(() => open(dangling), /non-symlink STATE_DIR/);
    assert.ok(!existsSync(join(base, 'missing')));
  });

  test(`${name} checks every sidecar and the database itself before SQLite opens`, (t) => {
    const base = sandbox(t);
    const target = join(base, 'external');
    writeFileSync(target, 'unchanged');
    chmodSync(target, 0o644);
    const missing = join(base, 'missing');
    for (const suffix of ['', '-journal', '-shm', '-wal']) {
      for (const kind of ['symlink', 'dangling', 'hardlink', 'directory']) {
        const dir = join(base, kind + suffix);
        mkdirSync(dir);
        const path = join(dir, name + suffix);
        if (kind === 'directory') mkdirSync(path);
        else if (kind === 'hardlink') linkSync(target, path);
        else symlinkSync(kind === 'dangling' ? missing : target, path);
        assert.throws(() => open(dir), /SQLite files/);
        assert.deepEqual(readdirSync(dir), [name + suffix]);
        assert.equal(mode(target), 0o644);
        assert.ok(!existsSync(missing));
      }
    }
  });

  test(`${name} creates and repairs private state while restoring the caller's umask`, (t) => {
    const base = sandbox(t);
    const dir = join(base, 'state');
    const file = join(dir, name);
    const previous = process.umask(0o022);
    try {
      const db = open(dir);
      assert.equal(mode(dir), 0o700);
      assert.equal(mode(file), 0o600);
      if (name === OUTBOX_DB_NAME) {
        assert.equal(db.stateDir, dir);
        assert.equal(mode(file + '-wal'), 0o600);
        assert.equal(mode(file + '-shm'), 0o600);
      }
      db.close();
      chmodSync(file, 0o644);
      chmodSync(dir, 0o755);
      open(dir).close();
      assert.equal(mode(dir), 0o700);
      assert.equal(mode(file), 0o600);
      assert.equal(process.umask(), 0o022);
      assert.throws(() => open(process.cwd()), /dedicated STATE_DIR/);
      assert.equal(process.umask(), 0o022);
    } finally {
      process.umask(previous);
    }
  });
}

test('journal still supports isolated in-memory state', () => {
  const state = journal(':memory:');
  assert.equal(state.prepare('SELECT count(*) AS n FROM sent').get().n, 0);
  state.close();
});
