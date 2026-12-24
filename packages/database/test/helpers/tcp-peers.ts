import net from 'node:net';

export interface StallingProxy {
  host: string;
  port: number;
  setStall(value: boolean): void;
  openSockets(): number;
  connectionCount(): number;
  close(): Promise<void>;
}

/**
 * A TCP proxy in front of the real PostgreSQL container. It can stop forwarding
 * server bytes after the startup handshake, producing a deterministic
 * post-handshake query stall without pausing or modifying the database.
 */
export async function startStallingProxy(
  targetHost: string,
  targetPort: number,
): Promise<StallingProxy> {
  let stall = false;
  let connections = 0;
  const sockets = new Set<net.Socket>();

  const server = net.createServer((client) => {
    connections += 1;
    const upstream = net.connect(targetPort, targetHost);
    sockets.add(client);
    sockets.add(upstream);

    let ready = false;

    const closeBoth = (): void => {
      if (!client.destroyed) {
        client.destroy();
      }
      if (!upstream.destroyed) {
        upstream.destroy();
      }
    };

    client.on('error', closeBoth);
    upstream.on('error', closeBoth);
    client.on('close', () => {
      if (!upstream.destroyed) {
        upstream.destroy();
      }
      sockets.delete(client);
    });
    upstream.on('close', () => {
      if (!client.destroyed) {
        client.destroy();
      }
      sockets.delete(upstream);
    });

    client.on('data', (data) => {
      if (!upstream.destroyed) {
        upstream.write(data);
      }
    });

    upstream.on('data', (data) => {
      if (!ready) {
        client.write(data);
        if (data.includes(0x5a)) {
          ready = true;
        }
        return;
      }

      if (!stall) {
        client.write(data);
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Stalling proxy did not receive a TCP port');
  }

  return {
    host: '127.0.0.1',
    port: address.port,
    setStall(value: boolean): void {
      stall = value;
    },
    openSockets(): number {
      return sockets.size;
    },
    connectionCount(): number {
      return connections;
    },
    async close(): Promise<void> {
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export async function startSilentPeer(): Promise<{
  port: number;
  openSockets(): number;
  connectionCount(): number;
  close(): Promise<void>;
}> {
  let connections = 0;
  const sockets = new Set<net.Socket>();

  const server = net.createServer((socket) => {
    connections += 1;
    sockets.add(socket);
    // Consume bytes but never answer. This lets the server observe FIN/RST
    // promptly; a fully paused socket can delay close detection in tests.
    socket.on('data', () => undefined);
    socket.on('close', () => sockets.delete(socket));
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('Silent peer did not receive a TCP port');
  }

  return {
    port: address.port,
    openSockets(): number {
      return sockets.size;
    },
    connectionCount(): number {
      return connections;
    },
    async close(): Promise<void> {
      for (const socket of sockets) {
        socket.destroy();
      }
      sockets.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
