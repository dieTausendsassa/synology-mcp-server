import { describe, expect, it } from 'vitest';
import { normalizeFile } from '../../src/clients/drive/response-mappers.js';
import type { SynoDriveFile } from '../../src/types/synology-types.js';

const nativeFile = {
  file_id: '123456789012345678',
  name: 'report.osheet',
  path: '/report.osheet',
  display_path: '/mydrive/report.osheet',
  type: 'file',
  size: 4096,
  properties: { object_id: '1026_storage-object.sh' },
  permanent_link: 'office-document-abc',
} as SynoDriveFile;

describe('Drive Office document IDs', () => {
  it('uses the permanent link ID instead of Drive or storage object IDs', () => {
    expect(normalizeFile(nativeFile)).toMatchObject({
      id: '123456789012345678',
      spreadsheet_id: 'office-document-abc',
    });
  });

  it('does not label a different Office document type as a spreadsheet', () => {
    expect(normalizeFile({ ...nativeFile, name: 'report.odoc' })).not.toHaveProperty(
      'spreadsheet_id',
    );
  });

  it('does not invent an Office ID when metadata is absent', () => {
    const { permanent_link: _permanentLink, ...withoutId } = nativeFile;
    expect(normalizeFile(withoutId)).not.toHaveProperty('spreadsheet_id');
  });
});
