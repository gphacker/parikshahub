import { describe, expect, it } from 'vitest';
import { getObject, headObject, putObject } from '@ph/shared';

describe('object storage', () => {
  it('stores and reads back bytes', async () => {
    const key = `test/${Date.now()}.bin`;
    await putObject('sheets', key, Buffer.from('hello'), 'application/octet-stream');
    expect((await getObject('sheets', key)).toString()).toBe('hello');
    expect(await headObject('sheets', key)).toEqual({ exists: true, size: 5 });
  });

  it('reports a missing object as not existing', async () => {
    expect(await headObject('sheets', `missing/${Date.now()}`)).toEqual({ exists: false });
  });
});
