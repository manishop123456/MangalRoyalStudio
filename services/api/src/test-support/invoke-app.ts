import { EventEmitter } from 'node:events';
import type { Application } from 'express';

export interface SimulatedHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: any;
  text: string;
}

/**
 * Dispatches an HTTP request directly into the Express application in-memory
 * without opening a loopback TCP socket, so tests run deterministically inside
 * strict sandbox environments.
 */
export async function invokeApp(
  app: Application,
  options: {
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    url: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: Buffer;
  }
): Promise<SimulatedHttpResponse> {
  return new Promise((resolve, reject) => {
    const reqEmitter = new EventEmitter() as any;
    const rawHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(options.headers || {})) {
      rawHeaders[k.toLowerCase()] = v;
    }

    reqEmitter.method = options.method;
    reqEmitter.url = options.url;
    reqEmitter.headers = rawHeaders;
    reqEmitter.query = {};
    const parsedUrl = new URL(options.url, 'http://localhost');
    reqEmitter.path = parsedUrl.pathname;
    reqEmitter.query = Object.fromEntries(parsedUrl.searchParams.entries());

    if (options.body !== undefined) {
      reqEmitter.body = options.body;
    }
    if (options.rawBody !== undefined) {
      reqEmitter.rawBody = options.rawBody;
    }

    const resHeaders: Record<string, string> = {};
    const chunks: Buffer[] = [];
    const resEmitter = new EventEmitter() as any;
    resEmitter.statusCode = 200;
    resEmitter.headersSent = false;

    resEmitter.setHeader = (k: string, v: string) => {
      resHeaders[k.toLowerCase()] = String(v);
      return resEmitter;
    };
    resEmitter.getHeader = (k: string) => resHeaders[k.toLowerCase()];
    resEmitter.status = (code: number) => {
      resEmitter.statusCode = code;
      return resEmitter;
    };
    resEmitter.sendStatus = (code: number) => {
      resEmitter.statusCode = code;
      resEmitter.end(String(code));
      return resEmitter;
    };
    resEmitter.writeHead = (code: number, hdrs?: Record<string, string>) => {
      resEmitter.statusCode = code;
      if (hdrs) {
        for (const [k, v] of Object.entries(hdrs)) {
          resHeaders[k.toLowerCase()] = String(v);
        }
      }
      return resEmitter;
    };
    resEmitter.write = (chunk: string | Buffer) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      return true;
    };
    resEmitter.json = (data: unknown) => {
      resHeaders['content-type'] = 'application/json';
      const str = JSON.stringify(data);
      resEmitter.end(str);
      return resEmitter;
    };
    resEmitter.send = (data: unknown) => {
      if (typeof data === 'object' && data !== null && !Buffer.isBuffer(data)) {
        return resEmitter.json(data);
      }
      resEmitter.end(data ? String(data) : '');
      return resEmitter;
    };
    resEmitter.end = (chunk?: string | Buffer) => {
      if (chunk !== undefined) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
      }
      resEmitter.headersSent = true;
      const text = Buffer.concat(chunks).toString('utf8');
      let parsedBody: any = text;
      if ((resHeaders['content-type'] || '').includes('application/json') && text) {
        try {
          parsedBody = JSON.parse(text);
        } catch {
          parsedBody = text;
        }
      }
      resolve({
        status: resEmitter.statusCode,
        headers: resHeaders,
        body: parsedBody,
        text,
      });
      return resEmitter;
    };

    try {
      (app as any).handle(reqEmitter, resEmitter, (err?: Error) => {
        if (err) {
          reject(err);
        } else if (!resEmitter.headersSent) {
          resEmitter.status(404).end();
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}
