import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bad, good, made } from './samples';
import { returns, wrong } from '../ct/forms';

/** Writes sample messages for HMRC to a folder, for check.py to check with HMRC's own rules. */
const to = process.argv[2];
if (!to) throw new Error('Say which folder to write to.');
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
const { sent, refused } = made(600), all = { ...good(), ...bad(), ...returns(), ...wrong(), ...Object.fromEntries(sent.map((x, i) => [`made-${String(i + 1).padStart(2, '0')}`, x])) };
for (const [name, xml] of Object.entries(all)) writeFileSync(join(to, `${name}.xml`), xml);
console.log(`${Object.keys(all).length} messages written. NewBooks itself turned down ${refused} of ${refused + 600} people made up at random.`);
