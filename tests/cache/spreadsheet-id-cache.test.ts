import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DuplicateNameError,
  NameNotFoundError,
  SpreadsheetIdCache,
} from '../../src/cache/spreadsheet-id-cache.js';

describe('SpreadsheetIdCache.resolveByName', () => {
  let dir: string;
  let cache: SpreadsheetIdCache;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'syno-mcp-id-cache-'));
    cache = new SpreadsheetIdCache(path.join(dir, 'spreadsheet-ids.json'));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('throws NameNotFoundError when no entry has the name', async () => {
    await cache.register('Other', '/mydrive/Other.osheet', 'ID_OTHER', 'manual');

    await expect(cache.resolveByName('Missing')).rejects.toBeInstanceOf(NameNotFoundError);
    await expect(cache.resolveByName('Missing')).rejects.toMatchObject({ query: 'Missing' });
  });

  it('throws NameNotFoundError when the cache file does not exist yet', async () => {
    await expect(cache.resolveByName('Anything')).rejects.toBeInstanceOf(NameNotFoundError);
  });

  it('returns the ID of the only entry with the name', async () => {
    await cache.register('Solo', '/mydrive/Solo.osheet', 'ID_SOLO', 'create');

    await expect(cache.resolveByName('Solo')).resolves.toBe('ID_SOLO');
  });

  it('returns the only match even when the given path differs', async () => {
    // Existing behaviour: the path only disambiguates between duplicates.
    await cache.register('Solo', '/mydrive/Solo.osheet', 'ID_SOLO', 'manual');

    await expect(cache.resolveByName('Solo', '/mydrive/elsewhere/Solo.osheet')).resolves.toBe(
      'ID_SOLO',
    );
  });

  it('returns the duplicate whose path matches', async () => {
    await cache.register('Dup', '/mydrive/a/Dup.osheet', 'ID_A', 'manual');
    await cache.register('Dup', '/mydrive/b/Dup.osheet', 'ID_B', 'manual');

    await expect(cache.resolveByName('Dup', '/mydrive/a/Dup.osheet')).resolves.toBe('ID_A');
    await expect(cache.resolveByName('Dup', '/mydrive/b/Dup.osheet')).resolves.toBe('ID_B');
  });

  it('throws NameNotFoundError for duplicates when no path matches', async () => {
    await cache.register('Dup', '/mydrive/a/Dup.osheet', 'ID_A', 'manual');
    await cache.register('Dup', '/mydrive/b/Dup.osheet', 'ID_B', 'manual');

    const miss = cache.resolveByName('Dup', '/mydrive/c/Dup.osheet');
    await expect(miss).rejects.toBeInstanceOf(NameNotFoundError);
    await expect(miss).rejects.toMatchObject({ query: 'Dup @ /mydrive/c/Dup.osheet' });
  });

  it('throws DuplicateNameError listing every candidate when duplicates have no path', async () => {
    await cache.register('Dup', '/mydrive/a/Dup.osheet', 'ID_A', 'manual');
    await cache.register('Dup', null, 'ID_B', 'manual');

    const err = await cache.resolveByName('Dup').catch((e: unknown) => e);

    expect(err).toBeInstanceOf(DuplicateNameError);
    const dupErr = err as DuplicateNameError;
    expect(dupErr.candidates.map((c) => c.spreadsheetId)).toEqual(['ID_A', 'ID_B']);
    expect(dupErr.message).toContain('/mydrive/a/Dup.osheet, (no path)');
  });
});
