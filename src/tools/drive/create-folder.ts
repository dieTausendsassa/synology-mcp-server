/**
 * MCP tool: drive_create_folder
 * Create a new folder in Synology Drive.
 */

import { z } from 'zod';
import type { ToolDefinition, ToolContext } from '../types.js';
import { toMcpError } from '../types.js';

const inputSchema = z.object({
  folder_path: z
    .string()
    .describe(
      "Parent folder: Drive path (e.g. '/mydrive/projects', '/team-folders/sales') or numeric Drive folder ID",
    ),
  name: z.string().describe('New folder name'),
  force_parent: z
    .boolean()
    .describe('Create missing parent folders (path only). If false, a missing parent is an error.')
    .default(false),
});

/** drive_create_folder tool definition */
export const createFolderTool: ToolDefinition<typeof inputSchema> = {
  name: 'drive_create_folder',
  description:
    'Create a new folder in Synology Drive, optionally creating parent folders. ' +
    'If a folder of that name already exists it is returned (already_existed=true) instead of a duplicate.',
  inputSchema,
  async handler(input: z.infer<typeof inputSchema>, ctx: ToolContext) {
    try {
      return await ctx.driveClient.createFolder(input);
    } catch (err) {
      return toMcpError(err);
    }
  },
};
