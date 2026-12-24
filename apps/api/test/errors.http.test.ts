import { Controller, Get, InternalServerErrorException, Module } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';

@Controller('test-only')
class FailingController {
  @Get('error')
  fail(): never {
    throw new Error('sensitive internal detail: unreachable database');
  }

  @Get('http-error')
  failHttp(): never {
    throw new InternalServerErrorException('postgres://admin:supersecret@database:5432/resumable');
  }
}

@Module({
  imports: [AppModule],
  controllers: [FailingController],
})
class FailureTestModule {}

interface ErrorResponseBody {
  statusCode: number;
  code: string;
  error: string;
  message: string | string[];
  path: string;
  method: string;
  requestId: string;
  timestamp: string;
}

describe('HTTP error handling', () => {
  let testApplication: TestApplication;

  beforeAll(async () => {
    testApplication = await startTestApplication(FailureTestModule);
  });

  afterAll(async () => {
    if (testApplication) {
      await testApplication.app.close();
    }
  });

  it('returns a consistent 404 response without reflecting query strings', async () => {
    const secret = 'SECRET-QUERY-TOKEN';
    const response = await fetch(`${testApplication.baseUrl}/api/v1/unknown?token=${secret}`);
    const body = (await response.json()) as ErrorResponseBody;
    const message = Array.isArray(body.message) ? body.message.join(' ') : body.message;

    expect(response.status).toBe(404);
    expect(body.statusCode).toBe(404);
    expect(body.code).toBe('HTTP_404');
    expect(body.error).toBe('Not Found');
    expect(message).toContain('Cannot GET');
    expect(message).not.toContain(secret);
    expect(body.path).toBe('/api/v1/unknown');
    expect(body.method).toBe('GET');
    expect(body.requestId).toBe(response.headers.get('x-request-id'));
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(JSON.stringify(body)).not.toContain(secret);
  });

  it('returns a safe 500 response without leaking internal details', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/test-only/error`);
    const body = (await response.json()) as ErrorResponseBody;

    expect(response.status).toBe(500);
    expect(body.statusCode).toBe(500);
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.error).toBe('Internal Server Error');
    expect(body.message).toBe('An unexpected error occurred.');
    expect(body).not.toHaveProperty('stack');
    expect(JSON.stringify(body)).not.toContain('sensitive internal detail');
    expect(body.requestId).toBe(response.headers.get('x-request-id'));
  });

  it('sanitizes 5xx HttpException messages outside development', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/test-only/http-error`);
    const body = (await response.json()) as ErrorResponseBody;

    expect(response.status).toBe(500);
    expect(body.statusCode).toBe(500);
    expect(body.code).toBe('INTERNAL_ERROR');
    expect(body.error).toBe('Internal Server Error');
    expect(body.message).toBe('An unexpected error occurred.');

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('postgres://');
    expect(serialized).not.toContain('supersecret');
  });

  it('does not expose the test-only controller from the production module', async () => {
    const productionApplication = await startTestApplication();

    try {
      const response = await fetch(`${productionApplication.baseUrl}/api/v1/test-only/error`);
      expect(response.status).toBe(404);
    } finally {
      await productionApplication.app.close();
    }
  });
});
