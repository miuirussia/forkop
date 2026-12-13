import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../services/geodata.service', () => ({
  getGeodataState: vi.fn(),
  getGeodataTags: vi.fn(),
}));
vi.mock('../../../../helpers/copyToClipboard', () => ({
  copyToClipboard: vi.fn(),
}));

import {
  getGeodataState,
  getGeodataTags,
} from '../../../services/geodata.service';
import { copyToClipboard } from '../../../../helpers/copyToClipboard';
import { showGeodataCatalog } from '../catalog';

class Node {
  value = '';
  disabled = false;
  isConnected = true;
  scrollTop = 0;
  textContent = '';
  listeners: Record<string, () => void> = {};
  constructor(
    public attrs: Record<string, unknown>,
    public children: Node[] = [],
  ) {}
  addEventListener(event: string, handler: () => void) {
    this.listeners[event] = handler;
  }
  replaceChildren(...children: Node[]) {
    this.children = children;
  }
  setAttribute(name: string, value: string) {
    this.attrs[name] = value;
  }
  get list() {
    return this.children[2];
  }
  get rows() {
    return this.list.children;
  }
  get controls() {
    return this.children[3].children;
  }
  get search() {
    return this.children[0].children[1];
  }
  get source() {
    return this.children[0].children[0];
  }
}

let content: Node;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubGlobal('document', { querySelector: () => null });
  vi.stubGlobal(
    'E',
    (tag: string, attrs: Record<string, unknown>, children: Node[]) => {
      const node = new Node(attrs ?? {}, children ?? []);
      if (tag === 'select') node.value = String(children[0].attrs.value);
      return node;
    },
  );
  vi.spyOn(ui, 'showModal').mockImplementation((_title, nodes) => {
    content = (Array.isArray(nodes) ? nodes[0] : nodes) as unknown as Node;
    return content as unknown as HTMLElement;
  });
  vi.spyOn(ui, 'hideModal').mockImplementation(() => undefined);
  vi.mocked(getGeodataState).mockResolvedValue({
    job: null,
    sources: ['sites', 'ips'].map((id) => ({
      id,
      kind: id === 'sites' ? 'geosite' : 'geoip',
      label: id,
      ready: true,
      error: '',
      size: 0,
      tag_count: 2,
      updated_at: 0,
      used_tags: [],
    })),
  });
  vi.mocked(getGeodataTags).mockImplementation(async (id, query, offset) => ({
    tags: (offset ? ['cn'] : ['google', 'telegram'])
      .filter((name) => name.includes(query ?? ''))
      .map((name) => ({ name, count: 10, reference: `dat:${id}:${name}` })),
    total: 201,
    offset: offset ?? 0,
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function click(node: Node) {
  (node.attrs.click as () => void)();
}

describe('Geodata catalog', () => {
  it('adds multiple tags without closing or resetting the list', async () => {
    const selected = ['dat:sites:google'];
    const select = vi.fn((reference: string) => selected.push(reference));
    await showGeodataCatalog(true, select, '', () => selected);
    expect(content.rows[0].children[2].attrs.disabled).toBe('');
    const button = content.rows[1].children[2];
    expect(button.attrs.disabled).toBeNull();
    content.list.scrollTop = 120;
    click(button);
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Selected');
    expect(button.attrs['aria-label']).toBe('Selected: telegram');
    expect(content.list.scrollTop).toBe(120);
    expect(getGeodataTags).toHaveBeenCalledTimes(1);
    expect(ui.hideModal).not.toHaveBeenCalled();
    click(button);
    expect(select).toHaveBeenCalledOnce();

    content.controls[1].listeners.click();
    await vi.advanceTimersByTimeAsync(0);
    click(content.rows[0].children[2]);
    expect(selected).toEqual([
      'dat:sites:google',
      'dat:sites:telegram',
      'dat:sites:cn',
    ]);
    content.controls[0].listeners.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(content.rows[1].children[2].attrs.disabled).toBe('');
    content.search.value = 'telegram';
    content.search.listeners.input();
    await vi.advanceTimersByTimeAsync(250);
    expect(content.rows).toHaveLength(1);
    expect(content.rows[0].children[2].children).toEqual(['Selected']);
    content.source.value = 'ips';
    content.source.listeners.change();
    await vi.advanceTimersByTimeAsync(0);
    expect(content.rows[0].children[2].attrs.disabled).toBeNull();
    click(content.rows[0].children[2]);
    expect(selected[selected.length - 1]).toBe('dat:ips:telegram');
    expect(ui.hideModal).not.toHaveBeenCalled();
    click(content.controls[2]);
    expect(ui.hideModal).toHaveBeenCalledOnce();
  });

  it('continues to copy references when opened without a selection callback', async () => {
    await showGeodataCatalog(true, undefined, 'ips');
    const button = content.rows[0].children[2];
    expect(button.children).toEqual(['Copy reference']);
    click(button);
    click(button);
    expect(copyToClipboard).toHaveBeenCalledWith('dat:ips:google');
    expect(copyToClipboard).toHaveBeenCalledTimes(2);
    expect(button.disabled).toBe(false);
    expect(ui.hideModal).not.toHaveBeenCalled();
  });
});
