import { Buffer } from 'node:buffer';
import { ConfigService } from '@nestjs/config';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Readable } from 'node:stream';
import { connect as tlsConnect } from 'node:tls';

export type ProxyDebugInfo = {
  proxyUrl: string | null;
  proxyHost: string | null;
  proxyPort: string | null;
  proxyProtocol: string | null;
  proxyUsernamePresent: boolean;
  proxyPasswordPresent: boolean;
};

export type ProxyFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function readTrimmedEnv(configService: ConfigService, key: string) {
  return configService.get<string>(key)?.trim() || '';
}

export function getLlmProxyDebugInfo(configService: ConfigService): ProxyDebugInfo {
  const proxyProtocol = readTrimmedEnv(configService, 'LLM_PROXY_PROTOCOL') || 'http';
  const proxyHost = readTrimmedEnv(configService, 'LLM_PROXY_HOST');
  const proxyPort = readTrimmedEnv(configService, 'LLM_PROXY_PORT');
  const proxyUsername = readTrimmedEnv(configService, 'LLM_PROXY_USERNAME');
  const proxyPassword = readTrimmedEnv(configService, 'LLM_PROXY_PASSWORD');

  if (!proxyHost || !proxyPort) {
    return {
      proxyUrl: null,
      proxyHost: proxyHost || null,
      proxyPort: proxyPort || null,
      proxyProtocol,
      proxyUsernamePresent: Boolean(proxyUsername),
      proxyPasswordPresent: Boolean(proxyPassword),
    };
  }

  const proxyUrl = new URL(`${proxyProtocol}://${proxyHost}:${proxyPort}`);
  if (proxyUsername) proxyUrl.username = proxyUsername;
  if (proxyPassword) proxyUrl.password = proxyPassword;

  return {
    proxyUrl: proxyUrl.toString(),
    proxyHost,
    proxyPort,
    proxyProtocol,
    proxyUsernamePresent: Boolean(proxyUsername),
    proxyPasswordPresent: Boolean(proxyPassword),
  };
}

function toRequestUrl(input: RequestInfo | URL) {
  if (typeof input === 'string') return new URL(input);
  if (input instanceof URL) return input;
  return new URL(input.url);
}

function buildProxyAuthorization(proxyUrl: URL) {
  const username = proxyUrl.username || '';
  const password = proxyUrl.password || '';
  if (!username && !password) return null;

  return `Basic ${Buffer.from(`${decodeURIComponent(username)}:${decodeURIComponent(password)}`).toString('base64')}`;
}

function headersToObject(headers: Headers) {
  return Object.fromEntries(headers.entries());
}

async function sendViaProxy(targetUrl: URL, init: RequestInit, proxyUrl: URL): Promise<Response> {
  const requestBody = init.body == null ? null : Buffer.from(await new Response(init.body as BodyInit).arrayBuffer());
  const headers = new Headers(init.headers ?? undefined);

  if (requestBody && !headers.has('content-length')) {
    headers.set('content-length', String(requestBody.length));
  }

  if (!headers.has('host')) {
    headers.set('host', targetUrl.host);
  }

  return new Promise((resolve, reject) => {
    const proxyClient = proxyUrl.protocol === 'https:' ? httpsRequest : httpRequest;
    const targetPort = targetUrl.port || (targetUrl.protocol === 'https:' ? '443' : '80');
    const proxyAuth = buildProxyAuthorization(proxyUrl);

    const proxyRequest = proxyClient({
      host: proxyUrl.hostname,
      port: proxyUrl.port || undefined,
      method: 'CONNECT',
      path: `${targetUrl.hostname}:${targetPort}`,
      headers: {
        Host: `${targetUrl.hostname}:${targetPort}`,
        ...(proxyAuth ? { 'Proxy-Authorization': proxyAuth } : {}),
      },
    });

    proxyRequest.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`Proxy CONNECT failed with status ${response.statusCode ?? 'unknown'}`));
        return;
      }

      if (head.length > 0) {
        socket.unshift(head);
      }

      const secureSocket = tlsConnect({ socket, servername: targetUrl.hostname }, () => {
        const outboundHeaders = headersToObject(headers);
        const outbound = httpsRequest({
          host: targetUrl.hostname,
          port: targetPort,
          method: init.method || 'GET',
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers: outboundHeaders,
          createConnection: () => secureSocket,
        }, (responseMessage) => {
          const responseHeaders = new Headers();
          for (const [key, value] of Object.entries(responseMessage.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(key, item);
            } else if (typeof value === 'string') {
              responseHeaders.set(key, value);
            }
          }

          resolve(
            new Response(Readable.toWeb(responseMessage) as unknown as ReadableStream, {
              status: responseMessage.statusCode || 200,
              statusText: responseMessage.statusMessage || '',
              headers: responseHeaders,
            }),
          );
        });

        outbound.once('error', reject);

        if (requestBody) {
          outbound.end(requestBody);
        } else {
          outbound.end();
        }
      });

      secureSocket.once('error', reject);
    });

    proxyRequest.once('error', reject);
    proxyRequest.end();
  });
}

export function createLlmProxyFetch(configService: ConfigService): ProxyFetch {
  const { proxyUrl } = getLlmProxyDebugInfo(configService);
  if (!proxyUrl) {
    return (input, init) => fetch(input, init);
  }

  const parsedProxyUrl = new URL(proxyUrl);
  return async (input, init) => {
    const targetUrl = toRequestUrl(input);
    if (targetUrl.protocol !== 'https:') {
      return fetch(input, init);
    }

    return sendViaProxy(targetUrl, init ?? {}, parsedProxyUrl);
  };
}