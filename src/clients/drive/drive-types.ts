/**
 * Exported MCP output shapes for all Drive operations.
 * These are the flat, normalized types returned to MCP tool handlers.
 * Per spec §7.1.
 */

/** Normalized Drive file entry for MCP consumers */
export interface DriveFile {
  id: string;
  /** Identifier accepted by the Spreadsheet API for native .osheet files. */
  spreadsheet_id?: string;
  name: string;
  path: string;
  type: 'file' | 'dir';
  /** Size in bytes; 0 for directories */
  size: number;
  modified: string; // ISO 8601
  created: string; // ISO 8601
  owner: string;
  /** File extension without leading dot, e.g. "osheet" */
  extension: string;
  is_shared: boolean;
}

/** Detailed file info including real path, ACL, and labels */
export interface DriveFileInfo extends DriveFile {
  real_path: string;
  perm: {
    acl: { append: boolean; del: boolean; exec: boolean; read: boolean; write: boolean };
    is_owner: boolean;
  };
  labels: string[];
}

/** Paginated file list result */
export interface DriveFileList {
  total: number;
  offset: number;
  files: DriveFile[];
}

/** Result of a file upload */
export interface DriveUploadResult {
  success: boolean;
  file_id: string;
  file_path: string;
  file_name: string;
}

/** Result of a file download — raw buffer plus metadata */
export interface DriveDownloadResult {
  buffer: Buffer;
  filename: string;
  mimeType: string;
}

/** Result of folder creation */
export interface DriveFolderResult {
  success: boolean;
  folder_id: string;
  folder_path: string;
  /** True when a folder of that name already existed and was returned instead of created. */
  already_existed?: boolean;
}

/** Result of a delete */
export interface DriveDeleteResult {
  /** True once the item was gone from its path (Drive deletes run as background tasks). */
  success: boolean;
  completed: boolean;
  path: string;
  file_id: string;
  permanent: boolean;
  async_task_id?: string;
  message?: string;
}

/** Result of a move or rename operation */
export interface DriveMoveResult {
  dry_run: boolean;
  success: boolean;
  /** Full Drive path after the move; null when it could not be confirmed. */
  new_path: string | null;
  /** True once the file was found at its destination (Drive moves run as background tasks). */
  completed?: boolean;
  /** True when nothing was moved because the name already exists and conflict_action is "skip". */
  skipped?: boolean;
  /** Drive file ID after the move (it can change when a file moves between My Drive and a team folder). */
  file_id?: string;
  /** Native Office ID (spreadsheet ID); unchanged by a move. */
  permanent_link?: string;
  /** Drive's background task ID for the move. */
  async_task_id?: string;
  /** What happened when the result needs a word of explanation. */
  message?: string;
}

/** Label definition as returned by list_labels */
export interface DriveLabel {
  id: string;
  name: string;
  color: 'gray' | 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple';
}

/** Sharing link result */
export interface DriveSharingLinkResult {
  link: string;
  permission: string;
  expires_at: string | null;
}
