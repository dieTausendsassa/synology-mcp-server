/**
 * MCP tool: spreadsheet_list
 * Lists all .osheet files accessible to the user by delegating to DriveClient.
 */

import { z } from 'zod';
import type { ToolDefinition, ToolContext } from '../types.js';
import { toMcpError } from '../types.js';
import type { DriveFile } from '../../clients/drive/drive-types.js';

const inputSchema = z.object({
  folder_path: z.string().default('/mydrive').describe('Drive folder to search in'),
  limit: z.number().int().min(1).max(200).default(50),
  offset: z.number().int().min(0).default(0),
});

/** spreadsheet_list tool definition — delegates to DriveClient.listFiles with *.osheet pattern */
export const spreadsheetListTool: ToolDefinition<typeof inputSchema> = {
  name: 'spreadsheet_list',
  description: 'List all Synology Spreadsheet (.osheet) files in a Drive folder.',
  inputSchema,
  async handler(input: z.infer<typeof inputSchema>, ctx: ToolContext) {
    try {
      // Some DSM versions ignore the file type and glob filters. Filter locally
      // and paginate the matching spreadsheets, rather than the unfiltered rows.
      const spreadsheets: DriveFile[] = [];
      let rawOffset = 0;
      for (;;) {
        const page = await ctx.driveClient.listFiles({
          folder_path: input.folder_path,
          limit: 1000,
          offset: rawOffset,
          sort_by: 'name',
          sort_direction: 'ASC',
          file_type: 'all',
        });
        spreadsheets.push(
          ...page.files.filter((f) => f.type === 'file' && f.extension.toLowerCase() === 'osheet'),
        );
        rawOffset += page.files.length;
        if (page.files.length === 0 || rawOffset >= page.total) break;
      }

      return {
        total: spreadsheets.length,
        files: spreadsheets.slice(input.offset, input.offset + input.limit).map((f) => ({
          file_id: f.spreadsheet_id ?? null,
          drive_file_id: f.id,
          name: f.name,
          path: f.path,
          modified: f.modified,
          owner: f.owner,
        })),
      };
    } catch (err) {
      return toMcpError(err);
    }
  },
};
