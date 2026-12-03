// Logica dello strumento "Organizza pagine": pagine di più PDF in un'unica sequenza.

export interface OrgPage {
  /** Identifica la pagina nella griglia: file + indice della pagina nel file. */
  key: string;
  fileId: string;
  /** Indice della pagina nel file di origine (da 0). */
  index: number;
  /** Rotazione aggiunta, in gradi (0, 90, 180, 270). */
  rotate: number;
}

export function pageKey(fileId: string, index: number): string {
  return `${fileId}:${index}`;
}

export function pagesOf(fileId: string, pageCount: number): OrgPage[] {
  return Array.from({ length: pageCount }, (_, index) => ({ key: pageKey(fileId, index), fileId, index, rotate: 0 }));
}

/**
 * Sposta una pagina trascinata da `from` a `to`. Se la pagina fa parte della selezione,
 * si spostano insieme tutte le pagine selezionate, nel loro ordine, attorno al punto di arrivo.
 */
export function movePages(list: OrgPage[], from: number, to: number, selected: ReadonlySet<string>): OrgPage[] {
  const moved = list.slice();
  const [item] = moved.splice(from, 1);
  moved.splice(to, 0, item);
  if (!selected.has(item.key) || selected.size < 2) return moved;

  // Il gruppo va subito dopo l'ultima pagina non selezionata che precede il punto di arrivo.
  const pos = moved.indexOf(item);
  let anchor: OrgPage | null = null;
  for (let i = pos - 1; i >= 0; i--) {
    if (!selected.has(moved[i].key)) {
      anchor = moved[i];
      break;
    }
  }
  const group = list.filter((p) => selected.has(p.key));
  const rest = list.filter((p) => !selected.has(p.key));
  const at = anchor ? rest.indexOf(anchor) + 1 : 0;
  rest.splice(at, 0, ...group);
  return rest;
}

/** Raggruppa le pagine consecutive dello stesso file, come le vuole il motore PDF. */
export function toParts(list: OrgPage[]): { fileId: string; pages: { index: number; rotate: number }[] }[] {
  const parts: { fileId: string; pages: { index: number; rotate: number }[] }[] = [];
  for (const p of list) {
    const last = parts[parts.length - 1];
    const pick = { index: p.index, rotate: p.rotate };
    if (last && last.fileId === p.fileId) last.pages.push(pick);
    else parts.push({ fileId: p.fileId, pages: [pick] });
  }
  return parts;
}

/** Alterna le pagine dei file (1ª di A, 1ª di B, 2ª di A…), nell'ordine dei file dato. */
export function interleave(list: OrgPage[], fileOrder: string[]): OrgPage[] {
  const queues = fileOrder.map((id) => list.filter((p) => p.fileId === id));
  const out: OrgPage[] = [];
  for (let i = 0; queues.some((q) => i < q.length); i++) {
    for (const q of queues) if (i < q.length) out.push(q[i]);
  }
  return out;
}

/** Ordine di partenza: file dopo file, pagine in ordine crescente. Le rotazioni restano. */
export function originalOrder(list: OrgPage[], fileOrder: string[]): OrgPage[] {
  const rank = new Map(fileOrder.map((id, i) => [id, i]));
  return list.slice().sort((a, b) => (rank.get(a.fileId)! - rank.get(b.fileId)!) || a.index - b.index);
}
