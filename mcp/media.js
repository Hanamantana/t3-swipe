import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { LIMITS } from './validate.js';

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const EXT_TO_MIME = Object.freeze({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
});

function hasPngSignature(bytes) {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  );
}

function hasJpegSignature(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function hasWebpSignature(bytes) {
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 && // R
    bytes[1] === 0x49 && // I
    bytes[2] === 0x46 && // F
    bytes[3] === 0x46 && // F
    bytes[8] === 0x57 && // W
    bytes[9] === 0x45 && // E
    bytes[10] === 0x42 && // B
    bytes[11] === 0x50 // P
  );
}

function looksLikeSvgOrXml(bytes) {
  const head = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 256)))
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trimStart()
    .toLowerCase();
  return head.startsWith('<svg') || head.startsWith('<?xml');
}

function detectMime(bytes) {
  if (looksLikeSvgOrXml(bytes)) throw new Error('SVG attachments are not allowed');
  if (hasPngSignature(bytes)) return 'image/png';
  if (hasJpegSignature(bytes)) return 'image/jpeg';
  if (hasWebpSignature(bytes)) return 'image/webp';
  throw new Error('Unsupported image format; only PNG, JPEG, and WebP are allowed');
}

function contains(dir, target) {
  const rel = relative(dir, target);
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function resolveMediaRoot(mediaRoot, stateDir) {
  if (typeof mediaRoot !== 'string' || !mediaRoot.trim()) {
    throw new Error('MCP_MEDIA_ROOT must be set to use attachments');
  }
  const trimmed = mediaRoot.trim();
  if (trimmed.includes('\0')) throw new Error('Invalid MCP_MEDIA_ROOT');
  let rootReal;
  try {
    rootReal = realpathSync(trimmed);
  } catch {
    throw new Error('MCP_MEDIA_ROOT does not exist or is not accessible');
  }
  if (!lstatSync(resolve(trimmed)).isDirectory()) {
    throw new Error('MCP_MEDIA_ROOT must be a directory, not a symlink');
  }
  // Resolve aliases before comparing. The MCP server opens the state directory first.
  const state = stateDir && realpathSync(stateDir);
  if (
    contains(rootReal, realpathSync(homedir())) ||
    contains(rootReal, realpathSync(process.cwd())) ||
    (state && (contains(rootReal, state) || contains(state, rootReal)))
  ) {
    throw new Error(
      'Use a dedicated MCP_MEDIA_ROOT separate from STATE_DIR, home and working directory',
    );
  }
  return rootReal;
}

function assertInsideRoot(rootReal, targetPath) {
  const rel = relative(rootReal, targetPath);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error('Attachment path escapes MCP_MEDIA_ROOT');
  }
  return rel;
}

function assertNoSymlinkSegments(rootReal, relPath) {
  const parts = relPath.split(sep).filter(Boolean);
  let current = rootReal;
  for (const part of parts) {
    current = join(current, part);
    let st;
    try {
      st = lstatSync(current);
    } catch {
      throw new Error('Attachment file not found');
    }
    if (st.isSymbolicLink()) {
      throw new Error('Symlinks are not allowed in attachment paths');
    }
  }
}

function readRegularFileSafely(filePath, expectedMime) {
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  let fd;
  try {
    fd = openSync(filePath, flags);
  } catch (err) {
    if (err && err.code === 'ELOOP') {
      throw new Error('Symlinks are not allowed in attachment paths');
    }
    throw new Error('Attachment file cannot be opened');
  }
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new Error('Attachment must be a regular file');
    if (before.nlink > 1) throw new Error('Hard-linked attachment files are not allowed');
    if (before.size <= 0) throw new Error('Attachment file is empty');
    if (before.size > LIMITS.mediaFileBytes) {
      throw new Error(`Attachment exceeds ${LIMITS.mediaFileBytes} byte limit`);
    }

    const chunks = [];
    let totalRead = 0;
    const chunkSize = Math.min(before.size, 64 * 1024);
    const scratch = Buffer.allocUnsafe(chunkSize);
    while (true) {
      const remaining = LIMITS.mediaFileBytes + 1 - totalRead;
      if (remaining <= 0) {
        throw new Error(`Attachment exceeds ${LIMITS.mediaFileBytes} byte limit`);
      }
      const n = readSync(fd, scratch, 0, Math.min(scratch.length, remaining), null);
      if (n === 0) break;
      chunks.push(Uint8Array.from(scratch.subarray(0, n)));
      totalRead += n;
    }

    const after = fstatSync(fd);
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.size !== totalRead ||
      after.mtimeMs !== before.mtimeMs ||
      after.ctimeMs !== before.ctimeMs
    ) {
      throw new Error('Attachment file changed while being read');
    }

    let currentReal;
    try {
      currentReal = realpathSync(filePath);
    } catch {
      throw new Error('Attachment file changed while being read');
    }
    if (currentReal !== filePath) {
      throw new Error('Symlinks are not allowed in attachment paths');
    }

    const body = new Uint8Array(totalRead);
    let offset = 0;
    for (const c of chunks) {
      body.set(c, offset);
      offset += c.length;
    }
    const detected = detectMime(body);
    if (detected !== expectedMime) {
      throw new Error('Attachment file extension does not match its raster image signature');
    }
    return { body, type: detected };
  } finally {
    closeSync(fd);
  }
}

export function loadAttachments(
  rawPaths,
  mediaRoot = process.env.MCP_MEDIA_ROOT,
  stateDir = process.env.STATE_DIR,
) {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0) return [];
  if (rawPaths.length > LIMITS.mediaCount) {
    throw new Error(`At most ${LIMITS.mediaCount} attachments are allowed`);
  }
  const rootReal = resolveMediaRoot(mediaRoot, stateDir);
  const items = [];
  let totalBytes = 0;

  for (const raw of rawPaths) {
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new Error('Attachment path must be a non-empty string');
    }
    const trimmed = raw.trim();
    if (trimmed.includes('\0')) throw new Error('Invalid attachment path');
    if (SCHEME_RE.test(trimmed)) {
      throw new Error('Remote URLs and URI schemes are not allowed for attachments');
    }

    const candidate = resolve(rootReal, trimmed);
    const rel = assertInsideRoot(rootReal, candidate);
    const ext = extname(candidate).toLowerCase();
    if (ext === '.svg' || ext === '.svgz') {
      throw new Error('SVG attachments are not allowed');
    }
    const expectedMime = EXT_TO_MIME[ext];
    if (!expectedMime) {
      throw new Error('Unsupported attachment extension; only .png, .jpg, .jpeg, and .webp are allowed');
    }

    assertNoSymlinkSegments(rootReal, rel);
    const realCandidate = realpathSync(candidate);
    assertInsideRoot(rootReal, realCandidate);
    if (realCandidate !== candidate) {
      throw new Error('Symlinks are not allowed in attachment paths');
    }

    const media = readRegularFileSafely(realCandidate, expectedMime);
    totalBytes += media.body.byteLength;
    if (totalBytes > LIMITS.mediaTotalBytes) {
      throw new Error(`Total attachments exceed ${LIMITS.mediaTotalBytes} byte limit`);
    }
    items.push(media);
  }

  return items;
}
