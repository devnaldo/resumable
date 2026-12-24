import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';

export interface MockResponse {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
}

export interface RecordedRequest {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

export class MockHttpServer {
  readonly requests: RecordedRequest[] = [];
  readonly #responses: MockResponse[] = [];
  readonly #server: Server;
  #url: string | undefined;

  constructor() {
    this.#server = createServer(async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk.toString();
      this.requests.push({
        method: request.method ?? 'GET',
        url: request.url ?? '/',
        headers: request.headers,
        body,
      });
      const fixture = this.#responses.shift();
      if (fixture?.delayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, fixture.delayMs));
      }
      if (!fixture) {
        response.statusCode = 500;
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ error: { message: 'No fixture queued.' } }));
        return;
      }
      response.statusCode = fixture.status;
      response.setHeader('content-type', 'application/json');
      for (const [key, value] of Object.entries(fixture.headers ?? {})) {
        response.setHeader(key, value);
      }
      response.end(typeof fixture.body === 'string' ? fixture.body : JSON.stringify(fixture.body));
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve, reject) => {
      this.#server.once('error', reject);
      this.#server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = this.#server.address();
    if (address === null || typeof address === 'string') {
      throw new Error('Mock server did not bind to a TCP port.');
    }
    this.#url = `http://127.0.0.1:${address.port}`;
    return this.#url;
  }

  enqueue(response: MockResponse): void {
    this.#responses.push(response);
  }

  get url(): string {
    if (this.#url === undefined) throw new Error('Mock server is not started.');
    return this.#url;
  }

  async close(): Promise<void> {
    this.#server.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      this.#server.close((error) => (error ? reject(error) : resolve()));
    });
  }
}
