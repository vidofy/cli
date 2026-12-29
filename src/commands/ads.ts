/**
 * `vidofy ads …` — a finished video ad, with its own script, from photos of a product.
 *
 * Not a mode of `generate`: a generation is a model and a prompt, while an ad is a
 * style, a product and usually a presenter, and Vidofy writes the script. So the flags
 * are those words, and there is no --model.
 *
 * ── The same promises as `generate` ─────────────────────────────────────────
 *   --dry-run   the number of credits on stdout, and nothing is charged
 *   --wait      the saved file's absolute path is the last line on stdout
 *   neither     the ad's id, bare
 *
 * ── AND ONE THAT IS DIFFERENT, because running this twice makes two ads ─────
 * A repeated `generate create` finds the job it started within the last minute. Here a second run is
 * a second version of the ad, which is what someone running it twice usually wants —
 * but not what someone wants whose connection dropped while the first was being paid
 * for. A price is what tells the two apart: Vidofy holds each one under a code, and one
 * code makes one ad, however often it is sent. So the code is printed BEFORE it is
 * spent, a lost answer is asked for again with the same code, and `--quote <code>`
 * finishes a run that was cut short without paying again.
 *
 * What an ad is made of — products read from a page, people, brands — is in
 * ads-library.ts; how the flags are read, in flags.ts.
 */

import { resolve } from 'node:path';
import { sleep, VidofyError } from '@vidofy/mcp/backend';
import {
    addProduct, getAd, getAdStyle, isAdId, listAdStyles, listProducts, num, priceAd, rec, rows, str, submitQuote, type Rec,
} from '@vidofy/mcp/ads';
import type { Config } from '@vidofy/mcp/config';
import { loadSession } from '../session.js';
import { saveFile } from '../save.js';
import { isFinal, UsageError } from '../errors.js';
import { parse } from '../flags.js';
import { LIBRARY, LIBRARY_HELP } from './ads-library.js';
import { out, note, ok, dim, bold, warn, table, plural } from '../ui.js';

export const HELP = `  vidofy ads styles                  every ad style
  vidofy ads style <style>           its lengths, shapes, presenters and templates
  vidofy ads products                your products
  vidofy ads add-product --name "…" --photo <path>
  vidofy ads create --style <style> --product <id> [--presenter <id>]
      --no-brand                     without the brand of the product
  vidofy ads get <id>                an ad you started; --without-end-card for the ad without its brand's card
  vidofy ads list                    your latest ads

${LIBRARY_HELP}`;

/** How long the program keeps asking for an answer it lost, and for a finished ad. */
const CONFIRM_CEILING_MS = 4 * 60 * 1000;
const WAIT_CEILING_MS = 30 * 60 * 1000;
const PAUSE_MS = 4_000;

export async function adsCommand(argv: readonly string[]): Promise<number> {
    const sub = argv[0] ?? '';
    const rest = argv.slice(1);
    switch (sub) {
        case 'styles': return styles(rest);
        case 'style': return style(rest);
        case 'products': return products(rest);
        case 'add-product': return newProduct(rest);
        case 'create': return createAd(rest);
        case 'get': return oneAd(rest);
        case 'list': return latestAds(rest);
        default:
            if (Object.hasOwn(LIBRARY, sub)) return (LIBRARY[sub] as (a: readonly string[]) => Promise<number>)(rest);
            note(sub === '' ? 'Which one?' : `Unknown subcommand "${sub}".`);
            note();
            note(HELP);
            return 2;
    }
}

/* ── what there is to choose from ────────────────────────────────────────── */

const PRESENTER: Record<string, string> = {
    required: 'needs a presenter',
    optional: 'presenter optional',
    none: 'the product alone',
};

async function styles(argv: readonly string[]): Promise<number> {
    parse(argv, {});
    const cfg = await loadSession();
    const list = rows(rec(await listAdStyles(cfg))['styles']);
    for (const s of list) out(str(s['style']));
    note();
    note(bold(`${list.length} ad ${plural(list.length, 'style')}`));
    for (const line of table(list.map((s) => [
        str(s['style']),
        [str(s['line']), PRESENTER[str(s['presenter'])] ?? ''].filter((x) => x !== '').join(' · '),
    ]))) note('  ' + line);
    note();
    note(dim('Then: vidofy ads style <style>'));
    return 0;
}

/**
 * One style. stdout is one fact per line, tab-separated, the kind of fact first:
 *
 *     presenter   12   Mia   …
 *
 * so `| grep ^presenter | cut -f2` gives the ids. A single command answers the whole
 * question because the presenters, lengths and templates are chosen together.
 */
async function style(argv: readonly string[]): Promise<number> {
    const { words } = parse(argv, {}, 1);
    const slug = words[0] ?? '';
    if (slug === '') throw new UsageError('Which style? `vidofy ads styles` lists them.');
    const cfg = await loadSession();
    const s = rec(await getAdStyle(cfg, { style: slug }));

    const line = (...cells: readonly string[]): void =>
        out(cells.map((c) => c.replace(/\s+/g, ' ').trim()).join('\t'));
    const seconds = rec(s['seconds']);
    const list = (v: unknown): string => (Array.isArray(v) ? v.map(str).join(',') : '');

    note(bold(str(s['name'])));
    note(dim(str(s['about'])));
    note();
    line('seconds', list(seconds['choices']), `default ${str(seconds['default'])}`);
    line('aspect_ratio', list(s['aspect_ratios']));
    line('language', rows(s['languages']).map((l) => str(l['code'])).join(','));
    if (Array.isArray(s['qualities'])) line('quality', list(s['qualities']));
    for (const h of rows(s['hooks'])) line('hook', str(h['id']), str(h['name']));
    for (const h of rows(s['settings'])) line('setting', str(h['id']), str(h['name']));
    for (const p of rows(s['presenters'])) line('presenter', str(p['id']), str(p['name']), str(p['line']));
    for (const t of rows(s['templates'])) {
        line('template', str(t['id']), str(t['made_for']), `${str(t['seconds'])}s ${str(t['aspect_ratio'])}`, str(t['video_url']));
    }
    note();
    note(dim(`Then: vidofy ads create --style ${str(s['style'])} --product <id>`
        + (str(s['presenter']) === 'required' ? ' --presenter <id>' : '') + ' --dry-run'));
    return 0;
}

async function products(argv: readonly string[]): Promise<number> {
    parse(argv, {});
    const cfg = await loadSession();
    const list = rows(rec(await listProducts(cfg))['products']);
    for (const p of list) out(str(p['id']));
    note();
    if (list.length === 0) {
        note('No products yet. Add one: vidofy ads add-product --name "…" --photo <path>');
        return 0;
    }
    note(bold(`${list.length} ${plural(list.length, 'product')}`));
    for (const line of table(list.map((p) => {
        const photos = num(p['photos']) ?? 0;
        const brand = str(rec(p['brand'])['name']);
        return [str(p['id']), `${str(p['name'])} · ${photos} ${plural(photos, 'photo')}${brand !== '' ? ` · ${brand}` : ''}`];
    }))) note('  ' + line);
    return 0;
}

async function newProduct(argv: readonly string[]): Promise<number> {
    const { one, many } = parse(argv, {
        name: 'one', photo: 'many', description: 'one', feature: 'many', pronunciation: 'one', brand: 'one',
        'link-token': 'one', 'link-photo': 'many',
    });
    const name = one('name');
    const photos = many('photo');
    const fromPage = many('link-photo');
    if (name === undefined) throw new UsageError('--name is required: the product\'s name, as the ad should say it.');
    if (photos.length + fromPage.length === 0) {
        throw new UsageError('--photo is required: a photo of the product alone. Repeat it for up to 4. (From a store: `vidofy ads read-product <link>`.)');
    }
    if (photos.length + fromPage.length > 4) throw new UsageError(`A product takes up to 4 photos; ${photos.length + fromPage.length} were given.`);
    if (fromPage.length > 0 !== (one('link-token') !== undefined)) throw new UsageError('--link-token and --link-photo go together: `vidofy ads read-product <link>` gives both.');
    if (fromPage.some((n) => !/^\d{1,3}$/.test(n))) throw new UsageError('--link-photo is the number of a photo of the page, like 0.');

    const cfg = await loadSession();
    note(dim('Uploading and checking the photos…'));
    let product: Rec;
    try {
        product = rec(rec(await addProduct(cfg, {
            name,
            photos: photos.map((p) => resolve(p)),
            link_token: one('link-token'),
            link_photos: fromPage.length > 0 ? fromPage.map(Number) : undefined,
            brand: one('brand'),
            description: one('description'),
            features: many('feature').length > 0 ? [...many('feature')] : undefined,
            pronunciation: one('pronunciation'),
        }))['product']);
    } catch (err) {
        if (err instanceof VidofyError && err.code === 'PRODUCT_UNCONFIRMED') {
            throw new Error(
                'No clear answer came back, so the product may or may not have been added. '
                + 'Look with `vidofy ads products` before adding it again.'
            );
        }
        throw err;
    }
    ok(`Added ${str(product['name'])}`);
    out(str(product['id']));
    return 0;
}

/* ── ads create ──────────────────────────────────────────────────────────── */

/** The choices a price is made of. A code already holds them all, so none goes with --quote. */
const CHOICES = {
    style: 'one', product: 'one', presenter: 'one', template: 'one', seconds: 'one', aspect_ratio: 'one',
    language: 'one', request: 'one', script: 'one', quality: 'one', hook: 'one', setting: 'one',
} as const;

async function createAd(argv: readonly string[]): Promise<number> {
    const { one, has } = parse(argv, { ...CHOICES, 'no-brand': 'bare', quote: 'one', output: 'one', wait: 'bare', 'dry-run': 'bare' });
    const given = one('quote');
    if (has('output') && !has('wait')) throw new UsageError('--output goes with --wait: without it, no file is saved.');

    if (given !== undefined) {
        const extra = [...Object.keys(CHOICES), 'no-brand'].filter((k) => has(k));
        if (has('dry-run')) extra.push('dry-run');
        if (extra.length > 0) {
            throw new UsageError(`--quote already holds every choice, so it does not go with --${extra.join(', --')}.`);
        }
        if (!isAdId(given.trim().toLowerCase())) {
            throw new UsageError('That is not a quote. It is the code `vidofy ads create` printed: 32 letters and digits.');
        }
        return finish(await loadSession(), given.trim().toLowerCase(), has('wait'), one('output'));
    }

    const styleSlug = one('style');
    const product = one('product');
    if (styleSlug === undefined) throw new UsageError('--style is required. See `vidofy ads styles`.');
    if (product === undefined) throw new UsageError('--product is required. See `vidofy ads products`.');
    const seconds = one('seconds');
    if (seconds !== undefined && !/^\d{1,3}$/.test(seconds)) {
        throw new UsageError(`--seconds is a whole number, like 15 (you sent ${seconds}).`);
    }

    const cfg = await loadSession();
    const price = rec(await priceAd(cfg, {
        style: styleSlug,
        product,
        presenter: one('presenter'),
        template: one('template'),
        seconds: seconds === undefined ? undefined : Number(seconds),
        aspect_ratio: one('aspect_ratio'),
        language: one('language'),
        request: one('request'),
        script: one('script'),
        quality: one('quality'),
        hook: one('hook'),
        setting: one('setting'),
        with_brand: has('no-brand') ? false : undefined,
    }));
    const cost = num(price['cost']) ?? 0;
    const quote = str(price['quote']);
    const balance = num(price['balance']);
    const ad = rec(price['ad']);
    note(`${bold(String(cost))} ${plural(cost, 'credit')} · ${str(ad['style'])} · ${str(ad['seconds'])}s · ${str(ad['aspect_ratio'])}`);
    if (str(ad['brand']) !== '') {
        const card = num(ad['end_card_seconds']);
        note(dim(`For the brand ${str(ad['brand'])}` + (card !== null ? `, with its end card: ${card} seconds more, at no extra cost` : '') + '. Without it: --no-brand'));
    }

    const short = price['enough'] !== true
        ? `Your balance does not cover it${balance !== null ? ` (${balance} ${plural(balance, 'credit')})` : ''}. `
            + `Add credits at ${cfg.baseUrl}/pricing`
        : '';

    if (has('dry-run')) {
        out(String(cost));
        note(dim('Dry run — nothing was charged and no ad was started.'));
        if (short !== '') warn(short);
        else note(dim(`To make exactly this ad within ${str(price['valid_for_minutes'])} minutes: vidofy ads create --quote ${quote}`));
        return 0;
    }
    if (short !== '') throw new Error(short);
    return finish(cfg, quote, has('wait'), one('output'));
}

/** Spend a quote, and hand over the id or the file. */
async function finish(cfg: Config, quote: string, wait: boolean, output: string | undefined): Promise<number> {
    const again = `vidofy ads create --quote ${quote}`;
    note(dim('Writing the script and starting the ad — up to a minute…'));
    note(dim(`If this is cut short, \`${again}\` finishes it without paying twice.`));

    const started = await spend(cfg, quote, again);
    // A quote sent again answers the ad it made the first time, which may be long finished.
    if (started['done'] === true && started['status'] !== 'success') throw new AdFailed(whyNot(started));
    const made = started['done'] === true;
    if (made) note(dim('This price had already made its ad. Nothing was charged again.'));
    if (!wait) {
        out(started.id);
        note(dim(`${made ? 'It is ready' : 'Started'}. ${made ? 'Save' : 'Follow'} it with: vidofy ads get ${started.id} --wait`));
        return 0;
    }
    if (!made) note(dim(`Started ${started.id} — about three minutes… (if this is cut short: ${fetchAgain(started.id, output)})`));
    return saveAd(cfg, await waitFor(cfg, started.id), output);
}

async function spend(cfg: Config, quote: string, again: string): Promise<Rec & { id: string }> {
    const until = Date.now() + CONFIRM_CEILING_MS;
    let lost = false;
    for (;;) {
        try {
            const ad = await submitQuote(cfg, quote);
            if (ad !== null) return ad;
        } catch (err) {
            if (err instanceof VidofyError) {
                // After a lost answer, a refusal is about the second asking: the first may have gone through.
                if (lost && isFinal(err)) {
                    throw new Error(`${err.message} The first try may have started the ad all the same: look with \`vidofy ads list\` before making another.`);
                }
                if (err.code === 'QUOTE_EXPIRED' || err.code === 'QUOTE_STALE') {
                    throw new Error(`${err.message} Nothing was charged for it — run the command again for a new price.`);
                }
                if (err.code === 'PRICE_CHANGED') {
                    throw new Error(`${err.message} Nothing was charged — run the command again to see the new price.`);
                }
                if ((err.httpStatus ?? 0) >= 500) {
                    throw new Error(`${err.message}\n  To try the same ad again, without paying twice: ${again}`);
                }
            }
            throw err;
        }
        /* No clear answer. Not a failure: the ad may be running, so the same code is
           asked about again rather than letting anyone pay for a second one. */
        if (Date.now() > until) {
            throw new Error(
                'Vidofy has not confirmed this ad yet. Run this to finish it — if it was started you get it back, '
                + `and it is never charged twice:\n  ${again}`
            );
        }
        lost = true;
        note(dim('  no answer yet — asking again about the same ad'));
        await sleep(PAUSE_MS);
    }
}

/* ── an ad already made ──────────────────────────────────────────────────── */

async function oneAd(argv: readonly string[]): Promise<number> {
    const { words, one, has } = parse(argv, { output: 'one', wait: 'bare', 'without-end-card': 'bare' }, 1);
    const bare = has('without-end-card');
    const id = (words[0] ?? '').trim().toLowerCase();
    if (id === '') throw new UsageError('Which ad? `vidofy ads get <id>`');
    if (!isAdId(id)) {
        throw new UsageError(`"${id}" is not an ad's id. For anything made with \`generate\`, use \`vidofy generate get <id>\`.`);
    }
    const cfg = await loadSession();
    if (has('wait')) return saveAd(cfg, await waitFor(cfg, id), one('output'), bare);

    const ad = rec(await getAd(cfg, { id, include_preview: false }));
    out(str(ad['status']));
    if (ad['status'] === 'success') return saveAd(cfg, ad, one('output'), bare);
    if (ad['done'] === true) note(whyNot(ad));
    return 0;
}

async function latestAds(argv: readonly string[]): Promise<number> {
    parse(argv, {});
    const cfg = await loadSession();
    const list = rows(rec(await getAd(cfg, {}))['ads']);
    for (const a of list) out(str(a['id']));
    note();
    if (list.length === 0) {
        note('No ads yet.');
        return 0;
    }
    note(bold(`${list.length} latest ${plural(list.length, 'ad')}`));
    for (const line of table(list.map((a) => [
        str(a['id']),
        [str(a['status']), str(a['style']), str(a['product']), str(a['presenter']), a['seconds'] !== null ? `${str(a['seconds'])}s` : '', str(a['created_at'])]
            .filter((x) => x !== '').join(' · '),
    ]))) note('  ' + line);
    return 0;
}

/** Wait for an ad to finish. A dropped request is not a failed ad; a refusal is. */
async function waitFor(cfg: Config, id: string): Promise<Rec> {
    const until = Date.now() + WAIT_CEILING_MS;
    let said = '';
    for (;;) {
        try {
            const ad = rec(await getAd(cfg, { id, include_preview: false }));
            if (ad['done'] === true) {
                if (ad['status'] === 'success') return ad;
                throw new AdFailed(whyNot(ad));
            }
            const state = str(ad['status']);
            if (state !== said) { note(dim(`  ${state}`)); said = state; }
        } catch (err) {
            if (err instanceof AdFailed || isFinal(err)) throw err;
            note(dim(`  (transient: ${err instanceof Error ? err.message : 'network'})`));
        }
        if (Date.now() > until) {
            throw new Error(`Still not finished after 30 minutes. Check it with \`vidofy ads get ${id}\`.`);
        }
        await sleep(PAUSE_MS);
    }
}

class AdFailed extends Error {}

const whyNot = (ad: Rec): string =>
    (str(ad['error']) || 'This ad could not be made.') + (ad['refunded'] === true ? ' Your credits were returned.' : '');

/** The command that waits for an ad already paid for, and saves it. */
const fetchAgain = (id: string, output: string | undefined, bare = false): string =>
    `vidofy ads get ${id} --wait` + (bare ? ' --without-end-card' : '') + (output !== undefined ? ` --output "${output}"` : '');

/** Save the ad; `bare` = as it was made, without the card of its brand. One with no card is its own original. */
function saveAd(cfg: Config, ad: Rec, output: string | undefined, bare = false): Promise<number> {
    const original = str(ad['download_url_without_end_card']);
    const card = str(ad['end_card']);
    if (bare && original === '') note(dim('This ad has no end card: here it is as it was made.'));
    else if (card !== '' && card !== 'included') note(dim(`The end card of its brand is ${card}.`));
    const id = str(ad['id']);
    return saveFile(cfg, bare && original !== '' ? original : str(ad['url']), output, bare && original !== '' ? `${id}-original` : id, fetchAgain(id, output, bare));
}
