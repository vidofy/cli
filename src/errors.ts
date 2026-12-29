/** The kinds of failure this program tells apart. */

import { VidofyError } from '@vidofy/mcp/backend';

/**
 * A mistake in the command itself: exit 2, and nothing was spent.
 *
 * Thrown rather than returned so it can come from any depth, and printed in one place
 * (index.ts) so every command says it the same way.
 */
export class UsageError extends Error {}

/**
 * The server understood and said no: asking again would say it again. A dropped
 * connection, a busy server or a rate limit are not this, and a wait goes on past them.
 */
export function isFinal(err: unknown): boolean {
    const http = err instanceof VidofyError ? err.httpStatus ?? 0 : 0;
    return http >= 400 && http < 500 && http !== 408 && http !== 429;
}

/** `--flag` with something that is not a flag's shape: "—wait" with one long dash is the usual one. */
export function strayWord(word: string): UsageError {
    return new UsageError(
        /^[-\u2010-\u2015\u2212]/.test(word)
            ? `"${word}" is not a flag: flags start with two plain dashes, --like-this.`
            : `Did not expect "${word}" here. Put quotes around a text with spaces.`
    );
}
