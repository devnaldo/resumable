import { describe, expect, it } from 'vitest';
import { csrfTokenFromCookie } from '../src/api/client';

describe('web API CSRF cookie', () => {
  it('reads development and secure production cookie names', () => {
    expect(csrfTokenFromCookie('a=1; resumable_csrf=dev-token; b=2')).toBe('dev-token');
    expect(csrfTokenFromCookie('__Host-resumable_csrf=secure-token')).toBe('secure-token');
    expect(csrfTokenFromCookie('other=value')).toBeUndefined();
  });
});
