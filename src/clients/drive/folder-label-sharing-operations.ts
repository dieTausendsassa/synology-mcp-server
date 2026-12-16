/**
 * Drive folder, label, and sharing operations:
 * createFolder, move, delete, listLabels, addLabel, getSharingLink.
 */

import { sanitizePath } from '../../utils/path-guard.js';
import { NotFoundError, ValidationError } from '../../errors.js';
import { isDriveNotFound, toDriveNotFound } from './drive-errors.js';
import type { SynoDriveFile } from '../../types/synology-types.js';
import type { RequestOptions } from '../base-client.js';
import type {
  SynoDriveMoveResponse,
  SynoDriveTaskResponse,
  SynoDriveLabelListResponse,
  SynoDriveSharingResponse,
} from './raw-response-types.js';
import type {
  DriveFolderResult,
  DriveMoveResult,
  DriveDeleteResult,
  DriveLabel,
  DriveSharingLinkResult,
} from './drive-types.js';

type RequestFn = <T>(options: RequestOptions) => Promise<T>;

/** Options for createFolder */
export interface CreateFolderOpts {
  folder_path: string;
  name: string;
  force_parent: boolean;
}

/** Options for move */
export interface MoveOpts {
  path: string;
  dest_folder_path: string;
  new_name?: string | undefined;
  conflict_action: 'version' | 'autorename' | 'skip';
  /** Waiting on Drive's background move task (defaults: 20 checks, 500 ms apart). */
  poll?: MovePoll | undefined;
}

/** How long move() and deleteFile() wait for Drive's background task */
export interface MovePoll {
  attempts: number;
  intervalMs: number;
}

/** Options for deleteFile */
export interface DeleteOpts {
  path: string;
  permanent: boolean;
  /** Waiting on Drive's background delete task (defaults: 20 checks, 500 ms apart). */
  poll?: MovePoll | undefined;
}

/** Options for getSharingLink */
export interface SharingLinkOpts {
  path: string;
  permission: 'view' | 'edit' | 'download';
  password?: string | undefined;
  expire_days?: number | undefined;
}

const ENTRY_CGI = '/webapi/entry.cgi';
const FILES_API = 'SYNO.SynologyDrive.Files';
const DEFAULT_MOVE_POLL: MovePoll = { attempts: 20, intervalMs: 500 };

/** Drive entry as returned by Files.get (parent_id is present on DSM 7.3 but not typed upstream). */
type DriveEntry = SynoDriveFile & { parent_id?: string };

/** A Drive path, or a bare numeric file ID turned into Drive's `id:<n>` reference. */
function toDriveRef(p: string): string {
  const t = p.trim();
  return /^\d+$/.test(t) ? `id:${t}` : sanitizePath(t);
}

function joinDrivePath(folder: string, name: string): string {
  return `${folder.replace(/\/+$/, '')}/${name}`;
}

function parentPath(p: string): string {
  return p.replace(/\/+$/, '').replace(/\/[^/]*$/, '');
}

async function getEntry(request: RequestFn, ref: string): Promise<DriveEntry> {
  try {
    return await request<DriveEntry>({
      endpoint: ENTRY_CGI,
      params: { api: FILES_API, version: 2, method: 'get', path: ref },
    });
  } catch (err) {
    throw toDriveNotFound(err, ref);
  }
}

/** Files.get that resolves to null for a missing item; other failures still throw. */
async function findEntry(request: RequestFn, ref: string): Promise<DriveEntry | null> {
  try {
    return await getEntry(request, ref);
  } catch (err) {
    if (isDriveNotFound(err)) return null;
    throw err;
  }
}

/**
 * Files write methods (create, move, update, delete) read their arguments from a form body:
 * sent as query parameters, Drive rejects them with code 101 (invalid parameter).
 */
function postFiles<T>(
  request: RequestFn,
  method: string,
  args: Record<string, string>,
): Promise<T> {
  return request<T>({
    endpoint: ENTRY_CGI,
    method: 'POST',
    params: { api: FILES_API, version: 2, method },
    body: new URLSearchParams(args),
  });
}

/** Polls `check` until it returns a value, or gives up with null. */
async function waitFor<T>(check: () => Promise<T | null>, poll: MovePoll): Promise<T | null> {
  for (let i = 0; i < poll.attempts; i++) {
    const found = await check();
    if (found !== null) return found;
    if (i < poll.attempts - 1) await new Promise((r) => setTimeout(r, poll.intervalMs));
  }
  return null;
}

/**
 * Create a folder with Drive's Files.create (`path` = the new folder's full path, `type=folder`).
 * Drive creates missing parents on its own, so force_parent=false is enforced here; an existing
 * folder of the same name is returned as is instead of Drive adding a "(1)" copy.
 */
export async function createFolder(
  request: RequestFn,
  opts: CreateFolderOpts,
): Promise<DriveFolderResult> {
  const name = opts.name.trim();
  if (name === '' || name.includes('/')) {
    throw new ValidationError(
      'INVALID_NAME',
      `Folder name must be non-empty and contain no '/': '${opts.name}'`,
    );
  }
  const parentRef = toDriveRef(opts.folder_path);
  const parent = await findEntry(request, parentRef);
  if (parent === null && (!opts.force_parent || parentRef.startsWith('id:'))) {
    throw new NotFoundError(
      `Parent folder not found: ${opts.folder_path}${parentRef.startsWith('id:') ? '' : ' (set force_parent=true to create it)'}`,
    );
  }
  if (parent !== null && parent.type !== 'dir') {
    throw new ValidationError('INVALID_PARENT', `Parent is not a folder: ${parent.display_path}`);
  }
  const target = joinDrivePath(parent?.display_path ?? parentRef, name);
  const existing = await findEntry(request, target);
  if (existing !== null) {
    if (existing.type !== 'dir') {
      throw new ValidationError(
        'NAME_TAKEN',
        `A file named '${name}' already exists: ${existing.display_path}`,
      );
    }
    return {
      success: true,
      folder_id: existing.file_id,
      folder_path: existing.display_path,
      already_existed: true,
    };
  }
  const created = await postFiles<DriveEntry>(request, 'create', {
    path: target,
    type: 'folder',
    conflict_action: 'autorename',
  });
  return { success: true, folder_id: created.file_id, folder_path: created.display_path };
}

function moved(entry: DriveEntry, taskId: string | undefined, message?: string): DriveMoveResult {
  return {
    dry_run: false,
    success: true,
    completed: true,
    new_path: entry.display_path,
    file_id: entry.file_id,
    ...(entry.permanent_link !== undefined ? { permanent_link: entry.permanent_link } : {}),
    ...(taskId !== undefined ? { async_task_id: taskId } : {}),
    ...(message !== undefined ? { message } : {}),
  };
}

/**
 * Move a file/folder to another folder, optionally renaming it.
 *
 * Drive's Files.move takes `files` (JSON list of `id:<n>` references), `to_parent_folder`
 * and `conflict_action` in a POST form body, and runs as a background task. This resolves
 * both ends with Files.get, submits the move, then waits until the item is found at its
 * destination. A rename uses Files.update (`path`, `name`). Native Office documents keep
 * their permanent link (spreadsheet ID); the Drive file ID can change across shares.
 */
export async function move(request: RequestFn, opts: MoveOpts): Promise<DriveMoveResult> {
  const poll = opts.poll ?? DEFAULT_MOVE_POLL;
  const src = await getEntry(request, toDriveRef(opts.path));
  const dest = await getEntry(request, toDriveRef(opts.dest_folder_path));
  if (dest.type !== 'dir') {
    throw new ValidationError(
      'INVALID_DESTINATION',
      `Destination is not a folder: ${dest.display_path}`,
    );
  }
  const finalName = opts.new_name ?? src.name;
  const sameFolder =
    (src.parent_id !== undefined && src.parent_id === dest.file_id) ||
    parentPath(src.display_path) === dest.display_path.replace(/\/+$/, '');

  let entry: DriveEntry = src;
  let taskId: string | undefined;

  if (!sameFolder) {
    const clash = await findEntry(request, joinDrivePath(dest.display_path, src.name));
    if (clash !== null && opts.conflict_action === 'skip') {
      return {
        dry_run: false,
        success: false,
        skipped: true,
        new_path: src.display_path,
        file_id: src.file_id,
        message: `'${src.name}' already exists in ${dest.display_path}; nothing was moved (conflict_action=skip).`,
      };
    }

    const raw = await postFiles<SynoDriveMoveResponse>(request, 'move', {
      files: JSON.stringify([`id:${src.file_id}`]),
      to_parent_folder: `id:${dest.file_id}`,
      conflict_action: opts.conflict_action,
    });
    taskId = raw.async_task_id;

    if (clash !== null) {
      // Drive picks the final name (autorename) or adds a version, so only the source leaving can be confirmed.
      const left = await waitFor(
        async () => ((await findEntry(request, src.display_path)) === null ? true : null),
        poll,
      );
      return {
        dry_run: false,
        success: left === true,
        completed: left === true,
        new_path: null,
        ...(taskId !== undefined ? { async_task_id: taskId } : {}),
        message:
          `'${src.name}' already existed in ${dest.display_path}; Drive applied conflict_action=${opts.conflict_action}, ` +
          `so check the folder for the final name.${opts.new_name !== undefined ? ' new_name was not applied.' : ''}` +
          (left === true ? '' : ' The source was still in place when checking stopped.'),
      };
    }

    const arrived = await waitFor(
      () => findEntry(request, joinDrivePath(dest.display_path, src.name)),
      poll,
    );
    if (arrived === null) {
      return {
        dry_run: false,
        success: false,
        completed: false,
        new_path: null,
        ...(taskId !== undefined ? { async_task_id: taskId } : {}),
        message: `Drive accepted the move but '${src.name}' was not in ${dest.display_path} after ${(poll.attempts * poll.intervalMs) / 1000}s; check again before retrying.`,
      };
    }
    entry = arrived;
  }

  if (finalName === entry.name) {
    return moved(
      entry,
      taskId,
      sameFolder ? `Already in ${dest.display_path}; nothing to move.` : undefined,
    );
  }

  const nameTaken = await findEntry(request, joinDrivePath(dest.display_path, finalName));
  if (nameTaken !== null) {
    return {
      ...moved(entry, taskId),
      success: sameFolder ? false : true,
      message: `Not renamed: '${finalName}' already exists in ${dest.display_path}.`,
    };
  }
  await postFiles<unknown>(request, 'update', { path: `id:${entry.file_id}`, name: finalName });
  const renamed = await waitFor(
    () => findEntry(request, joinDrivePath(dest.display_path, finalName)),
    poll,
  );
  if (renamed === null) {
    return {
      ...moved(entry, taskId),
      success: false,
      message: `Rename to '${finalName}' was sent but not confirmed; check ${dest.display_path}.`,
    };
  }
  return moved(renamed, taskId);
}

/**
 * Delete a file or folder with Drive's Files.delete (`files` = JSON list of `id:<n>`, `permanent`).
 * Drive runs it as a background task; this waits until the item is gone from its path.
 * Drive roots (/mydrive, a team folder itself) are refused.
 */
export async function deleteFile(request: RequestFn, opts: DeleteOpts): Promise<DriveDeleteResult> {
  const poll = opts.poll ?? DEFAULT_MOVE_POLL;
  const entry = await getEntry(request, toDriveRef(opts.path));
  const segs = entry.display_path.split('/').filter((x) => x !== '');
  if (segs.length <= 1 || (segs[0] === 'team-folders' && segs.length <= 2)) {
    throw new ValidationError(
      'PROTECTED_PATH',
      `Refusing to delete a Drive root: ${entry.display_path}`,
    );
  }
  const raw = await postFiles<SynoDriveTaskResponse>(request, 'delete', {
    files: JSON.stringify([`id:${entry.file_id}`]),
    permanent: String(opts.permanent),
  });
  const gone = await waitFor(
    async () => ((await findEntry(request, entry.display_path)) === null ? true : null),
    poll,
  );
  return {
    success: gone === true,
    completed: gone === true,
    path: entry.display_path,
    file_id: entry.file_id,
    permanent: opts.permanent,
    ...(raw.async_task_id !== undefined ? { async_task_id: raw.async_task_id } : {}),
    ...(gone === true
      ? {}
      : {
          message: `Drive accepted the delete but ${entry.display_path} was still there after ${(poll.attempts * poll.intervalMs) / 1000}s; check again before retrying.`,
        }),
  };
}

/** List all label definitions in Drive. */
export async function listLabels(request: RequestFn): Promise<DriveLabel[]> {
  const raw = await request<SynoDriveLabelListResponse>({
    endpoint: '/webapi/entry.cgi',
    params: { api: 'SYNO.SynologyDrive.Files', version: 2, method: 'list_labels' },
  });
  return raw.labels;
}

/** Apply a label to a file or folder by name. */
export async function addLabel(
  request: RequestFn,
  opts: { path: string; label_name: string },
): Promise<{ success: boolean }> {
  await request<Record<string, never>>({
    endpoint: '/webapi/entry.cgi',
    method: 'POST',
    params: {
      api: 'SYNO.SynologyDrive.Files',
      version: 2,
      method: 'add_label',
      path: sanitizePath(opts.path),
      label_name: opts.label_name,
    },
  });
  return { success: true };
}

/** Generate or retrieve a sharing link for a file. */
export async function getSharingLink(
  request: RequestFn,
  opts: SharingLinkOpts,
): Promise<DriveSharingLinkResult> {
  const params: Record<string, string | number | boolean> = {
    api: 'SYNO.SynologyDrive.Sharing',
    version: 2,
    method: 'create',
    path: sanitizePath(opts.path),
    permission: opts.permission,
  };
  if (opts.password !== undefined) params['password'] = opts.password;
  if (opts.expire_days !== undefined) params['expire_days'] = opts.expire_days;

  const raw = await request<SynoDriveSharingResponse>({
    endpoint: '/webapi/entry.cgi',
    method: 'POST',
    params,
  });

  return {
    link: raw.link,
    permission: raw.permission,
    expires_at: raw.expire_time ? new Date(raw.expire_time * 1000).toISOString() : null,
  };
}
