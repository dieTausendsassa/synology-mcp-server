/**
 * Tests for spreadsheet_list tool.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { allHandlers } from '../../mocks/synology-handlers.js';
import { createTestContext } from '../../mocks/test-client-factory.js';
import { spreadsheetListTool } from '../../../src/tools/spreadsheet/list.js';

const server = setupServer(...allHandlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('spreadsheet_list', () => {
  it('returns total and mapped files array', async () => {
    const ctx = createTestContext();
    const result = (await spreadsheetListTool.handler(
      { folder_path: '/mydrive', limit: 50, offset: 0 },
      ctx,
    )) as { total: number; files: unknown[] };

    expect(result.total).toBe(1);
    expect(Array.isArray(result.files)).toBe(true);
    // The NAS may ignore filters and return folders alongside spreadsheets.
    const first = result.files[0] as Record<string, unknown>;
    expect(first['file_id']).toBe('office-doc-001');
    expect(first['drive_file_id']).toBe('file-001');
    expect(first['name']).toBeDefined();
    expect(first['path']).toBeDefined();
  });

  it('applies spreadsheet pagination after filtering every raw Drive page', async () => {
    const ctx = createTestContext();
    const makeFile = (name: string, id: string, objectId?: string) => ({
      file_id: id,
      name,
      path: '/' + name,
      display_path: '/mydrive/' + name,
      type: name === 'folder.osheet' ? 'dir' : 'file',
      size: 1,
      ...(objectId ? { permanent_link: objectId } : {}),
    });
    const rawFiles = [
      makeFile('folder.osheet', 'dir-1'),
      makeFile('a.osheet', 'drive-a', 'office-a'),
      makeFile('notes.txt', 'text-1'),
      makeFile('b.osheet', 'drive-b', 'office-b'),
    ];
    server.use(
      http.get('http://nas.local:5000/webapi/entry.cgi', ({ request }) => {
        const offset = Number(new URL(request.url).searchParams.get('offset') ?? '0');
        return HttpResponse.json({
          success: true,
          data: { total: 4, items: rawFiles.slice(offset, offset + 2) },
        });
      }),
    );
    const result = await spreadsheetListTool.handler(
      { folder_path: '/mydrive', limit: 1, offset: 1 },
      ctx,
    );
    expect(result).toMatchObject({
      total: 2,
      files: [{ file_id: 'office-b', drive_file_id: 'drive-b', name: 'b.osheet' }],
    });
  });
});
