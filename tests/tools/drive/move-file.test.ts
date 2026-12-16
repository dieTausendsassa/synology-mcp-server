/**
 * Tests for the drive_move_file tool handler.
 * Validates confirmation guard and happy/error paths.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { allHandlers } from '../../mocks/synology-handlers.js';
import { createTestContext } from '../../mocks/test-client-factory.js';
import { createFakeDrive, moveFixtures } from '../../mocks/drive-files-fake.js';
import { moveFileTool } from '../../../src/tools/drive/move-file.js';
import type {
  McpConfirmationRequiredResponse,
  McpErrorResponse,
} from '../../../src/types/mcp-types.js';

const server = setupServer(...allHandlers);
beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('drive_move_file handler', () => {
  it('returns CONFIRMATION_REQUIRED when confirm=false', async () => {
    const ctx = createTestContext();
    const result = (await moveFileTool.handler(
      {
        path: '/mydrive/report.osheet',
        dest_folder_path: '/mydrive/dest',
        conflict_action: 'autorename',
        confirm: false,
      },
      ctx,
    )) as McpConfirmationRequiredResponse;
    expect(result.error).toBe(true);
    expect(result.code).toBe('CONFIRMATION_REQUIRED');
    expect(result.operation).toContain('/mydrive/report.osheet');
  });

  it('moves file when confirm=true', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const ctx = createTestContext();
    const result = (await moveFileTool.handler(
      {
        path: '/mydrive/report.osheet',
        dest_folder_path: '/team-folders/sales/reports',
        conflict_action: 'autorename',
        confirm: true,
      },
      ctx,
    )) as { success: boolean; new_path: string; dry_run: boolean; permanent_link: string };
    expect(result.success).toBe(true);
    expect(result.dry_run).toBe(false);
    expect(result.new_path).toBe('/team-folders/sales/reports/report.osheet');
    expect(result.permanent_link).toBe('office-doc-001');
  });

  it('returns McpErrorResponse when source not found', async () => {
    const ctx = createTestContext();
    const result = (await moveFileTool.handler(
      {
        path: '/mydrive/notfound',
        dest_folder_path: '/mydrive/dest',
        conflict_action: 'autorename',
        confirm: true,
      },
      ctx,
    )) as McpErrorResponse;
    expect(result.error).toBe(true);
    expect(result.code).toBe('NOT_FOUND');
  });
});
