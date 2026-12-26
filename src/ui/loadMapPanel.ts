/**
 * Aqua Retro-Futurism Load Map overlay panel backed by IndexedDB (mapStore.ts).
 * Lists saved maps with name & date; supports load, delete, export (.psxmap), and import.
 * Old saved maps (version < MAP_DATA_VERSION) automatically regenerate from coordinates,
 * sliders, and water edits before launching.
 */

import { downloadSquareArea } from '../data/areaLoader';
import {
  deleteMapFromDb,
  importMapFile,
  listSavedMaps,
  loadMapFromDb,
  saveMapToDb,
  triggerMapDownload,
} from '../storage/mapStore';
import { MAP_DATA_VERSION, type GeneratedMapData, type SavedMapMeta } from '../terrain/mapTypes';
import type { MapWorkerRequest, MapWorkerResponse } from '../terrain/mapWorker';
import { createAqButton, createAqTitleBar } from './aquaKit';

export interface LoadMapPanelCallbacks {
  onLoadMap: (data: GeneratedMapData, meta: SavedMapMeta) => void;
  onBack: () => void;
}

const DEFAULT_REGEN_ZOOM = 13;

export class LoadMapPanel {
  private readonly el: HTMLElement;
  private readonly listEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly fileInput: HTMLInputElement;
  private readonly cb: LoadMapPanelCallbacks;
  private readonly zoom: number;
  private confirmDeleteId: string | null = null;
  private busy = false;
  private open = false;

  constructor(parent: HTMLElement, cb: LoadMapPanelCallbacks, zoom = DEFAULT_REGEN_ZOOM) {
    this.cb = cb;
    this.zoom = zoom;

    this.el = document.createElement('div');
    this.el.className =
      'hidden aq-dialog-scrim pointer-events-auto fixed inset-0 z-40 flex items-center justify-center p-2 text-[12px] sm:p-4';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Load Map');
    this.el.addEventListener('keydown', (e) => {
      if (!this.open) return;
      if (e.code === 'Escape' && !this.busy) {
        e.preventDefault();
        e.stopPropagation();
        this.cb.onBack();
      }
    });

    const card = document.createElement('div');
    card.className = 'aq-window aq-enter flex max-h-[calc(100dvh-16px)] w-full max-w-2xl flex-col sm:max-h-[88vh]';

    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = '.psxmap,.json';
    this.fileInput.className = 'hidden';
    this.fileInput.addEventListener('change', () => {
      const f = this.fileInput.files?.[0];
      if (!f) return;
      void this.handleImport(f);
      this.fileInput.value = '';
    });

    const importBtn = createAqButton('Import File', {
      variant: 'silver',
      size: 'sm',
      icon: 'import',
      onClick: () => this.fileInput.click(),
    });

    const headerActions = document.createElement('div');
    headerActions.className = 'flex items-center gap-2';
    headerActions.append(this.fileInput, importBtn);

    card.appendChild(
      createAqTitleBar({
        title: 'Load Map',
        icon: 'folder',
        rightSlot: headerActions,
        onClose: () => {
          if (!this.busy) cb.onBack();
        },
        closeLabel: 'Close Load Map',
      }),
    );

    // Recessed scrollable list well
    const listWrap = document.createElement('div');
    listWrap.className = 'flex min-h-0 flex-1 flex-col p-2.5 sm:p-4';
    this.listEl = document.createElement('div');
    this.listEl.className =
      'aq-well aq-scroll flex min-h-[120px] flex-1 flex-col gap-2 overflow-y-auto p-2.5 sm:p-3';
    listWrap.appendChild(this.listEl);
    card.appendChild(listWrap);

    // Footer bar
    const footer = document.createElement('div');
    footer.className =
      'aq-pane-tint flex shrink-0 flex-wrap items-center justify-between gap-2 border-t aq-divider px-3 py-2 sm:px-4 sm:py-3';
    this.statusEl = document.createElement('span');
    this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
    this.statusEl.textContent = '';

    const backBtn = createAqButton('Back', {
      variant: 'aqua',
      size: 'sm',
      icon: 'arrowLeft',
      onClick: () => {
        if (!this.busy) cb.onBack();
      },
    });

    footer.append(this.statusEl, backBtn);
    card.appendChild(footer);

    this.el.appendChild(card);
    parent.appendChild(this.el);
  }

  private async regenerateOutdatedMap(
    oldData: GeneratedMapData,
    onStatus: (msg: string) => void,
  ): Promise<GeneratedMapData> {
    const p = {
      ...oldData.params,
      autoRivers: (oldData.version ?? 0) >= 9 ? Boolean(oldData.params.autoRivers) : false,
    };
    const downloaded = await downloadSquareArea(
      p.lat,
      p.lon,
      p.mapSizeKm,
      this.zoom,
      (_frac, stage) => onStatus(stage),
    );
    if (downloaded.usedFallbackDem && downloaded.demTiles.length === 0) {
      throw new Error('Could not download elevation data to regenerate this saved map.');
    }

    const worker = new Worker(new URL('../terrain/mapWorker.ts', import.meta.url), { type: 'module' });
    let reqId = 1;

    const callWorker = <T extends MapWorkerResponse>(
      msg: MapWorkerRequest,
      transfers: Transferable[],
      matchType: T['type'],
    ): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        const onMsg = (ev: MessageEvent<MapWorkerResponse>) => {
          const m = ev.data;
          if (m.id !== msg.id) return;
          if (m.type === 'progress') {
            onStatus(m.stage);
          } else if (m.type === 'error') {
            worker.removeEventListener('message', onMsg);
            reject(new Error(m.error));
          } else if (m.type === matchType) {
            worker.removeEventListener('message', onMsg);
            resolve(m as T);
          }
        };
        worker.addEventListener('message', onMsg);
        worker.postMessage(msg, transfers);
      });

    try {
      const initTransfers: Transferable[] = [];
      for (const e of downloaded.demTiles) initTransfers.push(e.tile.heights.buffer);
      for (const e of downloaded.coarseDemTiles) initTransfers.push(e.tile.heights.buffer);
      for (const e of downloaded.imageryTiles) initTransfers.push(e.image.data.buffer);

      await callWorker<Extract<MapWorkerResponse, { type: 'preview' }>>(
        {
          id: reqId++,
          type: 'initArea',
          zoom: downloaded.zoom,
          coarseZoom: downloaded.coarseZoom,
          coarseSpanM: downloaded.coarseSpanM,
          params: p,
          demTiles: downloaded.demTiles,
          coarseDemTiles: downloaded.coarseDemTiles,
          imageryTiles: downloaded.imageryTiles,
        },
        initTransfers,
        'preview',
      );

      const fullResp = await callWorker<Extract<MapWorkerResponse, { type: 'full' }>>(
        {
          id: reqId++,
          type: 'materializeFull',
          sliders: p,
          waterEdits: oldData.waterEdits ?? [],
          riverOverrides: oldData.riverOverrides ?? {},
        },
        [],
        'full',
      );

      return fullResp.data;
    } finally {
      worker.terminate();
    }
  }

  private async handleImport(file: File): Promise<void> {
    this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
    this.statusEl.textContent = `Importing ${file.name}...`;
    try {
      const meta = await importMapFile(file);
      const outdated = (meta.version ?? 3) < MAP_DATA_VERSION;
      this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
      this.statusEl.textContent = outdated
        ? `Imported "${meta.name}" (old format — will regenerate on load).`
        : `Imported "${meta.name}".`;
      await this.refresh();
    } catch (err) {
      this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
      this.statusEl.textContent = err instanceof Error ? err.message : 'Failed to import map file.';
    }
  }

  private async refresh(): Promise<void> {
    this.listEl.innerHTML = '';
    const loading = document.createElement('div');
    loading.className = 'aq-ink-muted py-8 text-center text-[11px] font-medium';
    loading.textContent = 'Loading saved maps...';
    this.listEl.appendChild(loading);

    const maps = await listSavedMaps();
    this.listEl.innerHTML = '';

    if (maps.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'aq-empty-dashed py-10 px-4 text-center text-[11px]';
      empty.textContent = 'No saved maps yet. Generate one from New Map or import a .psxmap file.';
      this.listEl.appendChild(empty);
      return;
    }

    for (const meta of maps) {
      const row = document.createElement('div');
      row.className = 'aq-card flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5';

      const info = document.createElement('div');
      info.className = 'flex min-w-0 flex-col gap-0.5';
      const nameEl = document.createElement('div');
      nameEl.className = 'aq-ink-strong truncate font-bold';
      const outdated = (meta.version ?? 3) < MAP_DATA_VERSION;
      nameEl.textContent = outdated ? `${meta.name} (v${meta.version ?? 3} → regenerate)` : meta.name;

      const dateStr = new Date(meta.createdAt).toLocaleString();
      const subEl = document.createElement('div');
      subEl.className = 'aq-readout aq-ink-muted text-[10px]';
      subEl.textContent = `${dateStr} · ${meta.params.mapSizeKm}×${meta.params.mapSizeKm} km · ${meta.params.lat.toFixed(4)}, ${meta.params.lon.toFixed(4)}`;
      info.append(nameEl, subEl);

      const actions = document.createElement('div');
      actions.className = 'flex shrink-0 items-center gap-1.5';

      const loadBtn = createAqButton(outdated ? 'Regenerate & Load' : 'Load', {
        variant: 'aqua',
        size: 'xs',
        icon: 'play',
        onClick: () => {
          if (this.busy) return;
          void (async () => {
            this.busy = true;
            try {
              this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
              this.statusEl.textContent = `Opening "${meta.name}"...`;
              const loaded = await loadMapFromDb(meta.id);
              if (!loaded) {
                this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
                this.statusEl.textContent = 'Failed to load map data from IndexedDB.';
                return;
              }
              if (loaded.needsRegenerate) {
                this.statusEl.textContent = `Upgrading "${meta.name}" to v${MAP_DATA_VERSION}...`;
                const regen = await this.regenerateOutdatedMap(loaded.data, (msg) => {
                  this.statusEl.textContent = `Upgrading "${meta.name}": ${msg}`;
                });
                const updatedMeta = await saveMapToDb(loaded.meta.name, regen, loaded.meta.id, MAP_DATA_VERSION);
                this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
                this.statusEl.textContent = `Upgraded "${meta.name}" to v${MAP_DATA_VERSION}.`;
                this.cb.onLoadMap(regen, updatedMeta);
                return;
              }
              this.cb.onLoadMap(loaded.data, loaded.meta);
            } catch (err) {
              this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
              this.statusEl.textContent =
                err instanceof Error ? `Regeneration failed: ${err.message}` : 'Failed to regenerate old saved map.';
            } finally {
              this.busy = false;
            }
          })();
        },
      });

      const exportBtn = createAqButton('Export', {
        variant: 'silver',
        size: 'xs',
        icon: 'export',
        onClick: () => {
          if (this.busy) return;
          void (async () => {
            this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
            this.statusEl.textContent = `Exporting "${meta.name}"...`;
            const loaded = await loadMapFromDb(meta.id);
            if (!loaded) {
              this.statusEl.className = 'aq-ink-err text-[11px] font-semibold';
              this.statusEl.textContent = 'Map data not found.';
              return;
            }
            triggerMapDownload(loaded.meta, loaded.data);
            this.statusEl.className = 'aq-ink-ok text-[11px] font-semibold';
            this.statusEl.textContent = `Exported "${meta.name}.psxmap".`;
          })();
        },
      });

      const isConfirming = this.confirmDeleteId === meta.id;
      const delBtn = createAqButton(isConfirming ? 'Confirm?' : 'Delete', {
        variant: isConfirming ? 'dangerSolid' : 'danger',
        size: 'xs',
        icon: isConfirming ? 'check' : 'trash',
        onClick: () => {
          if (this.busy) return;
          if (this.confirmDeleteId !== meta.id) {
            this.confirmDeleteId = meta.id;
            void this.refresh();
            return;
          }
          this.confirmDeleteId = null;
          void (async () => {
            await deleteMapFromDb(meta.id);
            this.statusEl.className = 'aq-ink-muted text-[11px] font-medium';
            this.statusEl.textContent = `Deleted "${meta.name}".`;
            await this.refresh();
          })();
        },
      });

      actions.append(loadBtn, exportBtn, delBtn);
      row.append(info, actions);
      this.listEl.appendChild(row);
    }
  }

  isOpen(): boolean {
    return this.open;
  }

  show(): void {
    this.open = true;
    this.confirmDeleteId = null;
    this.statusEl.textContent = '';
    this.el.classList.remove('hidden');
    void this.refresh();
  }

  hide(): void {
    this.open = false;
    this.confirmDeleteId = null;
    this.el.classList.add('hidden');
  }

  dispose(): void {
    this.el.remove();
  }
}
