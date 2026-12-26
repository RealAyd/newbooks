import { it } from 'vitest';
import { checkSeed } from './seeded';

// Each date has its own file so that they run side by side.
it('loads demonstration data that obeys every accounting rule on 2027-02-01', () => checkSeed('2027-02-01'), 240_000);
