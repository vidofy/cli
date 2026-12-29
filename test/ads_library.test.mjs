/**
 * `vidofy ads`: products from a page, people and brands, against a server that is only
 * this file (see ads.test.mjs). No network, no account, nothing spent.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { report, stub } from './stub.mjs';

const hex = (c) => c.repeat(32);
const [PRODUCT, PERSON, BRAND] = [hex('a'), hex('c'), hex('b')];
const JPG = Buffer.from([0xff, 0xd8, 0xff, 1, 2]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 7]);

const site = (routes = {}) => stub('ads', routes);
const person = (state, more = {}) => ({ id: PERSON, name: 'Maya', gender: 'female', age: '30s', description: '', state, error: '', photo_url: null, thumb_url: null, ...more });
const way = (coins) => ({ resolutions: [{ value: '1K', coins_by_aspect: { '9:16': coins, '1:1': coins } }, { value: '2K', coins_by_aspect: { '9:16': coins + 2, '1:1': coins + 2 } }], aspects: ['9:16', '1:1'], default_resolution: '1K', default_aspect: '9:16' });
const PEOPLE = {
    'GET ads/people': (_h, n) => ({ data: n === 0 ? { people: [person('ready')], more: true, next_offset: 24 } : { people: [person('making', { id: hex('d'), name: 'Leo' })], more: false, next_offset: null } }),
    'GET ads/people/options': { data: { options: { text: way(5), images: way(6), max_refs: 4, genders: ['female', 'male'], ages: ['30s'] } } },
};
const brand = (more = {}) => ({ id: BRAND, name: 'SELVANE', pronunciation: '', website: 'https://selvane.com', about: 'Skincare.', audience: '', tone: 'calm', say: [], avoid: ['miracle'], closing: '', colors: [], logo: 'https://x/l', logo_light: false, end_card: true, person: null, ...more });
const facts = (out) => out.trim().split('\n').map((l) => l.split('\t'));

const cases = {
    async 'a mistake in the command: exit 2, and nothing is sent'(ok) {
        const s = await site();
        try {
            for (const [args, word] of [
                [['read-product'], 'What should be read'], [['read-product', 'https://x', '--brand', BRAND], '--save'], [['edit-product'], 'Which product'], [['edit-product', PRODUCT], 'What should change'],
                [['edit-product', 'lamp', '--name', 'x'], 'not a product'], [['delete-product', PRODUCT], '--yes'], [['delete-person', PERSON], '--yes'], [['delete-brand', BRAND], '--yes'], [['delete-brand', '--yes'], 'Which brand'],
                [['add-person', '--gender', 'female', '--age', '30s'], '--name'], [['add-person', '--name', 'M', '--gender', 'x', '--age', '30s'], '--gender'], [['add-person', '--name', 'M', '--gender', 'male'], '--age'],
                [['add-person', '--name', 'M', '--gender', 'male', '--age', '30s', '--take', '0'], '--take'], [['add-person', '--name', 'M', '--gender', 'male', '--age', '30s', '--output', 'x'], '--wait'],
                [['read-brand'], 'Which website'], [['add-brand', '--tone', 'x'], '--name'], [['add-brand', '--name', 'x', '--end-card'], '--logo'], [['add-brand', '--name', 'x', '--remove-logo'], '--remove-logo'],
                [['edit-brand', BRAND], 'What should change'], [['edit-brand', BRAND, '--end-card', '--no-end-card'], 'not both'], [['try-brand'], 'Which brand'], [['people', 'x'], 'x'],
            ]) {
                const r = await s.run(args);
                ok(r.code === 2 && r.out === '' && r.err.includes(word), `ads ${args.join(' ').replace(/[0-9a-f]{32}/g, '<id>')}`, `exit ${r.code}: ${r.err.slice(0, 160)}`);
            }
            const h = await s.run(['--help']);
            ok(h.code === 0 && h.err.includes('add-person') && h.err.includes('read-brand'), '--help shows them');
            ok(s.seen.length === 0, 'no request left the machine', String(s.seen.length));
        } finally { s.close(); }
    },

    async 'a product from its page'(ok) {
        const draft = { token: hex('e'), host: 'shop', name: 'Lamp', description: 'Warm\nand calm', features: ['Oak', 'Dimmable'], photos: [{ n: 0, url: 'https://shop/0' }, { n: 1, url: 'https://shop/1' }, { n: 2, url: 'https://shop/2' }], suggested: [2, 0], photos_message: '', expires_in: 1800 };
        const s = await site({
            'POST ads/products/link': () => ({ data: { draft } }), 'POST ads/products/describe': { data: { text: { name: 'Lamp', description: 'A lamp', features: [] }, photos_message: '' } },
            'POST ads/products': { data: { product: { id: PRODUCT, name: 'Lamp', photos: [1] } } }, [`POST ads/products/${PRODUCT}`]: { data: { product: { id: PRODUCT, name: 'Lamp 2' } } },
            [`DELETE ads/products/${PRODUCT}`]: { data: { deleted: true } },
        });
        try {
            const r = await s.run(['read-product', 'https://shop/lamp']);
            const f = facts(r.out);
            ok(r.code === 0 && f.find((x) => x[0] === 'description')[1] === 'Warm and calm' && f.filter((x) => x[0] === 'feature').length === 2 && f.filter((x) => x[0] === 'photo' && x[3] === 'suggested').map((x) => x[1]).join() === '0,2'
                && f.some((x) => x[0] === 'link_token' && x[1] === hex('e')) && s.count('POST ads/products') === 0, 'read: one fact a line, and nothing saved', r.out + r.err);
            const saved = await s.run(['read-product', 'https://shop/lamp', '--save', '--name', 'My Lamp', '--brand', BRAND]);
            const sent = s.form('POST ads/products');
            ok(saved.out === `${PRODUCT}\n` && sent.get('name') === 'My Lamp' && sent.get('link_photos') === '[2,0]' && sent.get('link_token') === hex('e') && sent.get('features') === '["Oak","Dimmable"]' && sent.get('brand') === BRAND, '--save: with the photos suggested, the name given, its brand', saved.err);
            writeFileSync(join(s.home, 'a.jpg'), JPG);
            const own = await s.run(['read-product', '--photo', 'a.jpg', '--save']);
            const bodies = s.seen.filter((x) => x.key === 'POST ads/products');
            ok(own.out === `${PRODUCT}\n` && bodies[1].body.includes('filename="a.jpg"') && !bodies[1].body.includes('link_token'), 'from photos: the same photos are saved', own.err);
            const e = await s.run(['edit-product', PRODUCT, '--name', 'Lamp 2', '--brand', 'none']);
            const ef = s.form(`POST ads/products/${PRODUCT}`);
            ok(e.out === `${PRODUCT}\n` && ef.get('brand') === '' && ef.has('brand') && !ef.has('description'), 'edit: only what was passed, and "none" takes the brand off', e.err);
            const d = await s.run(['delete-product', PRODUCT, '--yes']);
            ok(d.code === 0 && d.out === '' && s.count(`DELETE ads/products/${PRODUCT}`) === 1, 'delete, with --yes', d.err);
        } finally { s.close(); }
    },

    async 'the people'(ok) {
        const s = await site(PEOPLE);
        try {
            const r = await s.run(['people']);
            ok(r.out === `${PERSON}\n${hex('d')}\n` && r.err.includes('2 people') && r.err.includes('1K') && r.err.includes('5 credits') && r.err.includes('8 credits'), 'every page of them, and what a new one costs', r.out + r.err);
        } finally { s.close(); }
    },

    async 'making a person'(ok) {
        const answers = ['drop', { http: 201, data: { person: person('making'), charged: 7 } }];
        const s = await site({ ...PEOPLE, 'POST ads/people': (_h, n) => answers[n] ?? { data: { person: person('making'), charged: 0 } },
            [`GET ads/people/${PERSON}`]: () => ({ data: { person: person('ready', { photo_url: `${s.base}/file/maya.jpg?sig=1` }) } }), 'GET /file/maya.jpg': { bytes: JPG } });
        const who = ['add-person', '--name', 'Maya', '--gender', 'female', '--age', '30s', '--description', 'Curly hair', '--resolution', '2k'];
        try {
            const dry = await s.run([...who, '--dry-run']);
            ok(dry.out === '7\n' && s.count('POST ads/people') === 0, '--dry-run: the price of that size, and nothing asked for', dry.out + dry.err);
            const none = await s.run([...who, '--aspect-ratio', '21:9']);
            ok(none.code === 2 && none.err.includes('9:16, 1:1'), 'a shape there is not: names the ones there are', none.err);
            const r = await s.run([...who, '--wait', '--output', 'maya.jpg']);
            const sent = s.seen.filter((x) => x.key === 'POST ads/people').map((x) => new URLSearchParams(x.body));
            ok(r.code === 0 && r.last.endsWith('maya.jpg') && r.out.trim() === r.last && readFileSync(r.last).equals(JPG), 'made and saved: the path is the only line', r.out + r.err);
            ok(sent.length === 2 && sent[0].get('request_key') === sent[1].get('request_key') && sent[0].get('coins') === '7' && sent[0].get('resolution') === '2K' && sent[0].get('aspect_ratio') === '9:16', 'a lost answer: asked again under the same key, at the price shown', JSON.stringify(sent.map(String)));
            const again = await s.run(who);
            const other = await s.run([...who, '--take', '2']);
            const keys = s.seen.filter((x) => x.key === 'POST ads/people').map((x) => new URLSearchParams(x.body).get('request_key'));
            ok(again.out === `${PERSON}\n` && again.err.includes('Nothing was charged') && again.err.includes('--take 2') && keys[2] === keys[0] && keys[3] !== keys[0] && other.code === 0, 'the same command again: the same person; --take 2: another', again.err);
        } finally { s.close(); }
        const bad = await site({ ...PEOPLE, 'POST ads/people': { http: 409, error: 'PRICE_CHANGED', message: 'The price changed.' }, [`GET ads/people/${PERSON}`]: { data: { person: person('failed', { error: 'Refused.' }) } } });
        try {
            const r = await bad.run(who);
            ok(r.code === 1 && r.out === '' && r.err.includes('Nothing was charged') && !/list_ad_people|make_ad_person/.test(r.err) && bad.count('POST ads/people') === 1, 'a price that moved: nothing charged, in this program\'s words', r.err);
            const f = await bad.run(['person', PERSON]);
            ok(f.code === 1 && f.err.includes('Refused.') && f.err.includes('returned'), 'one that failed: why, and that the credits came back', f.err);
        } finally { bad.close(); }
        // The person of these details was deleted since: the same command never makes another one, so it says which one does.
        const gone = await site({ ...PEOPLE, 'POST ads/people': { http: 404, error: 'PERSON_NOT_FOUND', message: 'This person no longer exists.' } });
        try {
            const r = await gone.run([...who, '--take', '2']);
            ok(r.code === 1 && r.out === '' && r.err.includes('Nothing was charged') && r.err.includes('deleted') && r.err.includes('--take 3') && !/list_ad_people|make_ad_person|version/.test(r.err), 'one that was deleted since: what to type for another', r.err);
        } finally { gone.close(); }
    },

    async 'brands'(ok) {
        const draft = { host: 'selvane.com', name: 'SELVANE', pronunciation: '', website: 'https://selvane.com', about: 'Skincare.', audience: '', tone: 'calm', say: ['glow'], closing: '', colors: ['#1a73e8'],
            logos: [{ data: 'data:image/png;base64,' + PNG.toString('base64'), light: true }, { data: 'data:image/svg+xml;base64,PHN2Zy8+', light: false }] };
        let add = { data: { brand: brand() } };
        const s = await site({
            'GET ads/brands': { data: { brands: [brand()], count: 1, max: 100 } }, 'POST ads/brands/read': { data: { draft } }, 'POST ads/brands': () => add,
            'POST ads/brands/products': { data: { host: 'selvane.com', products: [{ name: 'Serum', url: 'https://selvane.com/s', image: '', known: true }] } },
            'POST ads/brands/example': { data: { lines: ['One.', 'Two.'] } }, [`POST ads/brands/${BRAND}`]: { data: { brand: brand({ end_card: false }) } }, [`DELETE ads/brands/${BRAND}`]: 'drop',
        });
        try {
            ok((await s.run(['brands'])).out === `${BRAND}\n`, 'the ids');
            const r = await s.run(['read-brand', 'selvane.com', '--output', 'logos']);
            const f = facts(r.out);
            const logo = f.find((x) => x[0] === 'logo');
            ok(f.filter((x) => x[0] === 'logo').length === 1 && logo[1].endsWith(join('logos', 'selvane.com-logo-1.png')) && existsSync(logo[1]) && readFileSync(logo[1]).equals(PNG) && logo[2].startsWith('light')
                && f.some((x) => x[0] === 'color' && x[1] === '#1a73e8') && s.form('POST ads/brands/read').get('pictures') === '1' && s.count('POST ads/brands') === 0, 'read: its facts, its logo as a file, nothing saved', r.out + r.err);
            const sells = await s.run(['read-brand', 'selvane.com', '--products']);
            ok(sells.out === 'product\thttps://selvane.com/s\tSerum\tsaved\n', 'what it sells, one a line', sells.out);
            const a = await s.run(['add-brand', '--name', 'SELVANE', '--logo', logo[1], '--end-card', '--avoid', 'miracle', '--avoid', 'cure', '--color', '#1a73e8', '--product', PRODUCT]);
            const body = s.seen.find((x) => x.key === 'POST ads/brands').body;
            ok(a.out === `${BRAND}\n` && body.includes('["miracle","cure"]') && body.includes('filename="selvane.com-logo-1.png"') && /name="end_card"\r\n\r\n1/.test(body) && body.includes(`["${PRODUCT}"]`), 'added, with that logo', a.err);
            const e = await s.run(['edit-brand', BRAND, '--no-end-card', '--presenter', 'none']);
            const ef = s.form(`POST ads/brands/${BRAND}`);
            ok(e.code === 0 && ef.get('end_card') === '0' && ef.get('person') === '' && !ef.has('products') && !ef.has('say'), 'edit: only what was passed', e.err);
            ok((await s.run(['try-brand', BRAND, '--tone', 'loud'])).out === 'One.\nTwo.\n' && s.form('POST ads/brands/example').get('about') === 'Skincare.' && s.form('POST ads/brands/example').get('tone') === 'loud', 'its voice, with one thing changed');
            add = 'drop';
            const lost = await s.run(['add-brand', '--name', 'X']);
            const gone = await s.run(['delete-brand', BRAND, '--yes']);
            ok(lost.code === 1 && lost.err.includes('vidofy ads brands') && !lost.err.includes('list_brands') && gone.code === 1 && gone.err.includes('vidofy ads brands') && s.count(`DELETE ads/brands/${BRAND}`) === 1, 'no answer to adding or deleting: once, and where to look', lost.err + gone.err);
        } finally { s.close(); }
    },
};

await report(cases);
