import type { Result } from '../reports/types';
import type { Link } from '../reports/variance';

/**
 * One thing that was looked up. Its figures come from the accounting rules, so they are shown next to the answer
 * exactly as calculated, whatever words the answer uses.
 */
export interface Found {
  title: string;
  /** The dates it covers, in words. */
  covers: string;
  /** What it found, in plain words, written by rules from the figures. */
  said: string;
  result?: Result;
  /** Where to see all of it. */
  more?: Link;
  links?: Link[];
  /** What was assumed. */
  basis: string[];
}
export interface Answer {
  text: string;
  found: Found[];
  /** Amounts in the words that none of the records contain. Shown as a warning. */
  unsupported: string[];
  /** Why the answer came from fixed rules when AI was asked for. */
  note?: string;
}
export type Engine = 'rules' | 'claude';
export interface Turn { id: string; question: string; answer: Answer; engine: Engine; at: string }
