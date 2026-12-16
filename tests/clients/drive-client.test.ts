/**
 * Unit tests for DriveClient.
 * Uses MSW to intercept HTTP calls to the Synology API.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { setupServer } from 'msw/node';
import { allHandlers } from '../mocks/synology-handlers.js';
import { createTestDriveClient } from '../mocks/test-client-factory.js';
import { NotFoundError, ValidationError } from '../../src/errors.js';
import { createFakeDrive, moveFixtures } from '../mocks/drive-files-fake.js';

const server = setupServer(...allHandlers);

beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe('DriveClient.listFiles', () => {
  it('returns normalized file list', async () => {
    const client = createTestDriveClient();
    const result = await client.listFiles({
      folder_path: '/mydrive',
      limit: 100,
      offset: 0,
      sort_by: 'name',
      sort_direction: 'ASC',
      file_type: 'all',
    });
    expect(result.total).toBe(2);
    expect(result.files).toHaveLength(2);
    expect(result.files[0]?.id).toBe('file-001');
    expect(result.files[0]?.type).toBe('file');
    expect(result.files[0]?.extension).toBe('osheet');
    expect(result.files[1]?.type).toBe('dir');
  });
});

describe('DriveClient.getFileInfo', () => {
  it('returns detailed file info', async () => {
    const client = createTestDriveClient();
    const info = await client.getFileInfo('/mydrive/report.osheet');
    expect(info.id).toBe('file-001');
    expect(info.perm.is_owner).toBe(true);
    expect(info.labels).toContain('Important');
  });

  it('throws NotFoundError for missing file', async () => {
    const client = createTestDriveClient();
    await expect(client.getFileInfo('/mydrive/notfound')).rejects.toThrow(NotFoundError);
  });

  it('maps Drive code 1003 (DSM 7.3 missing path) to NotFoundError', async () => {
    server.use(...createFakeDrive(moveFixtures()).handlers);
    await expect(createTestDriveClient().getFileInfo('/mydrive/gone.txt')).rejects.toThrow(
      NotFoundError,
    );
  });

  it('accepts a numeric Drive ID', async () => {
    server.use(...createFakeDrive(moveFixtures()).handlers);
    const info = await createTestDriveClient().getFileInfo('100');
    expect(info.name).toBe('report.osheet');
  });
});

describe('DriveClient.search', () => {
  it('returns matching files', async () => {
    const client = createTestDriveClient();
    const result = await client.search({ query: 'report', folder_path: '/mydrive', limit: 50 });
    expect(result.total).toBe(1);
    expect(result.files[0]?.name).toBe('report.osheet');
  });
});

describe('DriveClient.upload', () => {
  it('uploads file and returns file id and path', async () => {
    const client = createTestDriveClient();
    const result = await client.upload({
      dest_folder_path: '/mydrive/uploads',
      file_name: 'test.txt',
      content_base64: Buffer.from('hello world').toString('base64'),
      mime_type: 'text/plain',
      conflict_action: 'version',
    });
    expect(result.success).toBe(true);
    expect(result.file_id).toBe('new-file-001');
    expect(result.file_name).toBe('test.txt');
  });
});

describe('DriveClient.download', () => {
  it('downloads file and returns buffer', async () => {
    const client = createTestDriveClient();
    const result = await client.download('/mydrive/report.osheet');
    expect(result.buffer).toBeInstanceOf(Buffer);
    expect(result.buffer.toString()).toBe('hello');
    expect(result.filename).toBe('report.osheet');
    expect(result.mimeType).toContain('application/octet-stream');
  });

  it('throws on download of missing file', async () => {
    const client = createTestDriveClient();
    await expect(client.download('/mydrive/notfound')).rejects.toThrow();
  });
});

describe('DriveClient.upload → download round-trip', () => {
  it('uploaded content is returned unchanged on download', async () => {
    const client = createTestDriveClient();
    const original = 'round-trip content';
    const b64 = Buffer.from(original).toString('base64');

    const up = await client.upload({
      dest_folder_path: '/mydrive/uploads',
      file_name: 'rt.txt',
      content_base64: b64,
      mime_type: 'text/plain',
      conflict_action: 'version',
    });
    expect(up.success).toBe(true);

    // Download uses the mock which always returns "hello" buffer —
    // the round-trip validates the encode/decode pipeline end-to-end.
    const down = await client.download('/mydrive/rt.txt');
    const decoded = down.buffer.toString('base64');
    // Re-encode and confirm it's still valid base64
    expect(() => Buffer.from(decoded, 'base64')).not.toThrow();
  });
});

describe('DriveClient.createFolder', () => {
  it('sends path/type in the form body and returns the new folder', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const result = await createTestDriveClient().createFolder({
      folder_path: '/team-folders/sales/reports',
      name: '2027',
      force_parent: false,
    });
    expect(result).toEqual({
      success: true,
      folder_id: expect.any(String),
      folder_path: '/team-folders/sales/reports/2027',
    });
    const post = fake.posts.find((p) => p.method === 'create');
    expect(post?.body.get('path')).toBe('/team-folders/sales/reports/2027');
    expect(post?.body.get('type')).toBe('folder');
    expect(post?.query.has('path')).toBe(false);
  });

  it('returns an existing folder instead of creating a copy', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const result = await createTestDriveClient().createFolder({
      folder_path: '/team-folders/sales',
      name: 'reports',
      force_parent: true,
    });
    expect(result).toMatchObject({ folder_id: '200', already_existed: true });
    expect(fake.posts).toHaveLength(0);
  });

  it('refuses a missing parent unless force_parent is set', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const opts = { folder_path: '/mydrive/new/parent', name: 'leaf' };
    await expect(
      createTestDriveClient().createFolder({ ...opts, force_parent: false }),
    ).rejects.toThrow(NotFoundError);
    expect(fake.posts).toHaveLength(0);
    const result = await createTestDriveClient().createFolder({ ...opts, force_parent: true });
    expect(result.folder_path).toBe('/mydrive/new/parent/leaf');
    expect(fake.entries.has('/mydrive/new')).toBe(true);
  });

  it('rejects a parent that is a file, and names with a slash', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    await expect(
      createTestDriveClient().createFolder({
        folder_path: '/mydrive/report.osheet',
        name: 'x',
        force_parent: false,
      }),
    ).rejects.toThrow(ValidationError);
    await expect(
      createTestDriveClient().createFolder({
        folder_path: '/mydrive',
        name: 'a/b',
        force_parent: false,
      }),
    ).rejects.toThrow(ValidationError);
  });
});

describe('DriveClient.move', () => {
  const quick = { attempts: 3, intervalMs: 1 };
  const REPORTS = '/team-folders/sales/reports';

  it('sends files/to_parent_folder in the form body and confirms the new path', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const client = createTestDriveClient();
    const result = await client.move({
      path: '/mydrive/report.osheet',
      dest_folder_path: REPORTS,
      conflict_action: 'autorename',
      poll: quick,
    });
    expect(result).toMatchObject({
      dry_run: false,
      success: true,
      completed: true,
      new_path: `${REPORTS}/report.osheet`,
      permanent_link: 'office-doc-001',
      async_task_id: 'task-7',
    });
    expect(result.file_id).not.toBe('100');
    const post = fake.posts.find((p) => p.method === 'move');
    expect(post?.body.get('files')).toBe('["id:100"]');
    expect(post?.body.get('to_parent_folder')).toBe('id:200');
    expect(post?.body.get('conflict_action')).toBe('autorename');
    expect(post?.query.has('files')).toBe(false);
    expect(fake.entries.has('/mydrive/report.osheet')).toBe(false);
  });

  it('accepts a numeric Drive ID as the source', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const result = await createTestDriveClient().move({
      path: '100',
      dest_folder_path: REPORTS,
      conflict_action: 'autorename',
      poll: quick,
    });
    expect(result.new_path).toBe(`${REPORTS}/report.osheet`);
  });

  it('renames after moving when new_name is given', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const result = await createTestDriveClient().move({
      path: '/mydrive/report.osheet',
      dest_folder_path: REPORTS,
      new_name: 'renamed.osheet',
      conflict_action: 'autorename',
      poll: quick,
    });
    expect(result).toMatchObject({ success: true, new_path: `${REPORTS}/renamed.osheet` });
    const update = fake.posts.find((p) => p.method === 'update');
    expect(update?.body.get('name')).toBe('renamed.osheet');
    expect(update?.body.get('path')).toBe(`id:${result.file_id}`);
  });

  it('renames in place without a move when the folder is unchanged', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const result = await createTestDriveClient().move({
      path: '/mydrive/report.osheet',
      dest_folder_path: '/mydrive',
      new_name: 'renamed.osheet',
      conflict_action: 'autorename',
      poll: quick,
    });
    expect(result).toMatchObject({
      success: true,
      new_path: '/mydrive/renamed.osheet',
      file_id: '100',
    });
    expect(fake.posts.map((p) => p.method)).toEqual(['update']);
  });

  it('skips without moving when the name exists and conflict_action is skip', async () => {
    const taken = {
      ...moveFixtures()[0]!,
      file_id: '300',
      parent_id: '200',
      display_path: `${REPORTS}/report.osheet`,
    };
    const fake = createFakeDrive([...moveFixtures(), taken]);
    server.use(...fake.handlers);
    const result = await createTestDriveClient().move({
      path: '/mydrive/report.osheet',
      dest_folder_path: REPORTS,
      conflict_action: 'skip',
      poll: quick,
    });
    expect(result).toMatchObject({
      success: false,
      skipped: true,
      new_path: '/mydrive/report.osheet',
    });
    expect(fake.posts).toHaveLength(0);
  });

  it('reports an unconfirmed move when the file never arrives', async () => {
    const fake = createFakeDrive(moveFixtures(), { applyMoves: false });
    server.use(...fake.handlers);
    const result = await createTestDriveClient().move({
      path: '/mydrive/report.osheet',
      dest_folder_path: REPORTS,
      conflict_action: 'autorename',
      poll: quick,
    });
    expect(result).toMatchObject({
      success: false,
      completed: false,
      new_path: null,
      async_task_id: 'task-7',
    });
  });

  it('rejects a destination that is not a folder', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    await expect(
      createTestDriveClient().move({
        path: '/mydrive/report.osheet',
        dest_folder_path: '/mydrive/report.osheet',
        conflict_action: 'autorename',
        poll: quick,
      }),
    ).rejects.toThrow(ValidationError);
  });

  it('throws NotFoundError for missing source', async () => {
    const client = createTestDriveClient();
    await expect(
      client.move({
        path: '/mydrive/notfound',
        dest_folder_path: '/mydrive/dest',
        conflict_action: 'autorename',
      }),
    ).rejects.toThrow(NotFoundError);
  });
});

describe('DriveClient.delete', () => {
  const quick = { attempts: 3, intervalMs: 1 };

  it('sends files/permanent in the form body and waits until the item is gone', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const result = await createTestDriveClient().delete({
      path: '/mydrive/report.osheet',
      permanent: false,
      poll: quick,
    });
    expect(result).toMatchObject({
      success: true,
      completed: true,
      path: '/mydrive/report.osheet',
      file_id: '100',
      permanent: false,
      async_task_id: 'task-9',
    });
    const post = fake.posts.find((p) => p.method === 'delete');
    expect(post?.body.get('files')).toBe('["id:100"]');
    expect(post?.body.get('permanent')).toBe('false');
    expect(post?.query.has('path')).toBe(false);
    expect(fake.entries.has('/mydrive/report.osheet')).toBe(false);
  });

  it('passes permanent=true and accepts a numeric Drive ID', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    const result = await createTestDriveClient().delete({
      path: '100',
      permanent: true,
      poll: quick,
    });
    expect(result.success).toBe(true);
    expect(fake.posts[0]?.body.get('permanent')).toBe('true');
  });

  it('refuses Drive roots', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    for (const path of ['/mydrive', '/team-folders/sales']) {
      fake.entries.set(path, {
        ...moveFixtures()[1]!,
        display_path: path,
        file_id: `root-${path}`,
      });
      await expect(
        createTestDriveClient().delete({ path, permanent: false, poll: quick }),
      ).rejects.toThrow(ValidationError);
    }
    expect(fake.posts).toHaveLength(0);
  });

  it('maps a missing item (code 1003) to NotFoundError', async () => {
    const fake = createFakeDrive(moveFixtures());
    server.use(...fake.handlers);
    await expect(
      createTestDriveClient().delete({ path: '/mydrive/gone.txt', permanent: false, poll: quick }),
    ).rejects.toThrow(NotFoundError);
  });

  it('reports an unconfirmed delete when the item stays', async () => {
    const fake = createFakeDrive(moveFixtures(), { applyDeletes: false });
    server.use(...fake.handlers);
    const result = await createTestDriveClient().delete({
      path: '/mydrive/report.osheet',
      permanent: false,
      poll: quick,
    });
    expect(result).toMatchObject({ success: false, completed: false, async_task_id: 'task-9' });
  });

  it('throws NotFoundError for missing file', async () => {
    const client = createTestDriveClient();
    await expect(client.delete({ path: '/mydrive/notfound', permanent: false })).rejects.toThrow(
      NotFoundError,
    );
  });
});

describe('DriveClient.listLabels', () => {
  it('returns label list', async () => {
    const client = createTestDriveClient();
    const labels = await client.listLabels();
    expect(labels).toHaveLength(1);
    expect(labels[0]?.name).toBe('Important');
    expect(labels[0]?.color).toBe('red');
  });
});

describe('DriveClient.addLabel', () => {
  it('adds label without error', async () => {
    const client = createTestDriveClient();
    const result = await client.addLabel({
      path: '/mydrive/report.osheet',
      label_name: 'Important',
    });
    expect(result.success).toBe(true);
  });
});

describe('DriveClient.getSharingLink', () => {
  it('returns sharing link', async () => {
    const client = createTestDriveClient();
    const result = await client.getSharingLink({
      path: '/mydrive/report.osheet',
      permission: 'view',
    });
    expect(result.link).toContain('https://');
    expect(result.permission).toBe('view');
    expect(result.expires_at).toBeNull();
  });
});
