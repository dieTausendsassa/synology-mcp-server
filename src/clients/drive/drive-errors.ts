/**
 * Drive "not found" handling shared by the Drive operations.
 *
 * DSM 7.3 answers SYNO.SynologyDrive.Files get for a missing path or ID with code 1003,
 * which the generic error mapping reports as SYNO_UNKNOWN_CODE; older builds use 408,
 * which already maps to NotFoundError.
 */

import { NotFoundError, SynologyMcpError } from '../../errors.js';

/** True when a Drive Files.get failure means the item does not exist. */
export function isDriveNotFound(err: unknown): boolean {
  return err instanceof NotFoundError || (err instanceof SynologyMcpError && err.synoCode === 1003);
}

/** Returns a NotFoundError for Drive's 1003, or the original error otherwise. */
export function toDriveNotFound(err: unknown, ref: string): unknown {
  return isDriveNotFound(err) && !(err instanceof NotFoundError)
    ? new NotFoundError(`Not found in Drive: ${ref}`, 1003)
    : err;
}
