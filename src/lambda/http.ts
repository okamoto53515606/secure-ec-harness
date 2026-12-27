import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from 'aws-lambda';
import { DomainError, errorName, log } from '../shared/log';

const MAX_BODY = 4096;

const reply = (statusCode: number, body: unknown): APIGatewayProxyStructuredResultV2 => ({
  statusCode,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  body: JSON.stringify(body),
});

/** Public Function URL handler. Only JSON POSTs on known paths; no CORS headers are ever sent. */
export function jsonRoutes(routes: Record<string, (body: unknown) => Promise<unknown>>) {
  return async (event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> => {
    const route = routes[event.rawPath];
    if (!route || event.requestContext.http.method !== 'POST') return reply(404, { error: 'not_found' });
    // Requiring JSON blocks cross-site form posts.
    if (!event.headers['content-type']?.startsWith('application/json')) {
      return reply(415, { error: 'unsupported_media_type' });
    }
    const raw = event.isBase64Encoded ? Buffer.from(event.body ?? '', 'base64').toString() : (event.body ?? '');
    if (raw.length > MAX_BODY) return reply(413, { error: 'too_large' });
    try {
      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        throw new DomainError('invalid_request', 'invalid JSON');
      }
      return reply(200, await route(body));
    } catch (error) {
      if (error instanceof DomainError) return reply(error.status, { error: error.code, details: error.details });
      log('request_failed', { path: event.rawPath, error: errorName(error) });
      return reply(500, { error: 'internal_error' });
    }
  };
}
