import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// macOS exposes these system directories via root-owned links into /private.
function systemPath(path) {
  const absolute = resolve(path);
  if (process.platform === 'darwin' && /^\/(?:tmp|var|etc)(?:\/|$)/.test(absolute)) {
    // Reserved paths may be outside a sandbox. Only access the configured directory.
    return '/private' + absolute;
  }
  return absolute;
}

function privateMode(path, stat, mode) {
  if ((stat.mode & 0o7777) === mode) return;
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = fstatSync(fd);
    if (current.dev !== stat.dev || current.ino !== stat.ino || current.nlink !== stat.nlink)
      throw new Error('State path changed during initialization');
    fchmodSync(fd, mode);
  } finally {
    closeSync(fd);
  }
}

function prepareDirectory(path) {
  const dir = systemPath(path);
  const reserved = [
    homedir(),
    process.cwd(),
    tmpdir(),
    join(homedir(), '.config'),
    '/tmp',
    '/var/tmp',
  ].map(systemPath);
  if (dir === '/' || reserved.some((p) => p === dir || p.startsWith(dir + sep)))
    throw new Error('Use a dedicated STATE_DIR');

  // Check all existing parents before mkdir can follow a link, including a dangling one.
  let current = '/';
  for (const part of dir.split(sep).filter(Boolean)) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (!stat.isDirectory()) throw new Error('Use a dedicated, non-symlink STATE_DIR');
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.geteuid() || realpathSync(dir) !== dir)
    throw new Error('STATE_DIR must be a non-symlink directory owned by this user');
  // Never change permissions on a sticky or world-writable shared directory.
  if (stat.mode & 0o1002) throw new Error('Use a dedicated STATE_DIR without public write access');
  privateMode(dir, stat, 0o700);
  return dir;
}

function secureFiles(path) {
  const files = [];
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const file = path + suffix;
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) continue;
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.geteuid())
      throw new Error('SQLite files must be regular files owned by this user without links');
    files.push([file, stat]);
  }
  for (const [file, stat] of files) privateMode(file, stat, 0o600);
}

export function openStateDatabase(file, timeout, initialize) {
  const memory = file === ':memory:';
  const previous = memory ? null : process.umask(0o077);
  let db;
  try {
    const path = memory ? file : join(prepareDirectory(dirname(file)), basename(file));
    if (!memory) secureFiles(path);
    db = new DatabaseSync(path, { timeout });
    initialize(db);
    if (!memory) secureFiles(path);
    return db;
  } catch (error) {
    db?.close();
    throw error;
  } finally {
    if (!memory) process.umask(previous);
  }
}
