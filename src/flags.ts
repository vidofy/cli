/**
 * The flags of the `ads` commands.
 *
 * ── Unknown flags are refused ───────────────────────────────────────────────
 * `--presentor 12` is a typo, and passing over it in silence would charge for an ad
 * with nobody in it.
 */

import { strayWord, UsageError } from './errors.js';

export type Kind = 'one' | 'many' | 'bare';

/**
 * Read the flags a subcommand takes, and refuse the rest.
 *
 * `--aspect-ratio` and `--aspect_ratio` are the same flag. A value that itself starts
 * with two dashes is written `--script="--…"`.
 */
export function parse(argv: readonly string[], spec: Record<string, Kind>, wordsAllowed = 0): {
    words: string[];
    has(name: string): boolean;
    one(name: string): string | undefined;
    many(name: string): readonly string[];
} {
    const found = new Map<string, string[]>();
    const words: string[] = [];
    const kindOf = (name: string): Kind | undefined => (Object.hasOwn(spec, name) ? spec[name] : undefined);

    for (let i = 0; i < argv.length; i++) {
        const a = argv[i] ?? '';
        if (!a.startsWith('--')) {
            if (words.length >= wordsAllowed) throw strayWord(a);
            words.push(a);
            continue;
        }
        const eq = a.indexOf('=');
        const typed = eq > 0 ? a.slice(0, eq) : a;
        const raw = typed.slice(2);
        const name = [raw, raw.replace(/-/g, '_')].find((n) => kindOf(n) !== undefined);
        if (name === undefined) {
            const known = Object.keys(spec);
            throw new UsageError(`Unknown flag ${typed}.` + (known.length > 0 ? ` It takes: ${known.map((k) => '--' + k).join(' ')}` : ''));
        }
        const kind = kindOf(name);
        if (kind === 'bare') {
            if (eq > 0) throw new UsageError(`${typed} takes no value.`);
            found.set(name, []);
            continue;
        }
        const next = argv[i + 1];
        const value = eq > 0 ? a.slice(eq + 1) : next !== undefined && !next.startsWith('--') ? (i++, next) : undefined;
        if (value === undefined || value.trim() === '') throw new UsageError(`${typed} needs a value.`);
        const before = found.get(name);
        if (before !== undefined && kind === 'one') throw new UsageError(`${typed} was given twice.`);
        found.set(name, [...(before ?? []), value]);
    }
    return {
        words,
        has: (n) => found.has(n),
        one: (n) => found.get(n)?.[0],
        many: (n) => found.get(n) ?? [],
    };
}
