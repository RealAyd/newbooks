import { it } from 'vitest';
import { checkSeed } from './seeded';

// Each date has its own file so that they run side by side.
it('loads demonstration data that obeys every accounting rule on 2026-12-25', () => checkSeed('2026-12-25'), 90_000);
