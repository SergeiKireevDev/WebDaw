// The one HTTP client, typed from the OpenAPI spec (schema.d.ts is generated from
// api/openapi.yaml). People are identified by the session cookie, so every request carries it.
import createClient, { type Middleware } from 'openapi-fetch';
import type { components, paths } from './schema';

export type Schemas = components['schemas'];
export type User = Schemas['User'];
export type ProjectInfo = Schemas['ProjectInfo'];
export type Member = Schemas['Member'];
export type Sample = Schemas['Sample'];
export type Role = Schemas['Role'];
export type AuthConfig = Schemas['AuthConfig'];

/** A refused or failed request, with its HTTP status. */
export class HttpError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
/** Raised when the server says the session is missing or expired. */
export class NotAuthorised extends HttpError {
  constructor(message: string) { super(message, 401); }
}

let onUnauthorised: () => void = () => {};
/** What to do when a request comes back 401 (the app sends the browser to the sign-in page). */
export function setUnauthorisedHandler(fn: () => void) { onUnauthorised = fn; }

const auth: Middleware = {
  onResponse({ response, request }) {
    // /api/me answers 401 for anyone signed out: that is a state, not an error to act on
    if (response.status === 401 && !new URL(request.url).pathname.endsWith('/api/me')) onUnauthorised();
    return response;
  },
};

// fetch is looked up on each call (not captured once), so a polyfill or instrumentation installed later applies
export const client = createClient<paths>({ baseUrl: location.origin, credentials: 'include', fetch: (req: Request) => globalThis.fetch(req) });
client.use(auth);

/** The data of a response, or an Error with the server's `{error}` message. */
export async function ok<T>(p: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
  const { data, error, response } = await p;
  if (response.status === 401) throw new NotAuthorised((error as { error?: string } | undefined)?.error || 'not signed in');
  if (error !== undefined || !response.ok) {
    const msg = (error as { error?: string } | undefined)?.error;
    throw new HttpError(msg || (typeof error === 'string' && error) || response.statusText || `request failed (${response.status})`, response.status);
  }
  return data as T;
}

/** Send raw bytes (WAV files) as the request body. */
export const binary = (body: Blob | ArrayBuffer) => ({
  body: body as unknown as string,
  bodySerializer: (b: unknown) => b as BodyInit,
  headers: { 'Content-Type': 'application/octet-stream' },
});
