import { Controller, Get, Module, Post, Req } from '@nestjs/common';
import type { FastifyRequest } from 'fastify';
import { PassThrough } from 'node:stream';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../src/app.module.js';
import { startTestApplication, type TestApplication } from './helpers/start-test-application.js';

@Controller('test-framework')
class FrameworkController {
  @Post('echo')
  echo(): { ok: boolean } {
    return { ok: true };
  }

  @Get('fail')
  fail(@Req() request: FastifyRequest): never {
    const error = Object.assign(
      new Error('postgres://user:SENTINEL-CREDENTIAL@db:5432/resumable'),
      {
        code: 'ERR_SENTINEL_METADATA',
      },
    );
    error.cause = new Error('nested cause SENTINEL-CREDENTIAL');
    request.log.warn({ err: error }, 'Error serializer probe');
    throw error;
  }
}

@Module({
  imports: [AppModule],
  controllers: [FrameworkController],
})
class FrameworkTestModule {}

interface RawResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

function rawHttpRequest(port: number, path: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let raw = '';

    socket.on('data', (chunk) => {
      raw += chunk.toString('utf8');
    });
    socket.on('error', reject);
    socket.on('close', () => {
      const split = raw.indexOf('\r\n\r\n');
      if (split < 0) {
        reject(new Error('Raw HTTP response did not contain headers'));
        return;
      }
      const headerLines = raw.slice(0, split).split('\r\n');
      const statusMatch = /^HTTP\/\d\.\d (\d+)/.exec(headerLines[0] ?? '');
      if (!statusMatch?.[1]) {
        reject(new Error('Raw HTTP response did not contain a status'));
        return;
      }
      const headers: Record<string, string> = {};
      for (const line of headerLines.slice(1)) {
        const separator = line.indexOf(':');
        if (separator > 0) {
          headers[line.slice(0, separator).toLowerCase()] = line.slice(separator + 1).trim();
        }
      }
      resolve({
        status: Number(statusMatch[1]),
        headers,
        body: raw.slice(split + 4),
      });
    });
  });
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('framework-level HTTP errors', () => {
  let testApplication: TestApplication;
  let logs = '';
  const stream = new PassThrough();

  beforeAll(async () => {
    stream.on('data', (chunk) => {
      logs += chunk.toString('utf8');
    });
    testApplication = await startTestApplication(FrameworkTestModule, {
      loggerStream: stream,
      loggerLevel: 'info',
    });
  });

  afterAll(async () => {
    if (testApplication) {
      await testApplication.app.close();
    }
  });

  it('normalizes malformed JSON with correlation and a safe message', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/test-framework/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{"bad"',
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(400);
    expect(body['code']).toBe('HTTP_400');
    expect(body['message']).toBe('Malformed request.');
    expect(body['path']).toBe('/api/v1/test-framework/echo');
    expect(body['requestId']).toBe(response.headers.get('x-request-id'));
    expect(JSON.stringify(body)).not.toContain('Body is not valid JSON');
  });

  it('returns 415 for unsupported media types with a safe message', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/test-framework/echo`, {
      method: 'POST',
      headers: { 'content-type': 'application/xml' },
      body: '<xml />',
    });
    const body = (await response.json()) as Record<string, unknown>;

    expect(response.status).toBe(415);
    expect(body['code']).toBe('HTTP_415');
    expect(body['message']).toBe('Unsupported Media Type.');
    expect(body['requestId']).toBe(response.headers.get('x-request-id'));
  });

  it('normalizes a malformed URL path and correlates it', async () => {
    const port = Number(new URL(testApplication.baseUrl).port);
    const response = await rawHttpRequest(port, '/api/v1/%E0%A4%A');
    const body = JSON.parse(response.body) as Record<string, unknown>;

    expect(response.status).toBe(400);
    expect(response.headers['x-request-id']).toBe(body['requestId']);
    expect(body['code']).toBe('HTTP_400');
    expect(body['message']).toBe('Malformed request.');
    expect(JSON.stringify(body)).not.toContain('is not a valid url component');
  });

  it('does not serialize exception messages, causes, or stacks into logs', async () => {
    const response = await fetch(`${testApplication.baseUrl}/api/v1/test-framework/fail`);
    const body = JSON.stringify(await response.json());

    await wait(100);
    expect(response.status).toBe(500);
    expect(body).not.toContain('SENTINEL-CREDENTIAL');
    expect(logs).not.toContain('SENTINEL-CREDENTIAL');
    expect(logs).not.toContain('SENTINEL_METADATA');
    expect(logs).not.toContain('postgres://user');
    expect(logs).toContain('"err":{"type":"Error","message":"Internal error","stack":""}');
    expect(logs).toContain('"errorName":"Error"');
    expect(logs).toContain('Unhandled request error');
  });
});
