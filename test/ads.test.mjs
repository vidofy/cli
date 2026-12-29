/**
 * `vidofy ads`, against a server that is only this file.
 *
 * NO NETWORK and no account: the program is pointed at 127.0.0.1, where a stub answers
 * in the shapes the site does and records what arrives. It proves what this program
 * owns — the stream each line goes to, the exit codes, and above all how many times an
 * ad is paid for. It cannot prove a field name is right on the wire; only the real
 * server can, and that is checked by hand before a release.
 *
 * The cases run at once: two of them wait on purpose, for a lost answer and for an ad
 * that is still being made.
 */

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ENTRY, report, stub } from './stub.mjs';

const hex = (c) => c.repeat(32);
const [PRODUCT, QUOTE, AD] = [hex('a'), hex('c'), hex('d')];

const CATALOG = {
    styles: [
        { slug: 'ugc-review', name: 'UGC Review', line: 'A review.', description: 'About it.', presenter: 'required',
          durations: { min: 8, max: 20, default: 15 }, aspect_ratios: ['9:16', '16:9'] },
        { slug: 'showcase', name: 'Showcase', line: 'The product.', description: '', presenter: 'none',
          durations: { min: 4, max: 10, default: 8 }, aspect_ratios: ['16:9'] },
    ],
    options: { durations: [4, 8, 10, 15, 20], aspect_ratios: ['9:16', '16:9'], tiers: ['standard'], languages: [{ code: 'en', name: 'English' }] },
    hooks: [], settings: [],
    presenters: [{ id: 12, name: 'Mia', line: 'Warm\tand calm', gender: 'woman' }],
    gallery: [{ id: 'g1', style: { slug: 'ugc-review' }, product_kind: 'lamp', duration: 15, aspect_ratio: '9:16', video_url: 'https://example.com/a.mp4' }],
};
const ad = (state, more = {}) => ({
    id: AD, state, style: { name: 'UGC Review' }, product: { name: 'Lamp' }, presenter: { name: 'Mia' },
    duration: 15, aspect_ratio: '9:16', language: 'en', coins: 104, created_at: '2026-01-01 00:00:00', ...more,
});

/** One stub site, with the catalogue every ad command reads. */
const site = (routes = {}) => stub('ads', { 'GET ads/catalog': { data: CATALOG }, ...routes });

const quote = (more = {}) => ({ data: { quote: QUOTE, expires_in: 900, coins: 104, balance: 500, enough: true, style: 'ugc-review', duration: 15, aspect_ratio: '9:16', language: 'en', mode: 'write', words: { min: 33, max: 39 }, ...more } });
const CREATE = ['create', '--style', 'ugc-review', '--product', PRODUCT, '--presenter', '12'];

const cases = {
    async 'a mistake in the command: exit 2, and nothing is sent'(ok) {
        const s = await site();
        try {
            for (const [args, word] of [
                [[], 'Which one'], [['nonsense'], 'Unknown subcommand'], [['create'], '--style'], [['create', '--style', 'x'], '--product'],
                [[...CREATE, '--presentor', '3'], '--presentor'], [[...CREATE, '--script'], 'needs a value'], [[...CREATE, '--script', '--wait'], 'needs a value'],
                [[...CREATE, '--style', 'other'], 'twice'], [[...CREATE, '--seconds', 'long'], '--seconds'], [[...CREATE, 'stray'], 'stray'],
                [['create', '--quote', QUOTE, '--script', 'x'], '--script'], [['create', '--quote', QUOTE, '--dry-run'], '--dry-run'], [['create', '--quote', 'abc'], 'not a quote'], [[...CREATE, '--output', 'x.mp4'], '--wait'], [[...CREATE, '\u2014wait'], 'two plain dashes'],
                [['get'], 'Which ad'], [['get', '8446935260421334812574237'], 'generate get'], [['add-product', '--photo', 'a.jpg'], '--name'], [['add-product', '--name', 'x'], '--photo'],
                [['add-product', '--name', 'x', '--link-photo', '0'], 'go together'], [['add-product', '--name', 'x', '--link-token', 't', '--link-photo', 'first'], 'number'],
            ]) {
                const r = await s.run(args);
                ok(r.code === 2 && r.out === '' && r.err.includes(word), `ads ${args.join(' ').replaceAll(PRODUCT, '<id>').replaceAll(QUOTE, '<quote>')}`, `exit ${r.code}: ${r.err.slice(0, 120)}`);
            }
            ok(s.seen.length === 0, 'no request left the machine', String(s.seen.length));
        } finally { s.close(); }
    },

    async 'choosing'(ok) {
        const s = await site({ 'GET ads/products': { data: { products: [{ id: PRODUCT, name: 'Lamp', photos: [1, 2] }], max: 50 } }, 'GET ads/my': { data: { ads: [ad('done'), ad('failed', { id: hex('e') })] } } });
        try {
            ok((await s.run(['styles'])).out === 'ugc-review\nshowcase\n', 'styles: one slug a line on stdout');
            const one = await s.run(['style', 'ugc-review']);
            const facts = one.out.trim().split('\n').map((l) => l.split('\t'));
            ok(facts.find((f) => f[0] === 'seconds')[1] === '8,10,15,20', 'style: the lengths it can really be', one.out);
            ok(facts.some((f) => f[0] === 'presenter' && f[1] === '12' && f[2] === 'Mia' && f.length === 4), 'its presenters, one a line, the id second', one.out);
            ok(facts.some((f) => f[0] === 'template' && f[1] === 'g1'), 'and its templates');
            ok((await s.run(['products'])).out === `${PRODUCT}\n`, 'products: the ids');
            ok((await s.run(['list'])).out === `${AD}\n${hex('e')}\n`, 'list: the latest ads');
            const none = await s.run(['style', 'nope']);
            ok(none.code === 1 && none.err.includes('ugc-review, showcase') && none.out === '', 'an unknown style names the ones there are', none.err);
        } finally { s.close(); }
    },

    async 'a product from the disk, signed in through the browser'(ok) {
        let lost = false;
        const s = await site({ 'POST ads/products': () => (lost ? 'drop' : { data: { product: { id: PRODUCT, name: 'Lamp', photos: [1] } } }) });
        try {
            writeFileSync(join(s.home, 'lamp.jpg'), Buffer.from([0xff, 0xd8, 0xff, 1, 2]));
            const r = await s.run(['add-product', '--name', 'Lamp', '--photo', 'lamp.jpg', '--photo', './lamp.jpg', '--feature', 'Warm', '--feature', 'Small'], { signedIn: true });
            const body = s.seen[0]?.body ?? '';
            ok(r.code === 0 && r.out === `${PRODUCT}\n`, 'the new product\'s id is the answer', r.err);
            ok((body.match(/name="photos\[\]"; filename="lamp\.jpg"/g) ?? []).length === 2 && body.includes('["Warm","Small"]'), 'both photos and both points are sent');
            lost = true;
            const again = await s.run(['add-product', '--name', 'Lamp', '--photo', 'lamp.jpg'], { signedIn: true });
            ok(again.code === 1 && s.count('POST ads/products') === 2 && again.err.includes('vidofy ads products') && !again.err.includes('list_products'), 'a lost answer: sent once, and says to look first', again.err);
        } finally { s.close(); }
    },

    async 'the price'(ok) {
        let poor = false;
        let branded = {};
        const s = await site({ 'POST ads/quote': () => quote(Object.keys(branded).length ? branded : poor ? { balance: 20, enough: false } : {}) });
        try {
            const r = await s.run([...CREATE, '--seconds', '15', '--aspect-ratio', '9:16', '--script=--Listen.', '--dry-run']);
            const f = s.form('POST ads/quote');
            ok(r.code === 0 && r.out === '104\n', '--dry-run: the number, and only the number', r.out + r.err);
            ok(r.err.includes(`--quote ${QUOTE}`), 'and how to make exactly that ad');
            ok(f.get('avatar') === '12' && f.get('duration') === '15' && f.get('aspect_ratio') === '9:16' && f.get('script') === '--Listen.' && !f.has('request'), 'every choice arrives, and nothing that was not chosen', s.seen[0]?.body);
            ok(!f.has('brand') && !r.err.includes('brand'), 'no brand: nothing is said of one');
            branded = { brand: { id: hex('b'), name: 'SELVANE', end_card: true, end_card_seconds: 2 } };
            const b = await s.run([...CREATE, '--dry-run']);
            ok(b.out === '104\n' && b.err.includes('For the brand SELVANE, with its end card: 2 seconds more') && b.err.includes('--no-brand'), 'a brand: said before anything is paid, with how to go without', b.err);
            await s.run([...CREATE, '--no-brand', '--dry-run']);
            ok(new URLSearchParams(s.seen.at(-1).body).get('brand') === '0', '--no-brand asks for the ad without it');
            branded = {};
            poor = true;
            const short = await s.run([...CREATE, '--wait']);
            ok(short.code === 1 && short.out === '' && short.err.includes('20 credits') && short.err.includes('/pricing'), 'a balance that is too low stops before the ad', short.err);
            ok(s.count('POST ads/submit') === 0, 'nothing was submitted by either');
        } finally { s.close(); }
    },

    async 'made, waited for, saved'(ok) {
        const s = await site({
            'POST ads/quote': quote(),
            'POST ads/submit': { data: { ad: ad('making', { sent_at: 1 }) } },
            [`GET ads/my/${AD}`]: (_h, n) => ({ data: { ad: n === 0 ? ad('making') : ad('done', { video_url: `${s.base}/file/video.mp4?sig=1` }) } }),
            'GET /file/video.mp4': { bytes: Buffer.from('MP4') },
        });
        try {
            const id = await s.run(CREATE);
            ok(id.code === 0 && id.out === `${AD}\n` && s.form('POST ads/submit').get('quote') === QUOTE, 'without --wait: the id, bare', id.out + id.err);
            ok(id.err.indexOf(`--quote ${QUOTE}`) > -1, 'the code was printed before it was spent');
            const file = await s.run([...CREATE, '--wait', '--output', 'out/ad.mp4']);
            ok(file.code === 0 && file.last.endsWith(join('out', 'ad.mp4')) && file.out.trim() === file.last && existsSync(file.last) && readFileSync(file.last, 'utf8') === 'MP4', '--wait: the saved path is the only line', file.out + file.err);
            const later = await s.run(['get', AD]);
            ok(later.out.split('\n')[0] === 'success' && later.last.endsWith(`vidofy-${AD}.mp4`), 'get: the state, then the path', later.out + later.err);
        } finally { s.close(); }
    },

    async 'a lost answer is never a second ad'(ok) {
        const s = await site({
            'POST ads/quote': quote(),
            'POST ads/submit': (_h, n) => (n === 0 ? 'drop' : { data: { ad: ad('making') } }),
        });
        try {
            const r = await s.run(CREATE);
            const sent = s.seen.filter((x) => x.key === 'POST ads/submit').map((x) => new URLSearchParams(x.body).get('quote'));
            ok(r.code === 0 && r.out === `${AD}\n`, 'the ad is found again', r.err);
            ok(sent.length === 2 && sent[0] === sent[1] && s.count('POST ads/quote') === 1, 'by the same code, priced once', JSON.stringify(sent));
            const before = s.count('POST ads/quote');
            const q = await s.run(['create', '--quote', QUOTE]);
            ok(q.code === 0 && q.out === `${AD}\n` && s.count('POST ads/quote') === before, '--quote finishes one that was cut short, without a new price', q.err);
        } finally { s.close(); }
    },

    async 'a quote sent again'(ok) {
        let state = 'done';
        const s = await site({
            'POST ads/submit': () => ({ data: { ad: ad(state, { video_url: `${s.base}/file/v.mp4`, error: 'The script was refused.' }) } }),
            [`GET ads/my/${AD}`]: () => ({ data: { ad: ad('done', { video_url: `${s.base}/file/v.mp4`, original_download_url: `${s.base}/file/plain.mp4`, end_card: 'ready' }) } }),
            'GET /file/plain.mp4': { bytes: Buffer.from('PLAIN') },
            'GET /file/v.mp4': { bytes: Buffer.from('MP4') },
        });
        try {
            const r = await s.run(['create', '--quote', QUOTE, '--wait', '--output', './']);
            ok(r.code === 0 && r.last.endsWith(`vidofy-${AD}.mp4`) && r.err.includes('Nothing was charged again'), 'whose ad is ready: says so, and saves it', r.out + r.err);
            const kept = await s.run(['get', AD, '--without-end-card', '--output', './']);
            ok(kept.code === 0 && kept.last.endsWith(`vidofy-${AD}-original.mp4`) && readFileSync(kept.last, 'utf8') === 'PLAIN' && !kept.err.includes('no end card'), 'without its end card: the ad as it was made, under another name', kept.out + kept.err);
            state = 'failed';
            const f = await s.run(['create', '--quote', QUOTE]);
            ok(f.code === 1 && f.out === '' && f.err.includes('The script was refused.'), 'whose ad failed: does not say "Started"', f.err);
        } finally { s.close(); }
    },

    async 'an answer lost, then "expired"'(ok) {
        const s = await site({ 'POST ads/quote': quote(), 'POST ads/submit': (_h, n) => (n === 0 ? 'drop' : { http: 410, error: 'QUOTE_EXPIRED', message: 'This price has expired.' }) });
        try {
            const r = await s.run(CREATE);
            ok(r.code === 1 && r.err.includes('vidofy ads list') && !/Nothing was charged/.test(r.err), 'never says nothing was charged: the first try may have been', r.err);
        } finally { s.close(); }
    },

    async 'refusals, in this program\'s words'(ok) {
        let error = 'QUOTE_EXPIRED';
        let http = 410;
        const s = await site({ 'POST ads/quote': quote(), 'POST ads/submit': () => ({ http, error, message: 'Refused.' }), [`GET ads/my/${AD}`]: { data: { ad: ad('failed', { error: 'The script was refused.' }) } } });
        try {
            for ([error, http] of [['QUOTE_EXPIRED', 410], ['PRICE_CHANGED', 409], ['AD_START_FAILED', 503]]) {
                const before = s.count('POST ads/submit');
                const r = await s.run(CREATE);
                ok(r.code === 1 && r.out === '' && s.count('POST ads/submit') === before + 1 && !/price_ad|make_ad|get_ad/.test(r.err), `${error}: sent once, no word of another program`, r.err);
            }
            const failed = await s.run(['get', AD, '--wait']);
            ok(failed.code === 1 && failed.err.includes('The script was refused.') && failed.err.includes('returned'), 'an ad that failed: why, and that the credits came back', failed.err);
            const gone = await s.run(['get', hex('f'), '--wait']);
            ok(gone.code === 1 && s.count(`GET ads/my/${hex('f')}`) === 1, 'an ad that is not there is not waited for', gone.err);
        } finally { s.close(); }
    },

    async 'closed, and signed out'(ok) {
        const s = await site({ 'GET ads/catalog': { http: 404, error: 'ADS_UNAVAILABLE', message: 'AI Ads are not available right now.' } });
        try {
            const r = await s.run(['styles']);
            ok(r.code === 1 && r.out === '' && r.err.includes('not available right now'), 'a closed area says so', r.err);
        } finally { s.close(); }
        const home = mkdtempSync(join(tmpdir(), 'vidofy-ads-'));
        const code = await new Promise((done) => spawn(process.execPath, [ENTRY, 'ads', 'styles'], { env: { PATH: process.env.PATH, HOME: home, VIDOFY_CONFIG_DIR: home } }).on('close', done));
        rmSync(home, { recursive: true, force: true });
        ok(code === 3, 'exit 3 when not signed in', String(code));
    },
};

await report(cases);
