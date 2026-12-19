import { readFileSync, writeFileSync } from 'node:fs';

// Serve the locked ESM build locally so private pages need no third-party scripts.
const dist = new URL('../node_modules/marked/', import.meta.url);
const license = readFileSync(new URL('LICENSE', dist), 'utf8');
const source = readFileSync(new URL('lib/marked.esm.js', dist), 'utf8');
writeFileSync(
  new URL('../worker/public/marked.js', import.meta.url),
  '/*!\n' + license + '\n*/\n' + source.replace(/^\/\/# sourceMappingURL=.*$/m, ''),
);
