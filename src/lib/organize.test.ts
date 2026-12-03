import { describe, expect, it } from 'vitest';
import { interleave, movePages, originalOrder, pagesOf, toParts, type OrgPage } from './organize';

const keys = (list: OrgPage[]) => list.map((p) => p.key);
const a = pagesOf('A', 4);
const b = pagesOf('B', 2);

describe('movePages', () => {
  it('sposta una sola pagina', () => {
    expect(keys(movePages(a, 0, 2, new Set()))).toEqual(['A:1', 'A:2', 'A:0', 'A:3']);
  });

  it('sposta una pagina non selezionata senza toccare le selezionate', () => {
    expect(keys(movePages(a, 3, 0, new Set(['A:1', 'A:2'])))).toEqual(['A:3', 'A:0', 'A:1', 'A:2']);
  });

  it('sposta insieme tutte le selezionate, nel loro ordine', () => {
    const list = [...a, ...b];
    // Trascino B:0 (selezionata con A:1) dopo A:2.
    const out = movePages(list, 4, 3, new Set(['A:1', 'B:0']));
    expect(keys(out)).toEqual(['A:0', 'A:2', 'A:1', 'B:0', 'A:3', 'B:1']);
  });

  it('porta il gruppo all\'inizio', () => {
    const out = movePages(a, 3, 0, new Set(['A:2', 'A:3']));
    expect(keys(out)).toEqual(['A:2', 'A:3', 'A:0', 'A:1']);
  });

  it('porta il gruppo in fondo', () => {
    const out = movePages(a, 0, 3, new Set(['A:0', 'A:1']));
    expect(keys(out)).toEqual(['A:2', 'A:3', 'A:0', 'A:1']);
  });
});

describe('toParts', () => {
  it('raggruppa le pagine consecutive dello stesso file', () => {
    const list = [a[0], a[1], b[0], a[3], { ...b[1], rotate: 90 }];
    expect(toParts(list)).toEqual([
      { fileId: 'A', pages: [{ index: 0, rotate: 0 }, { index: 1, rotate: 0 }] },
      { fileId: 'B', pages: [{ index: 0, rotate: 0 }] },
      { fileId: 'A', pages: [{ index: 3, rotate: 0 }] },
      { fileId: 'B', pages: [{ index: 1, rotate: 90 }] },
    ]);
  });
});

describe('ordine', () => {
  it('alterna le pagine dei file', () => {
    expect(keys(interleave([...a, ...b], ['A', 'B']))).toEqual(['A:0', 'B:0', 'A:1', 'B:1', 'A:2', 'A:3']);
  });

  it('ripristina l\'ordine dei file e delle pagine', () => {
    const mixed = [b[1], a[2], b[0], a[0]];
    expect(keys(originalOrder(mixed, ['A', 'B']))).toEqual(['A:0', 'A:2', 'B:0', 'B:1']);
  });
});
