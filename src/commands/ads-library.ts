/**
 * `vidofy ads …` — what an ad is made of: a product read from its page, the presenters
 * you make yourself, and your brands.
 *
 *   stdout   the answer alone: an id, a path, or one fact a line — its kind, a tab, its value
 *   stderr   everything a person reads
 *
 * ── Reading saves nothing ───────────────────────────────────────────────────
 * A page's text becomes what an ad says as fact, so `read-product` and `read-brand` show
 * it first. `read-product --save` is for whoever trusts the page.
 *
 * ── One command here spends ─────────────────────────────────────────────────
 * `add-person`. The price is read first and sent with the request, so a price that moved
 * in between is refused and never charged; running the same command twice finds the person
 * the first one made. `--take 2` is how to ask for another.
 *
 * ── Deleting needs --yes ────────────────────────────────────────────────────
 * It cannot be undone, and there is no prompt: a script would hang on one.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { sleep, VidofyError } from '@vidofy/mcp/backend';
import { addProduct, isAdId, num, rec, rows, str, type Rec } from '@vidofy/mcp/ads';
import {
    brandDraft, deleteAdItem, editProduct, listAdPeople, listBrands, logoBytes, makeAdPerson, readBrandWebsite, readProduct,
    saveBrand, tryBrandVoice,
} from '@vidofy/mcp/ad-library';
import type { Config } from '@vidofy/mcp/config';
import { loadSession } from '../session.js';
import { saveFile } from '../save.js';
import { isFinal, UsageError } from '../errors.js';
import { parse, type Kind } from '../flags.js';
import { out, note, ok, dim, bold, table, plural } from '../ui.js';

export const LIBRARY_HELP = `  vidofy ads read-product <link>     a product from its page; --photo <path> to read it from photos
      --save                         save it as it was read
  vidofy ads edit-product <id>       --name --description --feature --pronunciation --brand --photo
  vidofy ads delete-product <id> --yes

  vidofy ads people                  the presenters you made, and what a new one costs
  vidofy ads person <id>             save the picture of one
  vidofy ads add-person --name "…" --gender female --age 30s --description "…"
      --photo <path>  --from <id>    from pictures, or from a person you have
      --dry-run  --wait  --output <path>
  vidofy ads delete-person <id> --yes

  vidofy ads brands                  your brands
  vidofy ads read-brand <website>    who it is, its colours and logos; --products for what it sells
  vidofy ads add-brand --name "…"    --website --about --audience --tone --say --avoid --closing --color
                                     --logo <path> --end-card --presenter <id> --product <id>
  vidofy ads edit-brand <id>         the same, and --no-end-card --remove-logo
  vidofy ads try-brand [<id>]        two lines in its voice
  vidofy ads delete-brand <id> --yes`;

export const LIBRARY: Record<string, (argv: readonly string[]) => Promise<number>> = {
    'read-product': readOne,
    'edit-product': editOne,
    'delete-product': (a) => remove(a, 'product', 'vidofy ads products'),
    people,
    person,
    'add-person': addPerson,
    'delete-person': (a) => remove(a, 'person', 'vidofy ads people'),
    brands,
    'read-brand': readBrand,
    'add-brand': (a) => keepBrand(a, false),
    'edit-brand': (a) => keepBrand(a, true),
    'try-brand': tryBrand,
    'delete-brand': (a) => remove(a, 'brand', 'vidofy ads brands'),
};

/** One fact on stdout: tabs and line breaks inside a value would break the line apart. */
const fact = (...cells: readonly string[]): void => out(cells.map((c) => c.replace(/\s+/g, ' ').trim()).join('\t'));
const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(str) : []);
/** An empty `many` means the flag was not used: nothing is sent, so nothing is changed. */
const some = (v: readonly string[]): string[] | undefined => (v.length > 0 ? [...v] : undefined);

/** The refusals of the shared code name its own tools; here they are commands. */
function inOurWords(err: unknown, look: string): unknown {
    if (!(err instanceof VidofyError)) return err;
    if (/_UNCONFIRMED$/.test(err.code)) return new Error(`No clear answer came back. Look with \`${look}\` before trying again.`);
    return err;
}

function idFrom(words: readonly string[], what: string, look: string): string {
    const id = (words[0] ?? '').trim().toLowerCase();
    if (id === '') throw new UsageError(`Which ${what}? \`${look}\` lists them.`);
    if (!isAdId(id)) throw new UsageError(`"${id}" is not a ${what}'s id. \`${look}\` lists them.`);
    return id;
}

/* ── products ────────────────────────────────────────────────────────────── */

async function readOne(argv: readonly string[]): Promise<number> {
    const { words, one, many, has } = parse(argv, { photo: 'many', name: 'one', brand: 'one', save: 'bare' }, 1);
    const url = words[0];
    const photos = many('photo').map((p) => resolve(p));
    if (url === undefined && photos.length === 0) throw new UsageError('What should be read? `vidofy ads read-product <link>`, or --photo <path>.');
    if (photos.length > 4) throw new UsageError(`Up to 4 photos are read together; ${photos.length} were given.`);
    if (one('brand') !== undefined && !has('save')) throw new UsageError('--brand goes with --save.');

    const cfg = await loadSession();
    note(dim(photos.length > 0 ? 'Looking at the photos…' : 'Reading the page — up to a minute…'));
    const r = rec(await readProduct(cfg, { url, photos, name: one('name') }));
    const draft = rec(r['draft']);
    const name = one('name') ?? str(draft['name']);
    const features = list(draft['features']);
    const page = rows(r['photos']);
    const token = str(r['link_token']);
    const suggested = Array.isArray(r['suggested_photos']) ? r['suggested_photos'].map(num).filter((n): n is number => n !== null) : [];
    if (str(r['note']) !== '') note(str(r['note']));

    if (!has('save')) {
        fact('name', name);
        fact('description', str(draft['description']));
        for (const f of features) fact('feature', f);
        for (const p of page) fact('photo', str(p['number']), str(p['url']), suggested.includes(num(p['number']) ?? -1) ? 'suggested' : '');
        if (token !== '') fact('link_token', token);
        note();
        note(dim('Nothing is saved. To save it as it is, add --save. To change something: vidofy ads add-product --name "…"'
            + (token !== '' ? ` --link-token ${token} --link-photo 0` : ' --photo <path>')));
        return 0;
    }
    const numbers = photos.length > 0 ? [] : (suggested.length > 0 ? suggested : page.map((p) => num(p['number']) ?? 0)).slice(0, 4);
    if (photos.length === 0 && (token === '' || numbers.length === 0)) {
        throw new Error('The page gave no photo that can be used. Add the product with your own: vidofy ads add-product --name "…" --photo <path>');
    }
    note(`${bold(name)} — ${str(draft['description'])}`);
    note(dim('Saving it…'));
    try {
        const p = rec(rec(await addProduct(cfg, {
            name,
            description: str(draft['description']) || undefined,
            features: some(features),
            photos: photos.length > 0 ? photos : undefined,
            link_token: numbers.length > 0 ? token : undefined,
            link_photos: numbers.length > 0 ? numbers : undefined,
            brand: one('brand'),
        }))['product']);
        ok(`Added ${str(p['name'])}`);
        out(str(p['id']));
    } catch (err) {
        throw inOurWords(err, 'vidofy ads products');
    }
    return 0;
}

async function editOne(argv: readonly string[]): Promise<number> {
    const { words, one, many } = parse(argv, {
        name: 'one', description: 'one', feature: 'many', pronunciation: 'one', brand: 'one', photo: 'many',
    }, 1);
    const id = idFrom(words, 'product', 'vidofy ads products');
    const changes = {
        name: one('name'),
        description: one('description'),
        features: some(many('feature')),
        pronunciation: one('pronunciation'),
        brand: one('brand') === 'none' ? '' : one('brand'),
        photos: some(many('photo').map((p) => resolve(p))),
    };
    if (Object.values(changes).every((v) => v === undefined)) {
        throw new UsageError('What should change? --name --description --feature --pronunciation --brand (or --brand none) --photo');
    }
    const cfg = await loadSession();
    const p = rec(rec(await editProduct(cfg, { id, ...changes }))['product']);
    ok(`Saved ${str(p['name'])}`);
    out(id);
    return 0;
}

/* ── people ──────────────────────────────────────────────────────────────── */

/** The sizes and shapes of one way of making a person, as [resolution, shape, coins]. */
function pricesOf(way: unknown): [string, string, number][] {
    const shapes = list(rec(way)['shapes']);
    // One price for every shape, or a price for each.
    return rows(rec(way)['prices']).flatMap((r) =>
        shapes.map((shape): [string, string, number] => [str(r['resolution']), shape, num(r['coins']) ?? num(rec(r['coins_by_shape'])[shape]) ?? 0]))
        .filter((p) => p[2] > 0);
}

async function people(argv: readonly string[]): Promise<number> {
    parse(argv, {});
    const cfg = await loadSession();
    const all: Rec[] = [];
    let making: Rec = {};
    for (let offset: number | null = 0; offset !== null;) {
        const page = rec(await listAdPeople(cfg, { offset }));
        all.push(...rows(page['people']));
        if (offset === 0) making = rec(page['making_one']);
        const next = num(page['next_offset']);
        offset = next !== null && next > offset ? next : null;
    }
    for (const p of all) out(str(p['id']));
    note();
    if (all.length === 0) note('You have not made a presenter yet. Every ad style offers its own: `vidofy ads style <style>`.');
    else {
        note(bold(`${all.length} ${all.length === 1 ? 'person' : 'people'}`));
        for (const line of table(all.map((p) => [str(p['id']), [str(p['name']), str(p['gender']), str(p['age']), str(p['status'])].filter((x) => x !== '').join(' · ')]))) note('  ' + line);
    }
    const ways: [string, unknown][] = [['from a description', making['from_a_description']], ['from pictures', making['from_reference_pictures']]];
    for (const [label, way] of ways) {
        const prices = pricesOf(way);
        if (prices.length === 0) continue;
        note();
        note(bold(`A new one ${label}`));
        // One line a size: the price of a shape differs only when it is said.
        const sizes = [...new Set(prices.map((x) => x[0]))];
        for (const line of table(sizes.map((s) => {
            const costs = [...new Set(prices.filter((x) => x[0] === s).map((x) => x[2]))].sort((a, b) => a - b);
            return [s === '' ? 'any size' : s, `${costs.join('–')} ${plural(costs[costs.length - 1] ?? 0, 'credit')}`];
        }))) note('  ' + line);
    }
    return 0;
}

async function person(argv: readonly string[]): Promise<number> {
    const { words, one } = parse(argv, { output: 'one' }, 1);
    const id = idFrom(words, 'person', 'vidofy ads people');
    const cfg = await loadSession();
    return savePicture(cfg, await waitForPerson(cfg, id), one('output'));
}

const PERSON_WAIT_MS = 10 * 60 * 1000;

async function waitForPerson(cfg: Config, id: string): Promise<Rec> {
    const until = Date.now() + PERSON_WAIT_MS;
    for (;;) {
        try {
            const p = rec(await listAdPeople(cfg, { id }));
            if (p['status'] === 'ready') return p;
            if (p['status'] === 'failed') throw new NotMade(`${str(p['error']) || 'This person could not be made.'} Your credits were returned.`);
            note(dim('  being made'));
        } catch (err) {
            if (err instanceof NotMade || isFinal(err)) throw err;
            note(dim(`  (transient: ${err instanceof Error ? err.message : 'network'})`));
            await sleep(4_000);
        }
        if (Date.now() > until) throw new Error(`Still not ready after 10 minutes. Look again with \`vidofy ads person ${id}\`.`);
    }
}

class NotMade extends Error {}

const savePicture = (cfg: Config, p: Rec, output: string | undefined): Promise<number> =>
    saveFile(cfg, str(p['picture_url']), output, str(p['id']), `vidofy ads person ${str(p['id'])}`);

async function addPerson(argv: readonly string[]): Promise<number> {
    const { one, many, has } = parse(argv, {
        name: 'one', gender: 'one', age: 'one', description: 'one', photo: 'many', from: 'one', resolution: 'one',
        aspect_ratio: 'one', take: 'one', 'dry-run': 'bare', wait: 'bare', output: 'one',
    });
    const name = one('name');
    const gender = one('gender');
    const age = one('age');
    if (name === undefined) throw new UsageError('--name is required: a name for your list, never a real person\'s.');
    if (gender !== 'female' && gender !== 'male') throw new UsageError('--gender is female or male.');
    if (age === undefined) throw new UsageError('--age is required, like 30s.');
    const take = one('take') ?? '1';
    if (!/^[1-9]\d?$/.test(take)) throw new UsageError('--take is a whole number: 2 for another person from the same details.');
    if (has('output') && !has('wait')) throw new UsageError('--output goes with --wait: without it, no picture is saved.');
    const from = one('from') === undefined ? undefined : idFrom([one('from') ?? ''], 'person', 'vidofy ads people');
    const photos = many('photo').map((p) => resolve(p));

    const cfg = await loadSession();
    const making = rec(rec(await listAdPeople(cfg, {}))['making_one']);
    const way = rec(photos.length > 0 || from !== undefined ? making['from_reference_pictures'] : making['from_a_description']);
    const prices = pricesOf(way);
    if (prices.length === 0) throw new Error('A person cannot be made this way right now. Try again in a moment.');
    const resolution = one('resolution') ?? str(way['default_resolution']);
    const shape = one('aspect_ratio') ?? str(way['default_shape']);
    const cost = prices.find((p) => p[0].toLowerCase() === resolution.toLowerCase() && p[1] === shape);
    if (cost === undefined) {
        throw new UsageError(`There is no ${resolution} ${shape}. Sizes: ${[...new Set(prices.map((p) => p[0]))].join(', ')} · shapes: ${[...new Set(prices.map((p) => p[1]))].join(', ')}`);
    }
    note(`${bold(String(cost[2]))} ${plural(cost[2], 'credit')} · ${[cost[0], shape].filter((x) => x !== '').join(' · ')}`);
    if (has('dry-run')) {
        out(String(cost[2]));
        note(dim('Dry run — nothing was charged and nobody was made.'));
        return 0;
    }

    const args = {
        name, gender, age, description: one('description'), photos: some(photos), improve_from: from,
        resolution: cost[0] === '' ? undefined : cost[0], shape, coins: cost[2], version: Number(take),
    } as const;
    let made: Rec = {};
    for (let tries = 0; ; tries++) {
        try {
            made = rec(await makeAdPerson(cfg, args));
        } catch (err) {
            if (err instanceof VidofyError && err.code === 'PRICE_CHANGED') throw new Error('The price changed. Nothing was charged — run the command again to see the new one.');
            if (err instanceof VidofyError && err.code === 'PERSON_NOT_FOUND') {
                const again = `for another one from the same details: --take ${Number(take) + 1}`;
                throw new Error(from === undefined
                    ? `Nothing was charged. These details had made a person that was deleted since; ${again}`
                    : `Nothing was charged. The person of --from is not there or not ready, or the one these same details had made was deleted since; ${again}`);
            }
            throw err;
        }
        if (made['status'] !== 'unconfirmed') break;
        if (tries >= 4) throw new Error('Vidofy has not confirmed this person yet. Run the same command again: it is never charged twice.');
        note(dim('  no answer yet — asking again about the same person'));
        await sleep(4_000);
    }
    const id = str(made['id']);
    if (num(made['spent']) === 0) {
        if (made['status'] === 'failed') throw new Error(`The last try with these details failed, and its credits were returned. To try again: --take ${Number(take) + 1}`);
        note(dim(`These details had already made this person. Nothing was charged. For another one: --take ${Number(take) + 1}`));
    }
    if (!has('wait')) {
        out(id);
        note(dim(`Follow and save the picture with: vidofy ads person ${id}`));
        return 0;
    }
    return savePicture(cfg, await waitForPerson(cfg, id), one('output'));
}

/* ── brands ──────────────────────────────────────────────────────────────── */

async function brands(argv: readonly string[]): Promise<number> {
    parse(argv, {});
    const cfg = await loadSession();
    const all = rows(rec(await listBrands(cfg))['brands']);
    for (const b of all) out(str(b['id']));
    note();
    if (all.length === 0) {
        note('No brands yet. Start from its website: vidofy ads read-brand <website>');
        return 0;
    }
    note(bold(`${all.length} ${plural(all.length, 'brand')}`));
    for (const line of table(all.map((b) => [str(b['id']), [str(b['name']), str(b['website']), b['end_card'] === true ? 'end card' : ''].filter((x) => x !== '').join(' · ')]))) note('  ' + line);
    return 0;
}

async function readBrand(argv: readonly string[]): Promise<number> {
    const { words, one, has } = parse(argv, { products: 'bare', output: 'one' }, 1);
    const url = words[0];
    if (url === undefined) throw new UsageError('Which website? `vidofy ads read-brand your-brand.com`');
    if (has('products') && has('output')) throw new UsageError('--output is where the logos go; --products has none.');
    const cfg = await loadSession();
    note(dim('Reading the website — up to a minute…'));
    if (has('products')) {
        const found = rows(rec(await readBrandWebsite(cfg, { url, what: 'products' }))['products']);
        for (const p of found) fact('product', str(p['url']), str(p['name']), p['already_saved'] === true ? 'saved' : '');
        note();
        note(dim('Then, for each you want: vidofy ads read-product <link> --save --brand <id>'));
        return 0;
    }
    const d = await brandDraft(cfg, url);
    for (const k of ['name', 'pronunciation', 'website', 'about', 'audience', 'tone', 'closing']) if (str(d[k]) !== '') fact(k, str(d[k]));
    for (const s of list(d['say'])) fact('say', s);
    for (const c of list(d['colors'])) fact('color', c);

    // The logos are pictures: saved beside you, so the one you like can be given back with --logo.
    const dir = resolve(one('output') ?? '.');
    const host = str(d['host']).replace(/[^a-z0-9.-]+/gi, '-') || 'brand';
    let n = 0;
    for (const l of rows(d['logos'])) {
        const picture = logoBytes(str(l['data']));
        if (picture === null) continue;
        await mkdir(dir, { recursive: true });
        const path = join(dir, `${host}-logo-${++n}.${picture.type === 'image/jpeg' ? 'jpg' : picture.type.slice(6)}`);
        await writeFile(path, picture.bytes);
        fact('logo', path, l['light'] === true ? 'light, for dark backgrounds' : '');
    }
    note();
    note(dim('Nothing is saved to your account. To keep it: vidofy ads add-brand --name "…" --website … --tone "…"' + (n > 0 ? ' --logo <path> --end-card' : '')));
    return 0;
}

/** The flags that say who a brand is and how it speaks. */
const VOICE: Record<string, Kind> = { name: 'one', about: 'one', audience: 'one', tone: 'one', say: 'many', avoid: 'many', closing: 'one' };

async function keepBrand(argv: readonly string[], edit: boolean): Promise<number> {
    const spec: Record<string, Kind> = {
        ...VOICE, pronunciation: 'one', website: 'one', color: 'many', logo: 'one', 'end-card': 'bare', presenter: 'one', product: 'many',
        ...(edit ? { 'no-end-card': 'bare', 'remove-logo': 'bare' } as const : {}),
    };
    const { words, one, many, has } = parse(argv, spec, edit ? 1 : 0);
    const id = edit ? idFrom(words, 'brand', 'vidofy ads brands') : undefined;
    if (!edit && one('name') === undefined) throw new UsageError('--name is required.');
    if (edit && Object.keys(spec).every((k) => !has(k))) throw new UsageError('What should change? ' + Object.keys(spec).map((k) => '--' + k).join(' '));
    if (has('end-card') && has('no-end-card')) throw new UsageError('--end-card or --no-end-card, not both.');
    if (!edit && has('end-card') && !has('logo')) throw new UsageError('--end-card shows the logo, so it needs --logo.');
    const logo = one('logo');
    const cfg = await loadSession();
    try {
        const b = rec(rec(await saveBrand(cfg, {
            id,
            name: one('name'), pronunciation: one('pronunciation'), website: one('website'), about: one('about'), audience: one('audience'),
            tone: one('tone'), say: some(many('say')), avoid: some(many('avoid')), closing: one('closing'), colors: some(many('color')),
            logo: logo === undefined ? undefined : resolve(logo),
            remove_logo: has('remove-logo') ? true : undefined,
            end_card: has('end-card') ? true : has('no-end-card') ? false : undefined,
            presenter: one('presenter') === 'none' ? '' : one('presenter'),
            products: some(many('product')),
        }))['brand']);
        ok(`Saved ${str(b['name'])}`);
        if (has('end-card') && b['end_card'] !== true) note('The end card stays off: this brand has no logo.');
        out(str(b['id']));
    } catch (err) {
        throw inOurWords(err, 'vidofy ads brands');
    }
    return 0;
}

async function tryBrand(argv: readonly string[]): Promise<number> {
    const { words, one, many } = parse(argv, VOICE, 1);
    const id = words[0] === undefined ? undefined : idFrom(words, 'brand', 'vidofy ads brands');
    if (id === undefined && one('name') === undefined) throw new UsageError('Which brand? `vidofy ads try-brand <id>`, or --name and --tone for one not saved yet.');
    const cfg = await loadSession();
    const r = rec(await tryBrandVoice(cfg, {
        id, name: one('name'), about: one('about'), audience: one('audience'), tone: one('tone'), say: some(many('say')),
        avoid: some(many('avoid')), closing: one('closing'),
    }));
    for (const l of list(r['lines'])) out(l);
    return 0;
}

/* ── deleting ────────────────────────────────────────────────────────────── */

async function remove(argv: readonly string[], kind: 'product' | 'person' | 'brand', look: string): Promise<number> {
    const { words, has } = parse(argv, { yes: 'bare' }, 1);
    const id = idFrom(words, kind, look);
    if (!has('yes')) throw new UsageError(`This deletes the ${kind} for good. The ads already made stay. Add --yes to do it.`);
    const cfg = await loadSession();
    try {
        await deleteAdItem(cfg, { kind, id });
    } catch (err) {
        throw inOurWords(err, look);
    }
    ok(`Deleted ${id}`);
    return 0;
}
