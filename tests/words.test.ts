import { describe, expect, it } from 'vitest';
import { distinctive, naming, namingPerson, quoting } from '@/lib/words';

describe('document numbers in other people\'s words', () => {
  const find = (text: string, ...numbers: string[]) => quoting(numbers, (n) => n)(text);
  it('finds a number however it is spaced or punctuated', () => {
    for (const t of ['BACS INV-00044', 'inv 00044 thank you', 'HARBOUR INV00044', 'Ref:INV/00044.', 'BGCINV00044HARBOUR', 'INV - 00044']) expect(find(t, 'INV-00044'), t).toEqual(['INV-00044']);
    for (const t of ['BACS 104', 'INV104', 'Invoice no. 104', 'ref:104', 'paying 104, thanks', '104']) expect(find(t, '104'), t).toEqual(['104']);
  });
  it('never takes part of a longer number for a shorter one', () => {
    expect(find('BACS VSI-20940', 'VSI-2094', 'VSI-20940')).toEqual(['VSI-20940']);
    expect(find('BACS VSI-20940', 'VSI-2094')).toEqual([]);
    expect(find('INV-104A', 'INV-104', 'INV-104A')).toEqual(['INV-104A']);
    expect(find('INV-104 AND INV-104A', 'INV-104', 'INV-104A')).toEqual(['INV-104', 'INV-104A']);
    for (const t of ['1045', '2104', 'GBP 1,104.50', '104.50', '2026-104', 'VSI-104', '104A', '104/2']) expect(find(t, '104'), t).toEqual([]);
  });
  it('finds several at once and keeps their order', () => { expect(find('INV-00044 + INV-00042', 'INV-00042', 'INV-00043', 'INV-00044')).toEqual(['INV-00042', 'INV-00044']); });
  it('knows which numbers could be anything', () => { expect(['104', '1042', 'A1', 'INV-1', 'INV-00044', '20940'].map(distinctive)).toEqual([false, false, false, true, true, true]); });
});

describe('names in bank text', () => {
  it('recognises a name the bank has cut short, whatever its ending', () => {
    expect(naming('Harbour Hotels Ltd')('BGC HARBOUR HOT 4471')).toBe(true);
    expect(naming('The Riverside Council')('RIVERSIDE PAYMENT')).toBe(true);
    expect(naming('Harbour Hotels Ltd')('HARBOURSIDE CAFE')).toBe(false);
  });
  it('needs a short name to be a word of its own', () => {
    expect(naming('Arts Ltd')('PARTSCENTRE 22')).toBe(false); expect(naming('Arts Ltd')('BGC ARTS 22')).toBe(true); expect(naming('B and Q plc')('B AND Q LEEDS')).toBe(true);
    expect(naming('A1 Ltd')('A1 MOTORWAY')).toBe(false);
    // Banks write "&" as "and", or leave it out, and so do the people who type names in.
    for (const said of ['FASTER PAYMENT LINDEN AND ROWE REFUND', 'LINDEN & ROWE SOL', 'LINDEN&ROWE', 'BGC LINDEN ROWE 22']) expect(naming('Linden & Rowe Solicitors LLP')(said), said).toBe(true);
    for (const said of ['MARKS&SPENCER LEEDS', 'MARKS AND SPENCER', 'MARKS SPENCER PLC']) expect(naming('Marks and Spencer plc')(said), said).toBe(true);
    expect(naming('B & Q plc')('B&Q LEEDS')).toBe(true); expect(naming('B & Q plc')('B AND Q LEEDS')).toBe(true); expect(naming('B & Q plc')('BQ 22')).toBe(false); expect(naming('Linden & Rowe')('LINDEN HOMES')).toBe(false);
  });
});

describe('people in bank text', () => {
  it('needs the surname, with a first name or an initial', () => {
    const anna = namingPerson('Anna Maria', 'O\'Neill');
    for (const t of ['FP ANNA O\'NEILL', 'ONEILL A SALARY', 'MS A ONEILL', 'O NEILL M']) expect(anna(t), t).toBe(true);
    for (const t of ['FP ONEILL', 'FP B ONEILL', 'FP ANNA NEIL', 'ANNA', 'SALARIES BACS']) expect(anna(t), t).toBe(false);
    expect(namingPerson('Łukasz', 'Nowak')('FASTER PAYMENT LUKASZ NOWAK')).toBe(true); expect(namingPerson('Kim', 'Lee')('KIM SLEEPS')).toBe(false); expect(namingPerson('Kim', '')('KIM')).toBe(false);
  });
});
