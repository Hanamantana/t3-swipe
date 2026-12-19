import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';

const root = fileURLToPath(new URL('..', import.meta.url)).slice(0, -1);
const mac = process.platform === 'darwin';
const file = mac ? 'io.t3swipe.bridge.plist' : 't3-swipe-bridge.service';
const template = readFileSync(root + '/deploy/' + file, 'utf8');
const paths = { HOME: homedir(), ROOT: root, NODE: process.execPath };
process.stdout.write(
  template.replace(/@(ROOT|NODE|HOME)@/g, (_, key) => {
    const value = paths[key];
    if (mac) return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    if (/["\n\\]/.test(value)) throw Error('Unsupported path');
    return value.replaceAll('%', '%%');
  }),
);
