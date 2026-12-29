/**
 * Saving a finished file, for every command that ends in one.
 *
 * Shared by `generate` and `ads` so that one promise has one implementation: the
 * absolute path is the LAST LINE on stdout, whatever made the file.
 */

import { stat, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname, basename, extname, join } from 'node:path';
import type { Config } from '@vidofy/mcp/config';
import { out, note, ok } from './ui.js';

/**
 * Download the output and print its absolute path LAST.
 *
 * The ordering in this function is the published contract: every note() goes to
 * stderr, and the single out() is the final thing written to stdout. Anything
 * added after that out() breaks `HERO=$(vidofy generate create … --wait)` for
 * every script already written against it.
 *
 * By now the file is made and paid for. So a failure here is never the end of it: the
 * message carries `again`, the command that fetches the same file without paying.
 */
export async function saveFile(
    cfg: Config,
    url: string,
    outputFlag: string | undefined,
    id: string,
    again: string
): Promise<number> {
    if (url === '') {
        note('Finished, but the result carried no file URL.');
        return 1;
    }

    let target: string;
    try {
        target = await targetOf(outputFlag, defaultFilename(url, id));
        await mkdir(dirname(target), { recursive: true });

        const res = await fetch(url, { headers: { 'user-agent': cfg.userAgent } });
        if (!res.ok) throw new Error(`the download answered HTTP ${res.status}`);
        await writeFile(target, Buffer.from(await res.arrayBuffer()));
    } catch (err) {
        throw new Error(
            `It is ready, but it could not be saved: ${err instanceof Error ? err.message : String(err)}\n`
            + `  Get it, without paying again: ${again}`
        );
    }

    ok(`Saved ${basename(target)}`);
    out(target);            // ← LAST LINE ON STDOUT. Nothing may follow it.
    return 0;
}

/** Where to write: the path given, or the generated name inside it when it is a directory. */
async function targetOf(outputFlag: string | undefined, name: string): Promise<string> {
    if (outputFlag === undefined) return resolve(name);
    const path = resolve(outputFlag);
    const isDirectory = /[\\/]$/.test(outputFlag)
        || await stat(path).then((s) => s.isDirectory(), () => false);
    return isDirectory ? join(path, name) : path;
}

/** `vidofy-<id>.<ext>` — the id so two runs in one directory cannot collide. */
function defaultFilename(url: string, id: string): string {
    let ext = '';
    try { ext = extname(new URL(url).pathname); } catch { /* not a parseable URL */ }
    if (ext === '' || ext.length > 6) ext = '.bin';
    return `vidofy-${id}${ext}`;
}
