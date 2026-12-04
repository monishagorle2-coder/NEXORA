import { checkDatabaseConnection } from '@nexora/db';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { parseEnv } from '../src/config/env';

describe('env configuration', () => {
  it('parses defaults and comma-separated CORS origins', () => {
    const parsed = parseEnv({
      NODE_ENV: 'test',
      PORT: '4100',
      CORS_ORIGIN: 'http://localhost:3000, https://nexora.vercel.app',
    });

    expect(parsed.PORT).toBe(4100);
    expect(parsed.corsOrigins).toEqual([
      'http://localhost:3000',
      'https://nexora.vercel.app',
    ]);
  });

  it('rejects wildcard CORS_ORIGIN when credentials are enabled', () => {
    expect(() =>
      parseEnv({
        CORS_ORIGIN: '*',
      })
    ).toThrow(/wildcard "\*"/i);

    expect(() =>
      parseEnv({
        CORS_ORIGIN: 'http://localhost:3000, *',
      })
    ).toThrow(/wildcard "\*"/i);
  });

  it('rejects empty or whitespace/comma-only CORS_ORIGIN lists', () => {
    expect(() =>
      parseEnv({
        CORS_ORIGIN: '   ',
      })
    ).toThrow(/Invalid environment configuration/);

    expect(() =>
      parseEnv({
        CORS_ORIGIN: ' , , ',
      })
    ).toThrow(/at least one allowed origin/i);
  });

  it('rejects invalid port numbers', () => {
    expect(() =>
      parseEnv({
        PORT: '99999',
      })
    ).toThrow(/Invalid environment configuration/);
  });

  it('rejects non-postgresql DATABASE_URL values', () => {
    expect(() =>
      parseEnv({
        DATABASE_URL: 'mysql://user:pass@localhost:3306/db',
      })
    ).toThrow(/DATABASE_URL/);
  });
});

describe('database health timeout behavior', () => {
  it('fails with a controlled timeout error without unhandled rejections', async () => {
    let rejectLate!: (err: Error) => void;
    const hangingProbe = () =>
      new Promise<never>((_resolve, reject) => {
        rejectLate = reject;
      });

    await expect(checkDatabaseConnection(25, hangingProbe)).rejects.toThrow(
      'Database health check timed out'
    );

    // Trigger a late rejection after timeout to confirm no unhandledRejection escapes.
    rejectLate(new Error('postgresql://user:secret@neon.tech/db late failure'));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
});

describe('API health routes, CORS, and error handling', () => {
  const testEnv = parseEnv({
    NODE_ENV: 'test',
    PORT: '4000',
    CORS_ORIGIN: 'http://localhost:3000, https://nexora.vercel.app',
  });

  it('GET /api/v1/health returns 200 ok payload and echoes allowed CORS origin', async () => {
    const app = createApp({ env: testEnv });
    const response = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://nexora.vercel.app');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe(
      'https://nexora.vercel.app'
    );
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'nexora-api',
      environment: 'test',
    });
    expect(typeof response.body.timestamp).toBe('string');
    expect(typeof response.body.uptimeSeconds).toBe('number');
  });

  it('GET /api/v1/health/database returns 200 when database query succeeds', async () => {
    const app = createApp({
      env: testEnv,
      checkDatabase: async () => ({ connected: true, latencyMs: 7 }),
    });

    const response = await request(app).get('/api/v1/health/database');

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      status: 'ok',
      database: 'connected',
      latencyMs: 7,
    });
  });

  it('GET /api/v1/health/database returns 503 without leaking secrets when database fails or times out', async () => {
    const app = createApp({
      env: testEnv,
      checkDatabase: async () => checkDatabaseConnection(20, () => new Promise(() => {})),
    });

    const response = await request(app).get('/api/v1/health/database');

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({
      status: 'unavailable',
      database: 'disconnected',
      message: 'Database connection unavailable',
    });
    expect(JSON.stringify(response.body)).not.toContain('postgresql://');
    expect(response.body.stack).toBeUndefined();
  });

  it('returns 404 JSON error for unknown routes', async () => {
    const app = createApp({ env: testEnv });
    const response = await request(app).get('/api/v1/nonexistent');

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      error: {
        code: 'NOT_FOUND',
        message: 'Route GET /api/v1/nonexistent not found',
      },
    });
  });

  it('rejects disallowed CORS origins with 403, logs the rejection, and omits stack traces', async () => {
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const app = createApp({ env: testEnv });
      const response = await request(app)
        .get('/api/v1/health')
        .set('Origin', 'https://untrusted.example.com');

      expect(response.status).toBe(403);
      expect(response.body).toEqual({
        error: {
          code: 'CORS_ORIGIN_FORBIDDEN',
          message: 'Origin not allowed by CORS',
        },
      });
      expect(response.body.stack).toBeUndefined();
      expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining('"statusCode":403'));
    } finally {
      infoSpy.mockRestore();
    }
  });

  it('returns 413 PAYLOAD_TOO_LARGE for oversized JSON payloads', async () => {
    const app = createApp({ env: testEnv });
    const oversizedPayload = JSON.stringify({ data: 'x'.repeat(1_100_000) });

    const response = await request(app)
      .post('/api/v1/health')
      .set('Content-Type', 'application/json')
      .send(oversizedPayload);

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds maximum allowed size',
      },
    });
  });
});
