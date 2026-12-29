/**
 * A server that is only this file, and the program run against it.
 *
 * It answers in the shapes the site does and records what arrives, so a test can count
 * requests and read the fields as they were sent. No network and no account.
 */

import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ENTRY = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'index.js');

/**
 * `routes` maps "METHOD path" to an answer, or to a function of (request, how many of
 * them came before). An answer is {data} in the usual envelope, {raw} as it stands,
 * {http, error, message} for a refusal, {bytes} for a file, or 'drop' for a lost answer.
 */
export async function stub(command, routes) {
    const seen = [];
    const server = createServer((req, res) => {
        const chunks = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
            const path = new URL(req.url, 'http://x').pathname.replace('/app/v1/', '');
            const key = `${req.method} ${path}`;
            const before = seen.filter((s) => s.key === key).length;
            const hit = { key, body: Buffer.concat(chunks).toString('latin1'), headers: req.headers };
            seen.push(hit);
            const answer = typeof routes[key] === 'function' ? routes[key](hit, before) : routes[key];
            if (answer === 'drop') return req.socket.destroy();
            if (answer?.bytes) { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(answer.bytes); }
            res.writeHead(answer?.http ?? (answer ? 200 : 404), { 'content-type': 'application/json' });
            if (answer?.raw) return res.end(JSON.stringify(answer.raw));
            res.end(JSON.stringify(answer && !answer.error
                ? { success: true, status: 'success', data: answer.data }
                : { success: false, status: 'error', error: answer?.error ?? 'NO_ROUTE', message: answer?.message ?? 'no route' }));
        });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${server.address().port}`;
    const home = mkdtempSync(join(tmpdir(), 'vidofy-cli-'));
    return {
        base, home, seen,
        count: (key) => seen.filter((s) => s.key === key).length,
        form: (key) => new URLSearchParams(seen.find((s) => s.key === key)?.body ?? ''),
        run: (args, { signedIn = false } = {}) => new Promise((done) => {
            if (signedIn) {
                writeFileSync(join(home, 'credentials.json'), JSON.stringify({ token: 'vmt_stored', baseUrl: base }), { mode: 0o600 });
            }
            const child = spawn(process.execPath, [ENTRY, command, ...args], {
                cwd: home,
                env: { PATH: process.env.PATH, HOME: home, VIDOFY_CONFIG_DIR: home, NO_COLOR: '1', ...(signedIn ? {} : { VIDOFY_TOKEN: 'vmt_test', VIDOFY_API_BASE: base }) },
            });
            let [o, e] = ['', ''];
            child.stdout.on('data', (c) => { o += c; });
            child.stderr.on('data', (c) => { e += c; });
            child.on('close', (code) => done({ code, out: o, err: e, last: o.trim().split('\n').pop() }));
        }),
        close: () => { server.closeAllConnections?.(); server.close(); rmSync(home, { recursive: true, force: true }); },
    };
}

/** Run every case at once, print them in order, and exit 1 when anything failed. */
export async function report(cases) {
    let pass = 0;
    let fail = 0;
    const lines = new Map(Object.keys(cases).map((name) => [name, []]));
    await Promise.all(Object.entries(cases).map(async ([name, run]) => {
        const ok = (condition, label, detail = '') => {
            if (condition) pass++; else fail++;
            lines.get(name).push(`  ${condition ? 'PASS' : 'FAIL'} ${label}${!condition && detail !== '' ? `  — ${detail}` : ''}`);
        };
        try { await run(ok); } catch (e) { ok(false, 'the case itself', e.stack); }
    }));
    for (const [name, out] of lines) console.log([`=== ${name} ===`, ...out].join('\n'));
    console.log('========================================');
    console.log(`${pass} passed, ${fail} failed`);
    process.exit(fail === 0 ? 0 : 1);
}
