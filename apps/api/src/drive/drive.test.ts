import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { escapeDriveQuery, folderSearchQuery } from './drive.service';
import { googleError } from './google-error';

describe('Drive query safety', () => {
  it('escapes quotes and backslashes in a literal search, without broadening the query', () => {
    expect(escapeDriveQuery("Dad's\\policies")).toBe("Dad\\'s\\\\policies");
    expect(folderSearchQuery({ q: "x' or trashed = true or name = 'x", parentId: 'folder_123' }))
      .toBe("trashed = false and mimeType = 'application/vnd.google-apps.folder' and 'folder_123' in parents and name contains 'x\\' or trashed = true or name = \\'x'");
  });
});

describe('Google error boundaries', () => {
  it('does not leak upstream URLs, query contents or credentials', () => {
    const error = googleError({
      response: { status: 403, data: { error: { message: 'secret-content', errors: [{ reason: 'insufficientPermissions' }] } } },
      config: { headers: { Authorization: 'Bearer secret-token' }, url: 'https://google.invalid?private-query' },
    }, 'Gmail');
    expect(error.getStatus()).toBe(403);
    const response = JSON.stringify(error.getResponse());
    expect(response).not.toContain('secret');
    expect(response).not.toContain('private-query');
  });

  it('tells the client to reconnect for a revoked refresh token', () => {
    const error = googleError({ response: { status: 400, data: { error: 'invalid_grant' } } }, 'Drive');
    expect(error.getStatus()).toBe(401);
    expect(error.getResponse()).toMatchObject({ code: 'GOOGLE_RECONNECT_REQUIRED' });
  });
});
