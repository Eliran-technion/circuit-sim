/**
 * The page's end of the local build service (SPEC 4.3, 7.2): sends the sketch, gets the
 * compiled program back. The service runs only when the user starts it, so it is reached
 * only when Build is pressed, never at start-up.
 */

/** Where the service listens: tools/build-service, `npm run build-service`. */
export const BUILD_SERVICE_URL =
  (import.meta.env.VITE_BUILD_SERVICE_URL as string | undefined) ?? 'http://127.0.0.1:3220';

export interface CompilerMessage {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

export type BuildOutcome =
  | {
      readonly kind: 'built';
      readonly hex: string;
      readonly log: string;
      readonly messages: readonly CompilerMessage[];
    }
  | { readonly kind: 'failed'; readonly log: string; readonly messages: readonly CompilerMessage[] }
  /** The service could not be reached, or refused the request. */
  | { readonly kind: 'unavailable'; readonly reason: string };

export const SERVICE_MISSING =
  'The build service is not running. Start it in a terminal with "npm run build-service" (it needs arduino-cli), or upload a compiled .hex file instead.';

export async function buildSketch(
  board: string,
  files: readonly { name: string; content: string }[],
  fetcher: typeof fetch = fetch,
): Promise<BuildOutcome> {
  let response: Response;
  try {
    response = await fetcher(`${BUILD_SERVICE_URL}/build`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ board, files }),
    });
  } catch {
    return { kind: 'unavailable', reason: SERVICE_MISSING };
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return {
      kind: 'unavailable',
      reason: `The build service answered ${String(response.status)} without a result.`,
    };
  }
  const result = body as {
    ok?: unknown;
    hex?: unknown;
    log?: unknown;
    messages?: unknown;
    error?: unknown;
  };
  if (!response.ok) {
    return {
      kind: 'unavailable',
      reason:
        typeof result.error === 'string'
          ? result.error
          : `The build service answered ${String(response.status)}.`,
    };
  }
  const log = typeof result.log === 'string' ? result.log : '';
  const messages = Array.isArray(result.messages) ? (result.messages as CompilerMessage[]) : [];
  if (result.ok === true && typeof result.hex === 'string') {
    return { kind: 'built', hex: result.hex, log, messages };
  }
  return { kind: 'failed', log, messages };
}
