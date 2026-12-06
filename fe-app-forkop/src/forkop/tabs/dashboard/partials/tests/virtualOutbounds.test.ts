import { afterEach, expect, it, vi } from 'vitest';
import type { Forkop } from '../../../../types';
import {
  renderVirtualOutbounds,
  reuseVirtualOutbounds,
  mountVirtualOutbounds,
  disposeVirtualOutbounds,
} from '../virtualOutbounds';

// Model browser focus loss when a focused subtree is removed. Virtualizer geometry
// is fixed so the regression can exercise an offscreen row without a browser.
let active: NodeFixture | null = null;
let viewport = 0;
class NodeFixture {
  children: NodeFixture[] = [];
  parentElement: NodeFixture | null = null;
  style = {};
  dataset: Record<string, string>;
  isConnected = true;
  tagName: string;
  constructor(
    tag: string,
    private attrs: Record<string, string> = {},
  ) {
    this.tagName = tag.toUpperCase();
    this.dataset = { index: attrs['data-index'] };
  }
  contains(node: NodeFixture | null): boolean {
    return this === node || this.children.some((child) => child.contains(node));
  }
  closest(): NodeFixture | null {
    return this.attrs['data-index'] !== undefined
      ? this
      : this.parentElement?.closest() || null;
  }
  querySelectorAll(selector: string): NodeFixture[] {
    return this.children.flatMap((child) => [
      ...((
        selector === 'button'
          ? child.tagName === 'BUTTON'
          : child.attrs.class === selector.slice(1)
      )
        ? [child]
        : []),
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector: string) {
    return this.querySelectorAll(selector)[0];
  }
  getAttribute(name: string) {
    return this.attrs[name] ?? null;
  }
  getBoundingClientRect() {
    return { top: -viewport * 104 };
  }
  matches() {
    return this.attrs.disabled !== undefined;
  }
  focus(options: FocusOptions) {
    if (this.matches()) return;
    // eslint-disable-next-line @typescript-eslint/no-this-alias -- Browser activeElement model.
    active = this;
    if (!options.preventScroll) window.scrollY = 0;
  }
  remove() {
    if (this.contains(active)) active = null;
    if (this.parentElement)
      this.parentElement.children = this.parentElement.children.filter(
        (child) => child !== this,
      );
    this.parentElement = null;
  }
  insertBefore(child: NodeFixture, next: NodeFixture | null) {
    child.remove();
    child.parentElement = this;
    const index = next ? this.children.indexOf(next) : this.children.length;
    this.children.splice(index, 0, child);
  }
  replaceChildren(...children: NodeFixture[]) {
    [...this.children].forEach((child) => child.remove());
    children.forEach((child) => this.insertBefore(child, null));
  }
  replaceWith(node: NodeFixture) {
    this.parentElement!.insertBefore(node, this);
    this.remove();
  }
}

vi.mock('@tanstack/virtual-core', () => ({
  observeWindowRect: vi.fn(),
  observeWindowOffset: vi.fn(),
  windowScroll: vi.fn(),
  defaultRangeExtractor: () => [viewport, viewport + 1],
  Virtualizer: class {
    constructor(
      public options: {
        count: number;
        rangeExtractor: (range: object) => number[];
      },
    ) {}
    setOptions(options: {
      count: number;
      rangeExtractor: (range: object) => number[];
    }) {
      this.options = options;
    }
    _didMount() {
      return () => {};
    }
    _willUpdate() {}
    measureElement() {}
    measure() {}
    getTotalSize() {
      return this.options.count * 104;
    }
    getVirtualItems() {
      return this.options
        .rangeExtractor({})
        .map((index: number) => ({ index, start: index * 104 }));
    }
  },
}));

afterEach(() => vi.unstubAllGlobals());

it('restores the same server button after polling/action refreshes, including a reordered offscreen row', () => {
  active = null;
  viewport = 0;
  vi.stubGlobal('document', {
    get activeElement() {
      return active;
    },
  });
  vi.stubGlobal('window', { scrollY: 0 });
  let columns = 2;
  vi.stubGlobal('getComputedStyle', () => ({
    getPropertyValue: () => String(columns),
  }));
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    'E',
    (
      tag: string,
      attrs: Record<string, string>,
      children: NodeFixture[] = [],
    ) => {
      const node = new NodeFixture(tag, attrs);
      node.replaceChildren(...children);
      return node;
    },
  );
  let outbounds = Array.from({ length: 10000 }, (_, index) => ({
    code: `server/${index}`,
  })) as Forkop.Outbound[];
  let copy = true;
  let disabled = false;
  const render = (outbound: Forkop.Outbound) => {
    const card = new NodeFixture('div', { code: outbound.code });
    card.replaceChildren(
      ...(copy ? [new NodeFixture('button', { 'aria-label': 'Copy' })] : []),
      new NodeFixture('button', {
        'aria-label': 'Latency',
        ...(disabled ? { disabled: '' } : {}),
      }),
    );
    return card as unknown as HTMLElement;
  };
  const section = () => {
    const node = new NodeFixture('section');
    node.replaceChildren(
      renderVirtualOutbounds(outbounds, render) as unknown as NodeFixture,
    );
    return node;
  };
  const host = new NodeFixture('main');
  let current = section();
  host.replaceChildren(current);
  const mount = () => mountVirtualOutbounds(host as unknown as ParentNode);
  const refresh = (nextColumns = columns) => {
    const next = section();
    reuseVirtualOutbounds(
      current as unknown as ParentNode,
      next as unknown as ParentNode,
    );
    host.replaceChildren(next);
    current = next;
    columns = nextColumns;
    mount();
  };
  const focus = (label: string) =>
    current
      .querySelectorAll('button')
      .find((button) => button.getAttribute('aria-label') === label)!
      .focus({ preventScroll: true });
  const check = () => {
    expect((active as NodeFixture | null)?.getAttribute('aria-label')).toBe(
      'Latency',
    );
    expect(
      (active as NodeFixture | null)?.parentElement?.getAttribute('code'),
    ).toBe('server/1');
    expect(window.scrollY).toBe(10400);
    expect(current.children[0].children.length).toBeLessThanOrEqual(3);
  };
  mount();
  // Focus the second card in a multi-column row.
  current.querySelectorAll('button')[3].focus({ preventScroll: true });
  outbounds = outbounds.map((outbound) => ({ ...outbound, latency: 42 }));
  refresh();
  expect(
    (active as NodeFixture | null)?.parentElement?.getAttribute('code'),
  ).toBe('server/1');
  expect((active as NodeFixture | null)?.getAttribute('aria-label')).toBe(
    'Latency',
  );
  expect(window.scrollY).toBe(0);
  viewport = 100;
  window.scrollY = 10400;
  mount();
  refresh();
  check();
  outbounds = [...outbounds].reverse();
  refresh();
  check();
  for (const nextColumns of [1, 4, 2]) {
    columns = nextColumns;
    mount();
    check();
  }
  // A data refresh can already have captured focus when the columns change.
  refresh(4);
  check();
  copy = false; // An unrelated action/control change must not change button identity.
  refresh();
  check();
  disabled = true;
  refresh();
  expect(active).toBeNull();
  disabled = false;
  copy = true;
  refresh();
  focus('Copy');
  copy = false;
  refresh();
  expect(active).toBeNull();
  focus('Latency');
  const code = active!.parentElement!.getAttribute('code');
  outbounds = outbounds.filter((outbound) => outbound.code !== code);
  refresh();
  expect(active).toBeNull();
  expect(window.scrollY).toBe(10400);
  disposeVirtualOutbounds(host as unknown as ParentNode);
});
