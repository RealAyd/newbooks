import { it } from 'vitest';
import { checkSeed } from './seeded';

// Each date has its own file so that they run side by side.
it('loads demonstration data that obeys every accounting rule on 2026-12-25, and lists it in the same order every time', () => checkSeed('2026-12-25', true), 480_000);
