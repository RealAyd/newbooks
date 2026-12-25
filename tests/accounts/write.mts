import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pages } from './samples';

/** Writes sample accounts to a folder, for an XBRL checker to go through. */
const to = process.argv[2];
if (!to) throw new Error('Say which folder to write to.');
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
const all = pages();
for (const [name, page] of Object.entries(all)) writeFileSync(join(to, `${name}.html`), page);
console.log(`${Object.keys(all).length} sets of accounts written.`);
