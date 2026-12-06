import {
  defaultRangeExtractor,
  observeWindowOffset,
  observeWindowRect,
  Virtualizer,
  type Range,
  windowScroll,
} from '@tanstack/virtual-core';
import { E } from '../../../../helpers/element';
import { Forkop } from '../../../types';

const GRID_CLASS = 'fkp_dashboard-page__virtual-outbounds';
const grids = new WeakMap<HTMLElement, VirtualOutbounds>();

// Measure whole grid rows: long server names can make every card in a row taller.
class VirtualOutbounds {
  readonly root = E('div', { class: GRID_CLASS });
  private columns = 1;
  private rows = new Map<number, HTMLElement>();
  private virtualizer?: Virtualizer<Window, HTMLElement>;
  private cleanup?: () => void;
  private observer?: ResizeObserver;
  private observedParent: HTMLElement | null = null;
  private frame?: number;
  private dataChanged = false;
  private pendingFocus?: { outboundIndex: number; label: string };

  constructor(
    private outbounds: Forkop.Outbound[],
    private renderOutbound: (outbound: Forkop.Outbound) => HTMLElement,
  ) {
    grids.set(this.root, this);
  }

  private schedule = () => {
    if (!this.virtualizer || this.frame !== undefined) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = undefined;
      this.refresh();
    });
  };

  private options() {
    // Capture these for stable keys while a refreshed subscription is being installed.
    const { columns, outbounds } = this;
    return {
      count: Math.ceil(outbounds.length / columns),
      getItemKey: (index: number) =>
        `${columns}:${outbounds[index * columns].code}`,
      scrollMargin: this.root.getBoundingClientRect().top + window.scrollY,
      // A fresh extractor also invalidates cached indexes after a data refresh.
      rangeExtractor: (range: Range) => {
        const indexes = defaultRangeExtractor(range);
        const focused =
          document.activeElement?.closest<HTMLElement>('[data-index]');
        const index = this.pendingFocus
          ? Math.floor(this.pendingFocus.outboundIndex / columns)
          : focused && this.root.contains(focused)
            ? Number(focused.dataset.index)
            : undefined;
        if (index !== undefined && !indexes.includes(index))
          indexes.push(index);
        return indexes.sort((left, right) => left - right);
      },
    };
  }

  mount() {
    if (!this.virtualizer) {
      this.columns = this.readColumns();
      this.virtualizer = new Virtualizer<Window, HTMLElement>({
        ...this.options(),
        getScrollElement: () => window,
        estimateSize: () => 96,
        initialOffset: window.scrollY,
        overscan: 5,
        gap: 8,
        observeElementRect: observeWindowRect,
        observeElementOffset: (instance, callback) =>
          observeWindowOffset(instance, (offset, scrolling) => {
            // Earlier sections may have moved this list since the last scroll.
            const scrollMargin = this.options().scrollMargin;
            instance.setOptions({ ...instance.options, scrollMargin });
            callback(offset, scrolling);
          }),
        scrollToFn: windowScroll,
        onChange: this.schedule,
      });
      this.cleanup = this.virtualizer._didMount();
      this.virtualizer._willUpdate();
      this.observer = new ResizeObserver(this.schedule);
    }
    // A data refresh moves this grid into the replacement section's body.
    if (this.observedParent !== this.root.parentElement) {
      this.observer!.disconnect();
      this.observer!.observe(this.root);
      this.observedParent = this.root.parentElement;
      // Metadata and the available width can change without a window resize.
      if (this.observedParent) this.observer!.observe(this.observedParent);
    }
    this.refresh();
  }

  private readColumns() {
    return Math.max(
      1,
      Number(
        getComputedStyle(this.root).getPropertyValue(
          '--dashboard-grid-columns',
        ),
      ) || 1,
    );
  }

  private refresh() {
    const virtualizer = this.virtualizer;
    if (!virtualizer || !this.root.isConnected) return;
    const columns = this.readColumns();
    const columnsChanged = columns !== this.columns;
    if (columnsChanged || this.dataChanged) {
      if (columnsChanged) {
        this.pendingFocus ??= this.captureFocus(this.outbounds);
      }
      this.columns = columns;
      if (columnsChanged) this.clearRows();
      virtualizer.setOptions({ ...virtualizer.options, ...this.options() });
      if (columnsChanged) virtualizer.measure();
      this.dataChanged = false;
    } else {
      const scrollMargin = this.options().scrollMargin;
      if (scrollMargin !== virtualizer.options.scrollMargin) {
        virtualizer.setOptions({ ...virtualizer.options, scrollMargin });
      }
    }

    const items = virtualizer.getVirtualItems();
    const visible = new Set(items.map((item) => item.index));
    for (const [index, row] of this.rows) {
      if (!visible.has(index)) {
        row.remove();
        this.rows.delete(index);
      }
    }
    // Give the browser the full scroll range before measuring the visible rows.
    this.root.style.height = `${virtualizer.getTotalSize()}px`;
    for (const item of items) {
      let row = this.rows.get(item.index);
      if (!row) {
        const start = item.index * this.columns;
        row = E(
          'div',
          {
            class: `${GRID_CLASS}__row`,
            'data-index': String(item.index),
          },
          this.outbounds
            .slice(start, start + this.columns)
            .map(this.renderOutbound),
        );
        this.rows.set(item.index, row);
        // Keep document order suitable for keyboard navigation.
        const next = [...this.rows.keys()]
          .filter((index) => index > item.index)
          .sort((a, b) => a - b)[0];
        this.root.insertBefore(row, this.rows.get(next) || null);
      }
      row.style.transform = `translateY(${item.start - virtualizer.options.scrollMargin}px)`;
      virtualizer.measureElement(row);
    }
    virtualizer.measureElement(null);
    if (this.pendingFocus) {
      const { outboundIndex, label } = this.pendingFocus;
      this.pendingFocus = undefined;
      const card = this.rows.get(Math.floor(outboundIndex / this.columns))
        ?.children[outboundIndex % this.columns];
      const button = Array.from(card?.querySelectorAll('button') || []).find(
        (button) => button.getAttribute('aria-label') === label,
      );
      if (button && !button.matches(':disabled')) {
        button.focus({ preventScroll: true });
      }
    }
  }

  private clearRows() {
    this.root.replaceChildren();
    this.rows.clear();
    this.virtualizer?.measureElement(null);
  }

  private captureFocus(outbounds: Forkop.Outbound[]) {
    const active = document.activeElement;
    const row = active?.closest<HTMLElement>('[data-index]');
    if (row && this.root.contains(row)) {
      const cardIndex = Array.from(row.children).findIndex((card) =>
        card.contains(active),
      );
      const outbound =
        this.outbounds[Number(row.dataset.index) * this.columns + cardIndex];
      const label = active?.getAttribute('aria-label');
      const outboundIndex = outbounds.findIndex(
        (candidate) => candidate.code === outbound?.code,
      );
      if (active?.tagName === 'BUTTON' && label && outboundIndex >= 0) {
        return { outboundIndex, label };
      }
    }
  }

  update(next: VirtualOutbounds) {
    this.pendingFocus = this.captureFocus(next.outbounds);
    this.outbounds = next.outbounds;
    this.renderOutbound = next.renderOutbound;
    this.clearRows();
    // Retain measured heights across polling, so scrolling through a long list stays put.
    // Apply options after the grid is back in the document, when its offset is known.
    this.dataChanged = true;
  }

  dispose() {
    this.pendingFocus = undefined;
    this.observer?.disconnect();
    this.observer = undefined;
    this.observedParent = null;
    this.cleanup?.();
    this.cleanup = undefined;
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    this.clearRows();
    this.virtualizer = undefined;
  }
}

export function renderVirtualOutbounds(
  outbounds: Forkop.Outbound[],
  renderOutbound: (outbound: Forkop.Outbound) => HTMLElement,
) {
  return new VirtualOutbounds(outbounds, renderOutbound).root;
}

export function reuseVirtualOutbounds(previous: ParentNode, next: ParentNode) {
  const oldRoot = previous.querySelector<HTMLElement>(`.${GRID_CLASS}`);
  const newRoot = next.querySelector<HTMLElement>(`.${GRID_CLASS}`);
  const oldGrid = oldRoot && grids.get(oldRoot);
  const newGrid = newRoot && grids.get(newRoot);
  if (oldGrid && newGrid) {
    oldGrid.update(newGrid);
    newRoot!.replaceWith(oldRoot!);
    grids.delete(newRoot!);
  }
}

export function mountVirtualOutbounds(root: ParentNode) {
  root
    .querySelectorAll<HTMLElement>(`.${GRID_CLASS}`)
    .forEach((node) => grids.get(node)?.mount());
}

export function disposeVirtualOutbounds(root: ParentNode) {
  root
    .querySelectorAll<HTMLElement>(`.${GRID_CLASS}`)
    .forEach((node) => grids.get(node)?.dispose());
}
