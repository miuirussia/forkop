import { describe, expect, it } from 'vitest';
import { validTarget, validServerName, validHttpHost } from '../tools';

describe('Desync probe targets', () => {
  it.each([
    'https://example.org/#fragment',
    'https://example.org/#',
    'http:example.org',
    'HTTP://example.org/',
    'https://user:password@example.org/',
    'https://example.org:99999/',
  ])('rejects HTTP input the backend cannot probe: %s', (target) => {
    expect(validTarget(target, 'http')).toBe(false);
  });

  it.each([
    'http://example.org',
    'https://example.org/path?test=1',
    'https://example.org/%23fragment',
    'http://[2001:db8::1]:8080/test',
  ])('accepts an explicit HTTP(S) URL: %s', (target) => {
    expect(validTarget(target, 'http')).toBe(true);
  });

  it.each(['example.org', '192.0.2.1', '', '2001:db8::1'])(
    'accepts a server name or IP: %s',
    (name) => expect(validServerName(name)).toBe(true),
  );
  it.each([
    'a\nb',
    'a\0b',
    'a\x7fb',
    'a/b',
    'a\\',
    'user@host',
    'a?b',
    'a#b',
    'a'.repeat(254),
  ])('rejects invalid server names: %s', (name) =>
    expect(validServerName(name)).toBe(false),
  );
  it.each([
    'example.org',
    'Example.org:80',
    'example.org:8443',
    '[2001:db8::1]:443',
    '',
  ])('accepts an HTTP Host override: %s', (host) =>
    expect(validHttpHost(host)).toBe(true),
  );
  it.each([
    'a/b',
    'user@host',
    'example.org:99999',
    'example.org:0',
    'a\\',
    'a\nb',
  ])('rejects invalid HTTP Host overrides: %s', (host) =>
    expect(validHttpHost(host)).toBe(false),
  );
});
