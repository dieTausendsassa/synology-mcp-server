/**
 * Stateful fake of SYNO.SynologyDrive.Files get / create / move / update / delete.
 *
 * Mirrors the NAS behaviour observed on DSM 7.3 (Dec 2026):
 * - get takes `path` (a Drive path or `id:<n>`) as a query parameter and answers
 *   code 1003 for a missing item;
 * - create, move, update and delete read their arguments from the POST form body only
 *   (`path`, `type`; `files`, `to_parent_folder`, `conflict_action`; `path`, `name`;
 *   `files`, `permanent`), answering code 101 when they arrive as query parameters;
 * - create makes missing parent folders and answers with the new entry;
 * - move and delete answer with an async task ID; a move into a team folder gives
 *   the file a new Drive ID while its permanent_link stays the same.
 */

import { http, HttpResponse } from 'msw';

const ENTRY_CGI = 'http://nas.local:5000/webapi/entry.cgi';
const FILES_API = 'SYNO.SynologyDrive.Files';

export interface FakeEntry {
  file_id: string;
  name: string;
  display_path: string;
  path: string;
  parent_id: string;
  type: 'file' | 'dir';
  size: number;
  permanent_link?: string;
}

export interface FakeDriveOptions {
  /** When false, move is accepted (task ID returned) but never applied. */
  applyMoves?: boolean;
  /** When false, delete is accepted (task ID returned) but never applied. */
  applyDeletes?: boolean;
}

export interface FakeDrive {
  handlers: ReturnType<typeof http.get>[];
  entries: Map<string, FakeEntry>;
  posts: { method: string; query: URLSearchParams; body: URLSearchParams }[];
}

const ok = (data: unknown) => HttpResponse.json({ success: true, data });
const err = (code: number) => HttpResponse.json({ success: false, error: { code } });

export function createFakeDrive(initial: FakeEntry[], options: FakeDriveOptions = {}): FakeDrive {
  const entries = new Map(initial.map((e) => [e.display_path, { ...e }]));
  const posts: FakeDrive['posts'] = [];
  let idSeq = 900;

  const find = (ref: string | null): FakeEntry | undefined => {
    if (ref === null) return undefined;
    if (ref.startsWith('id:')) return [...entries.values()].find((e) => e.file_id === ref.slice(3));
    return entries.get(ref);
  };

  const handlers = [
    http.get(ENTRY_CGI, ({ request }) => {
      const q = new URL(request.url).searchParams;
      if (q.get('api') !== FILES_API || q.get('method') !== 'get') return undefined;
      const e = find(q.get('path'));
      return e ? ok(e) : err(1003);
    }),
    http.post(ENTRY_CGI, async ({ request }) => {
      const q = new URL(request.url).searchParams;
      const method = q.get('method');
      if (
        q.get('api') !== FILES_API ||
        method === null ||
        !['create', 'move', 'update', 'delete'].includes(method)
      )
        return undefined;
      const body = new URLSearchParams(await request.text());
      posts.push({ method, query: q, body });

      if (method === 'create') {
        const target = body.get('path');
        if (target === null || body.get('type') !== 'folder' || q.has('path')) return err(101);
        let parent = entries.get('/mydrive') ?? [...entries.values()][0];
        let at = '';
        for (const seg of target.split('/').filter((x) => x !== '')) {
          at = `${at}/${seg}`;
          const found = entries.get(at);
          if (found) {
            parent = found;
            continue;
          }
          const dir: FakeEntry = {
            file_id: String(idSeq++),
            name: seg,
            display_path: at,
            path: `/${seg}`,
            parent_id: parent?.file_id ?? '0',
            type: 'dir',
            size: 0,
          };
          entries.set(at, dir);
          parent = dir;
        }
        return ok(parent);
      }

      if (method === 'delete') {
        const files = body.get('files');
        if (files === null || body.get('permanent') === null || q.has('path')) return err(101);
        if (options.applyDeletes !== false) {
          for (const ref of JSON.parse(files) as string[]) {
            const e = find(ref);
            if (!e) return err(1003);
            for (const key of [...entries.keys()]) {
              if (key === e.display_path || key.startsWith(`${e.display_path}/`))
                entries.delete(key);
            }
          }
        }
        return ok({ async_task_id: 'task-9' });
      }

      if (method === 'move') {
        const files = body.get('files');
        const to = find(body.get('to_parent_folder'));
        if (files === null || to === undefined || q.has('files') || q.has('path')) return err(101);
        if (options.applyMoves !== false) {
          for (const ref of JSON.parse(files) as string[]) {
            const e = find(ref);
            if (!e) return err(408);
            entries.delete(e.display_path);
            const moved: FakeEntry = {
              ...e,
              file_id: String(idSeq++),
              parent_id: to.file_id,
              display_path: `${to.display_path}/${e.name}`,
              path: `/${e.name}`,
            };
            entries.set(moved.display_path, moved);
          }
        }
        return ok({ async_task_id: 'task-7' });
      }

      const e = find(body.get('path'));
      const name = body.get('name');
      if (!e || name === null) return err(101);
      entries.delete(e.display_path);
      const parent = e.display_path.replace(/\/[^/]*$/, '');
      const renamed = { ...e, name, display_path: `${parent}/${name}`, path: `/${name}` };
      entries.set(renamed.display_path, renamed);
      return ok({});
    }),
  ];

  return { handlers, entries, posts };
}

/** A My Drive spreadsheet, My Drive itself and a team folder: the usual starting point. */
export function moveFixtures(): FakeEntry[] {
  return [
    {
      file_id: '100',
      name: 'report.osheet',
      display_path: '/mydrive/report.osheet',
      path: '/report.osheet',
      parent_id: '1',
      type: 'file',
      size: 2048,
      permanent_link: 'office-doc-001',
    },
    {
      file_id: '1',
      name: 'mydrive',
      display_path: '/mydrive',
      path: '/',
      parent_id: '0',
      type: 'dir',
      size: 0,
    },
    {
      file_id: '200',
      name: 'reports',
      display_path: '/team-folders/sales/reports',
      path: '/reports',
      parent_id: '20',
      type: 'dir',
      size: 0,
    },
  ];
}
