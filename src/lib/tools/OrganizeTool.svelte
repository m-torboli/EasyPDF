<script lang="ts">
  import { SvelteSet } from 'svelte/reactivity';
  import DropZone from '../components/DropZone.svelte';
  import Icon from '../components/Icon.svelte';
  import PagePreview from '../components/PagePreview.svelte';
  import ResultDialog from '../components/ResultDialog.svelte';
  import StepTitle from '../components/StepTitle.svelte';
  import Thumb from '../components/Thumb.svelte';
  import { baseName, errorText, loadPdf, unloadPdf, type BuiltPdf, type LoadedPdf } from '../files';
  import { formatBytes, i18n, pagesLabel, t } from '../i18n.svelte';
  import { interleave, movePages, originalOrder, pagesOf, toParts, type OrgPage } from '../organize';
  import { build } from '../pdf/client';
  import { sortable } from '../sortable';
  import { notify, router } from '../state.svelte';

  // Un colore e una lettera per file, per riconoscere le pagine quando sono mischiate.
  const COLORS = ['#ee5a3a', '#5b3fd6', '#168c74', '#c98a12', '#2f7fd0', '#c2417a'];
  const MAX_UNDO = 50;

  // I file restano aperti fino a "Nuovo lavoro": così "Annulla" può sempre riportare le loro pagine.
  let files = $state<LoadedPdf[]>([]);
  let pages = $state<OrgPage[]>([]);
  let history = $state<OrgPage[][]>([]);
  const selected = new SvelteSet<string>();
  let lastClicked: string | null = null;
  let opening = $state(false);
  let building = $state(false);
  let showValidation = $state(false);
  let result = $state<BuiltPdf | null>(null);
  let previewKey = $state<string | null>(null);
  let fileOver = $state(false);

  // Selezione a rettangolo (mouse e trackpad): coordinate relative all'area delle miniature.
  let zone = $state<HTMLDivElement>();
  let marquee = $state<{ left: number; top: number; width: number; height: number; remove: boolean } | null>(null);
  const hits = new SvelteSet<string>();

  const fileInfo = $derived(
    new Map(files.map((f, i) => [f.id, { pdf: f, letter: String.fromCharCode(65 + (i % 26)), color: COLORS[i % COLORS.length] }])),
  );
  const byKey = $derived(new Map(pages.map((p) => [p.key, p])));
  const order = $derived(pages.map((p) => p.key));
  // File che hanno ancora almeno una pagina nella griglia, nell'ordine in cui sono stati aggiunti.
  const usedFiles = $derived(files.filter((f) => pages.some((p) => p.fileId === f.id)));
  const showLetters = $derived(usedFiles.length > 1);
  const orderChanged = $derived.by(() => {
    const sorted = originalOrder(pages, files.map((f) => f.id));
    return pages.some((p, i) => p !== sorted[i]);
  });

  // Se ci sono pagine selezionate, il nuovo PDF contiene solo quelle (nell'ordine della griglia);
  // altrimenti contiene tutte le pagine.
  const output = $derived(selected.size > 0 ? pages.filter((p) => selected.has(p.key)) : pages);
  const outputFiles = $derived(new Set(output.map((p) => p.fileId)).size);

  const blocker = $derived(pages.length === 0 ? t('org.empty') : '');

  function fileOf(p: OrgPage) {
    return fileInfo.get(p.fileId)!;
  }

  function label(p: OrgPage) {
    return showLetters ? `${fileOf(p).letter} · ${p.index + 1}` : `${p.index + 1}`;
  }

  /** Applica una modifica alle pagine, conservando lo stato precedente per "Annulla". */
  function commit(next: OrgPage[]) {
    history = [...history.slice(-(MAX_UNDO - 1)), pages];
    pages = next;
    pruneSelection();
  }

  function undo() {
    const prev = history[history.length - 1];
    if (!prev) return;
    history = history.slice(0, -1);
    pages = prev;
    pruneSelection();
  }

  function pruneSelection() {
    const keys = new Set(pages.map((p) => p.key));
    for (const k of [...selected]) if (!keys.has(k)) selected.delete(k);
  }

  async function add(list: File[]) {
    const pdfs = list.filter((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
    if (!pdfs.length || opening) return;
    opening = true;
    const added: OrgPage[] = [];
    try {
      // Uno alla volta, nell'ordine in cui sono stati scelti.
      for (const file of pdfs) {
        try {
          const pdf = await loadPdf(file);
          if (!pdf) continue;
          files.push(pdf);
          added.push(...pagesOf(pdf.id, pdf.pageCount));
        } catch (e) {
          notify('error', errorText(e));
        }
      }
      if (added.length) commit([...pages, ...added]);
    } finally {
      opening = false;
    }
  }

  function removeFile(id: string) {
    commit(pages.filter((p) => p.fileId !== id));
  }

  function toggle(key: string, e: MouseEvent) {
    if (e.shiftKey && lastClicked !== null && order.includes(lastClicked)) {
      // Maiuscole + clic: seleziona tutte le pagine comprese, nell'ordine mostrato.
      const a = order.indexOf(lastClicked);
      const b = order.indexOf(key);
      for (const k of order.slice(Math.min(a, b), Math.max(a, b) + 1)) selected.add(k);
    } else if (selected.has(key)) {
      selected.delete(key);
    } else {
      selected.add(key);
    }
    lastClicked = key;
  }

  function togglePage(key: string) {
    if (selected.has(key)) selected.delete(key);
    else selected.add(key);
    lastClicked = key;
  }

  function selectAll() {
    for (const k of order) selected.add(k);
  }

  function selectNone() {
    selected.clear();
  }

  function rotateKeys(keys: Set<string>, delta: number) {
    commit(pages.map((p) => (keys.has(p.key) ? { ...p, rotate: (p.rotate + delta + 360) % 360 } : p)));
  }

  function deleteSelected() {
    if (selected.size === 0) return;
    commit(pages.filter((p) => !selected.has(p.key)));
  }

  function closePreview() {
    const key = previewKey;
    previewKey = null;
    if (key !== null) zone?.querySelector<HTMLElement>(`li[data-key="${key}"] .select`)?.focus();
  }

  function onkeydown(e: KeyboardEvent) {
    if (router.route !== 'organize' || previewKey !== null || result !== null) return;
    const el = e.target as HTMLElement;
    if (el.closest('input, textarea, [contenteditable="true"], dialog')) return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') {
      if (history.length) {
        e.preventDefault();
        undo();
      }
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected.size > 0 && zone?.contains(el)) {
      e.preventDefault();
      deleteSelected();
    }
  }

  function startMarquee(ev: PointerEvent) {
    // Solo mouse e trackpad: col dito trascinare serve a scorrere la pagina.
    if (ev.pointerType === 'touch' || ev.button !== 0 || !zone) return;
    if ((ev.target as HTMLElement).closest('.page, button, input, a')) return;
    ev.preventDefault();

    const doc = (x: number, y: number) => [x + window.scrollX, y + window.scrollY] as const;
    const zr = zone.getBoundingClientRect();
    const [zoneX, zoneY] = doc(zr.left, zr.top);
    const [startX, startY] = doc(ev.clientX, ev.clientY);
    const items = [...zone.querySelectorAll<HTMLElement>('li[data-key]')].map((el) => {
      const r = el.getBoundingClientRect();
      const [x0, y0] = doc(r.left, r.top);
      return { key: el.dataset.key!, x0, y0, x1: x0 + r.width, y1: y0 + r.height };
    });
    let client = { x: ev.clientX, y: ev.clientY };
    let alt = ev.altKey;
    // Modalità decisa dalle prime pagine toccate: se sono già tutte selezionate, il rettangolo le toglie.
    let startsOnSelected: boolean | null = null;
    let remove = alt;
    let moved = false;
    let frame = 0;

    const update = () => {
      const [cx, cy] = doc(client.x, client.y);
      if (!moved && Math.hypot(cx - startX, cy - startY) < 5) return;
      moved = true;
      const x0 = Math.min(startX, cx);
      const y0 = Math.min(startY, cy);
      const x1 = Math.max(startX, cx);
      const y1 = Math.max(startY, cy);
      hits.clear();
      for (const it of items) if (it.x0 < x1 && it.x1 > x0 && it.y0 < y1 && it.y1 > y0) hits.add(it.key);
      if (startsOnSelected === null && hits.size > 0) startsOnSelected = [...hits].every((k) => selected.has(k));
      remove = alt || startsOnSelected === true;
      marquee = { left: x0 - zoneX, top: y0 - zoneY, width: x1 - x0, height: y1 - y0, remove };
    };
    // Vicino ai bordi della finestra la pagina scorre da sola, per selezionare anche ciò che non si vede.
    const autoscroll = () => {
      const edge = 70;
      const bottom = window.innerHeight - 120; // sopra la barra delle azioni
      const dy = client.y < edge ? -(edge - client.y) / 3 : client.y > bottom ? (client.y - bottom) / 3 : 0;
      if (dy && moved) {
        window.scrollBy(0, Math.max(-25, Math.min(25, dy)));
        update();
      }
      frame = requestAnimationFrame(autoscroll);
    };
    const move = (e: PointerEvent) => {
      client = { x: e.clientX, y: e.clientY };
      alt = e.altKey;
      update();
    };
    const end = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (moved) {
        for (const k of hits) {
          if (remove) selected.delete(k);
          else selected.add(k);
        }
        lastClicked = null;
      }
      hits.clear();
      marquee = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    frame = requestAnimationFrame(autoscroll);
  }

  // Si possono trascinare altri PDF in qualunque punto dello strumento per aggiungerli.
  function hasFiles(e: DragEvent) {
    return [...(e.dataTransfer?.types ?? [])].includes('Files');
  }

  async function create() {
    showValidation = true;
    if (blocker) return;
    building = true;
    try {
      const bytes = await build(toParts(output));
      const first = fileOf(output[0]).pdf;
      const word = outputFiles > 1 ? (i18n.lang === 'it' ? 'organizzato' : 'organized') : i18n.lang === 'it' ? 'riordinato' : 'reordered';
      result = { bytes, filename: `${baseName(first.name)}_${word}.pdf`, pages: output.length };
      showValidation = false;
    } catch (e) {
      notify('error', errorText(e));
    } finally {
      building = false;
    }
  }

  function newJob() {
    result = null;
    files.forEach(unloadPdf);
    files = [];
    pages = [];
    history = [];
    selected.clear();
    previewKey = null;
    showValidation = false;
  }
</script>

<svelte:window {onkeydown} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="org"
  class:file-over={fileOver && files.length > 0}
  ondragover={(e) => {
    if (!hasFiles(e) || files.length === 0) return;
    e.preventDefault();
    fileOver = true;
  }}
  ondragleave={(e) => {
    if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) fileOver = false;
  }}
  ondrop={(e) => {
    if (!hasFiles(e) || files.length === 0) return;
    e.preventDefault();
    fileOver = false;
    add([...(e.dataTransfer?.files ?? [])]);
  }}
>
  <section class="card section">
    <StepTitle n={1} title={t('step.loadOrg')} done={pages.length > 0} />

    {#if files.length === 0}
      <DropZone multiple busy={opening} onfiles={add} />
    {:else}
      {#if usedFiles.length > 0}
        <ul class="files">
          {#each usedFiles as f (f.id)}
            {@const info = fileInfo.get(f.id)!}
            {@const used = pages.filter((p) => p.fileId === f.id).length}
            <li class="file">
              <span class="letter" style:background={info.color}>{info.letter}</span>
              <div class="file-meta">
                <p class="file-name">{f.name}</p>
                <p class="file-sub">
                  {used === f.pageCount ? pagesLabel(f.pageCount) : t('org.usedOf', { n: used, total: f.pageCount })} · {formatBytes(f.size)}
                </p>
              </div>
              <button class="icon-btn" onclick={() => removeFile(f.id)} aria-label={t('org.remove', { name: f.name })} title={t('org.remove', { name: f.name })}>
                <Icon name="x" size={18} />
              </button>
            </li>
          {/each}
        </ul>
      {/if}
      <div class="add-row">
        <DropZone multiple compact busy={opening} onfiles={add} />
        <p class="hint desktop-only"><Icon name="info" size={15} />{t('org.dropMore')}</p>
      </div>
    {/if}
  </section>

  {#if files.length > 0}
    <section class="card section">
      <StepTitle n={2} title={t('step.arrange')} done={pages.length > 0}>
        {#snippet aside()}
          <button class="btn btn-ghost btn-sm" onclick={undo} disabled={history.length === 0} title={t('org.undoTitle')}>
            <Icon name="undo" size={16} /><span class="hide-sm">{t('org.undo')}</span>
          </button>
          <button class="btn btn-ghost btn-sm" onclick={selectAll} disabled={pages.length === 0}><Icon name="squareCheck" size={16} /><span class="hide-sm">{t('extract.selectAll')}</span><span class="show-sm">{t('extract.selectAllShort')}</span></button>
          <button class="btn btn-ghost btn-sm" onclick={selectNone} disabled={selected.size === 0}><Icon name="square" size={16} /><span class="hide-sm">{t('extract.selectNone')}</span><span class="show-sm">{t('extract.selectNoneShort')}</span></button>
        {/snippet}
      </StepTitle>

      <div class="grid-head">
        <div class="hints">
          <p class="hint"><Icon name="info" size={15} />{t('org.hint')}</p>
          <p class="hint desktop-only"><Icon name="zoomIn" size={15} />{t('org.marqueeHint')}</p>
        </div>
        <div class="grid-tools">
          {#if usedFiles.length > 1}
            <button class="btn btn-ghost btn-sm" onclick={() => commit(interleave(pages, usedFiles.map((f) => f.id)))} title={t('org.interleaveTitle')}>
              <Icon name="arrowsShuffle" size={16} />{t('org.interleave')}
            </button>
          {/if}
          {#if orderChanged}
            <button class="btn btn-ghost btn-sm" onclick={() => commit(originalOrder(pages, files.map((f) => f.id)))}>
              <Icon name="refresh" size={16} />{t('extract.resetOrder')}
            </button>
          {/if}
        </div>
      </div>

      {#if selected.size > 0}
        <div class="selbar" role="toolbar" aria-label={t('org.selectionTools')}>
          <span class="selcount">{selected.size === 1 ? t('org.selectedOne') : t('org.selectedCount', { n: selected.size })}</span>
          <button class="btn btn-sm" onclick={() => rotateKeys(new Set(selected), -90)} title={t('extract.rotateLeft')}>
            <Icon name="rotateLeft" size={16} /><span class="hide-sm">{t('extract.rotateLeft')}</span>
          </button>
          <button class="btn btn-sm" onclick={() => rotateKeys(new Set(selected), 90)} title={t('extract.rotateRight')}>
            <Icon name="rotateRight" size={16} /><span class="hide-sm">{t('extract.rotateRight')}</span>
          </button>
          <button class="btn btn-sm danger" onclick={deleteSelected} title={t('org.deleteTitle')}>
            <Icon name="trash" size={16} />{t('org.delete')}
          </button>
        </div>
      {/if}

      {#if pages.length === 0}
        <p class="msg msg-info empty"><Icon name="info" size={16} />{t('org.empty')}</p>
      {/if}

      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div class="zone" class:dragging={marquee !== null} bind:this={zone} onpointerdown={startMarquee}>
        <ul class="grid" use:sortable={{ onSort: (from, to) => commit(movePages(pages, from, to, selected)), filter: '.tools, .zoom' }}>
          {#each pages as p (p.key)}
            {@const info = fileOf(p)}
            {@const isSel = selected.has(p.key)}
            <li
              class="page"
              class:selected={isSel}
              class:hit={hits.has(p.key) && !marquee?.remove}
              class:hit-remove={hits.has(p.key) && marquee?.remove}
              data-key={p.key}
              style:--file={info.color}
            >
              <button
                type="button"
                class="select"
                aria-pressed={isSel}
                aria-label={t('org.selectPage', { n: p.index + 1, name: info.pdf.name })}
                onclick={(e) => toggle(p.key, e)}
                ondblclick={() => (previewKey = p.key)}
                onkeydown={(e) => {
                  if (e.key === ' ') {
                    e.preventDefault();
                    previewKey = p.key;
                  }
                }}
              >
                <Thumb fileId={p.fileId} index={p.index} width={150} rotation={p.rotate} aspect={info.pdf.firstAspect} />
                <span class="check" aria-hidden="true"><Icon name="check" size={13} stroke={3} /></span>
              </button>
              <button type="button" class="zoom" onclick={() => (previewKey = p.key)} aria-label={t('preview.open', { n: p.index + 1 })} title={t('preview.open', { n: p.index + 1 })}>
                <Icon name="zoomIn" size={16} />
              </button>
              <div class="tools">
                <button type="button" class="tool" onclick={() => rotateKeys(new Set([p.key]), -90)} aria-label="{t('extract.rotateLeft')} · {label(p)}" title={t('extract.rotateLeft')}>
                  <Icon name="rotateLeft" size={15} />
                </button>
                <span class="num" class:lettered={showLetters}>{label(p)}</span>
                <button type="button" class="tool" onclick={() => rotateKeys(new Set([p.key]), 90)} aria-label="{t('extract.rotateRight')} · {label(p)}" title={t('extract.rotateRight')}>
                  <Icon name="rotateRight" size={15} />
                </button>
              </div>
            </li>
          {/each}
        </ul>
        {#if marquee}
          <div class="marquee" class:remove={marquee.remove} style:left="{marquee.left}px" style:top="{marquee.top}px" style:width="{marquee.width}px" style:height="{marquee.height}px"></div>
        {/if}
      </div>
    </section>

    <PagePreview
      {order}
      current={previewKey}
      page={(k) => {
        const p = byKey.get(k)!;
        const info = fileOf(p);
        return { fileId: p.fileId, index: p.index, rotation: p.rotate, title: showLetters ? t('org.previewTitle', { n: p.index + 1, name: info.pdf.name }) : t('preview.title', { n: p.index + 1 }) };
      }}
      isSelected={(k) => selected.has(k)}
      ontoggle={togglePage}
      onnavigate={(k) => (previewKey = k)}
      onclose={closePreview}
    />

    <div class="actionbar-space"></div>
    <div class="actionbar">
      <div class="wrap actionbar-inner">
        <span class="num-badge" aria-hidden="true">3</span>
        <div class="status" aria-live="polite">
          {#if showValidation && blocker}
            <p class="msg msg-error"><Icon name="alert" size={16} />{blocker}</p>
          {:else if pages.length > 0}
            {#if selected.size > 0}
              <p class="msg msg-ok"><Icon name="circleCheck" size={16} />{t('org.totalSelected', { pages: pagesLabel(output.length) })}</p>
            {:else}
              <p class="msg msg-ok"><Icon name="circleCheck" size={16} />{t('org.totalAll', { pages: pagesLabel(output.length) })}</p>
            {/if}
            <p class="sub">{outputFiles === 1 ? t('org.fromOne') : t('org.fromMany', { n: outputFiles })} · {selected.size > 0 ? t('org.subSelected') : t('org.subAll')}</p>
          {:else}
            <p class="msg msg-info">{t('org.empty')}</p>
          {/if}
        </div>
        <button class="btn btn-primary btn-lg" onclick={create} aria-disabled={!!blocker || building}>
          <Icon name="sparkles" />
          {building ? t('save.working') : t('save.create')}
        </button>
      </div>
    </div>
  {/if}
</div>

<ResultDialog {result} onclose={() => (result = null)} onnew={newJob} />

<style>
  .org {
    position: relative;
    display: grid;
    gap: 14px;
  }
  .org.file-over::after {
    content: '';
    position: absolute;
    inset: -6px;
    border: 2px dashed var(--violet);
    border-radius: var(--r-xl);
    background: color-mix(in srgb, var(--violet) 6%, transparent);
    pointer-events: none;
    z-index: 6;
  }
  .section {
    padding: 20px;
  }
  @media (max-width: 560px) {
    .section {
      padding: 16px 14px;
    }
    .select {
      padding: 8px 8px 2px;
    }
    .tool {
      width: 26px;
    }
  }

  .files {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .file {
    display: flex;
    align-items: center;
    gap: 12px;
    padding: 8px 10px;
    border: 1px solid var(--line);
    border-radius: var(--r);
    background: var(--surface);
  }
  .letter {
    width: 32px;
    height: 32px;
    flex: none;
    display: grid;
    place-items: center;
    border-radius: var(--r);
    color: #fff;
    font-weight: 700;
    font-size: 15px;
  }
  .file-meta {
    flex: 1;
    min-width: 0;
  }
  .file-name {
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .file-sub {
    font-size: 13px;
    color: var(--ink-2);
  }
  .icon-btn {
    width: 34px;
    height: 34px;
    flex: none;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: var(--r-sm);
    background: none;
    color: var(--ink-3);
    cursor: pointer;
  }
  .icon-btn:hover {
    background: var(--danger-soft);
    color: var(--danger);
  }
  .add-row {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 8px 14px;
  }

  .grid-head {
    min-height: 51px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    flex-wrap: wrap;
    gap: 8px;
    padding-top: 16px;
    border-top: 1px solid var(--line);
    margin-bottom: 10px;
  }
  .hint {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 13px;
    color: var(--ink-2);
  }
  .hint :global(svg) {
    flex: none;
    color: var(--violet);
  }
  .grid-tools {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }
  .hints {
    display: grid;
    gap: 4px;
  }
  .desktop-only {
    display: none;
  }
  @media (hover: hover) and (pointer: fine) {
    .desktop-only {
      display: flex;
    }
  }

  .selbar {
    position: sticky;
    top: 64px;
    z-index: 7;
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 6px;
    padding: 8px 10px;
    margin-bottom: 12px;
    border: 1px solid var(--violet-line);
    border-radius: var(--r);
    background: color-mix(in srgb, var(--violet-soft) 92%, var(--surface));
    box-shadow: var(--shadow);
  }
  .selcount {
    font-size: 14px;
    font-weight: 600;
    color: var(--violet);
    margin-right: auto;
  }
  .danger {
    color: var(--danger);
  }
  .danger:hover {
    border-color: var(--danger);
    background: var(--danger-soft);
  }
  .empty {
    margin-bottom: 10px;
  }

  .zone {
    position: relative;
    margin: -10px;
    padding: 10px;
    min-height: 60px;
  }
  .zone.dragging {
    user-select: none;
    -webkit-user-select: none;
    cursor: crosshair;
  }
  .marquee {
    position: absolute;
    z-index: 5;
    border: 1.5px solid var(--violet);
    border-radius: 3px;
    background: color-mix(in srgb, var(--violet) 12%, transparent);
    pointer-events: none;
  }
  .marquee.remove {
    border-color: var(--danger);
    background: color-mix(in srgb, var(--danger) 10%, transparent);
  }
  .page.hit {
    box-shadow: 0 0 0 2px var(--violet);
  }
  .page.hit-remove {
    box-shadow: 0 0 0 2px var(--danger);
    opacity: 0.75;
  }
  .zoom {
    position: absolute;
    top: 6px;
    left: 6px;
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 1px solid var(--line);
    border-radius: 7px;
    background: color-mix(in srgb, var(--surface) 92%, transparent);
    color: var(--ink-2);
    cursor: zoom-in;
    opacity: 0;
    transition: opacity 0.15s;
  }
  .page:hover .zoom,
  .zoom:focus-visible {
    opacity: 1;
  }
  .zoom:hover {
    color: var(--violet);
    border-color: var(--violet);
  }
  @media (hover: none) {
    .zoom {
      opacity: 1;
      top: 4px;
      left: 4px;
      width: 26px;
      height: 26px;
    }
  }

  .grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(88px, 1fr));
    gap: 10px;
  }
  @media (min-width: 720px) {
    .grid {
      grid-template-columns: repeat(auto-fill, minmax(132px, 1fr));
      gap: 16px;
    }
  }
  .page {
    position: relative;
    border-radius: var(--r);
    border: 1.5px solid var(--violet-line);
    background: var(--surface);
    transition:
      border-color 0.15s,
      background 0.15s,
      box-shadow 0.15s;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
  }
  .page:hover {
    border-color: var(--line-strong);
  }
  .page.selected {
    border-color: var(--violet);
    background: var(--violet-soft);
  }
  .select {
    display: block;
    width: 100%;
    padding: 10px 10px 4px;
    border: 0;
    background: none;
    cursor: grab;
    border-radius: var(--r) var(--r) 0 0;
  }
  .check {
    position: absolute;
    top: -8px;
    right: -8px;
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    border-radius: 6px;
    background: var(--surface);
    border: 1.5px solid var(--violet-line);
    color: transparent;
    transition: all 0.15s;
  }
  .selected .check {
    background: var(--violet);
    border-color: var(--violet);
    color: #fff;
  }
  .tools {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 0 4px 4px;
  }
  .num {
    font-size: 12px;
    font-weight: 600;
    color: var(--ink-2);
    white-space: nowrap;
  }
  .num.lettered {
    padding: 1px 6px;
    border-radius: 4px;
    color: #fff;
    background: var(--file);
  }
  .selected .num:not(.lettered) {
    color: var(--violet);
  }
  .tool {
    width: 30px;
    height: 30px;
    display: grid;
    place-items: center;
    border: 0;
    border-radius: var(--r-sm);
    background: none;
    color: var(--ink-3);
    cursor: pointer;
  }
  .tool:hover {
    background: var(--surface-2);
    color: var(--ink);
  }
  .show-sm {
    display: none;
  }
  @media (max-width: 560px) {
    .hide-sm {
      display: none;
    }
    .show-sm {
      display: inline;
    }
  }
</style>
