/**
 * `vidofy generate create` and `vidofy generate get` — the commands that spend
 * money, and the ones /en/cli makes the most specific promises about.
 *
 * ── THE FOUR PROMISES, QUOTED, BECAUSE EACH ONE IS TESTABLE ────────────────
 *
 *  --dry-run  "prints the cost and exits without charging you or starting a
 *              job."  → prices through info/model-credits and RETURNS. It must
 *              never reach generate/submit; that is the whole promise.
 *
 *  --wait     "it is downloaded into the directory you ran the command in, and
 *              the full path is printed as the last line — so
 *              HERO=$(vidofy generate create … --wait) captures it."
 *              → the absolute path is the last thing on stdout, and nothing
 *              else human ever goes there. src/ui.ts holds that split.
 *
 *  --output   "Use --output to choose a different path."
 *
 *  no --wait  "drop --wait to get an id now and run vidofy generate get <id>
 *              later."  → stdout is the id, bare.
 *
 *  --image    "reads straight from your disk, and so does any file your agent
 *              has just written."  → a local path, sent as multipart. The page
 *              calls this the one thing a terminal does that a web assistant
 *              cannot, so it reads the file rather than requiring a URL.
 *              Which input of the model it fills is src/files.ts's question.
 *
 * ── Why the polling loop lives here and not in @vidofy/mcp ─────────────────
 * The MCP tool polls too, but it reports progress back into a conversation and
 * is bounded by a host's patience. A terminal waits as long as the person is
 * willing to, prints progress to stderr, and must survive a blip without
 * turning it into a failure. Same endpoints, different stopping rules.
 */

import { request, contentIdempotencyKey, isUnclear, sleep } from '@vidofy/mcp/backend';
import {
    mapStatus, mapResult, readCostCredits, stripProviderCost, CostUnavailableError,
    type GenerationStatus, type GenerationResult,
} from '@vidofy/mcp/map';
import type { Config } from '@vidofy/mcp/config';
import { buildModelSchema, valueNamed, type ModelSchema } from '@vidofy/mcp/schema';
import { loadSession } from '../session.js';
import { choicesFromOptions, withHints } from '../fields.js';
import { isFinal, strayWord, UsageError } from '../errors.js';
import { billedSeconds, chooseFiles, fileFlags, flagOf } from '../files.js';
import { saveFile } from '../save.js';
import { out, note, dim, bold, warn, plural } from '../ui.js';

/** How often we ask, and for how long. Both are generous: a video can be minutes. */
const POLL_INTERVAL_MS = 3_000;
const POLL_CEILING_MS = 30 * 60 * 1000;

export async function generateCommand(argv: readonly string[]): Promise<number> {
    const sub = argv[0] ?? '';
    const rest = argv.slice(1);

    switch (sub) {
        case 'create': return createGeneration(rest);
        case 'get': return getGeneration(rest);
        default:
            note(`Unknown subcommand "${sub}".`);
            note();
            note('  vidofy generate create --model <slug> --prompt "…"');
            note('  vidofy generate get <id>');
            return 2;
    }
}

/* ── generate create ─────────────────────────────────────────────────────── */

async function createGeneration(argv: readonly string[]): Promise<number> {
    const flags = parseFlags(argv);
    const model = flags.value('--model');
    const prompt = flags.value('--prompt');

    if (model === undefined) { note('--model is required. See `vidofy models list`.'); return 2; }
    for (const flag of ['--model', '--prompt', '--output']) {
        if (flags.values(flag).length > 1) throw new UsageError(`${flag} was given twice.`);
    }

    const cfg = await loadSession();

    /* ── THE TWO ENDPOINTS WANT DIFFERENT IDENTIFIERS. Both are sent. ────────
     *
     * One model row carries two distinct values:
     *
     *     m_slug       flux-schnell-t2i     ← what `models list` prints
     *     m_model_key  Flux_schnell_t2i
     *
     * and the endpoints do not agree on which they take:
     *
     *     info/model-credits   prefers m_slug — the unique per-mode identifier
     *     generate/submit      reads m_model_key ONLY
     *
     * Measured, one failure each: sending only m_model_key priced as "Model not
     * found or inactive"; sending only m_slug submitted as "Please select a
     * valid model to proceed."
     *
     * So --model takes the slug, because that is what `models list` prints and
     * what the page tells people to pipe into it, and the key is resolved from
     * it once via info/model-info. Both go on the form: each endpoint reads the
     * one it knows and ignores the other.
     *
     * Everything else the user passed is a field of the model. This CLI does not
     * list them — the catalogue is open-ended by design, and a list here would make
     * a newly added field unreachable until we shipped — it asks the model's own
     * description, fetched with the identifiers above. See modelFields().
     */
    const form: Record<string, string> = { m_slug: model };
    const ident = await resolveModel(cfg, model);
    if (ident.modelKey !== '') form['m_model_key'] = ident.modelKey;
    if (ident.mode !== '') form['m_mode'] = ident.mode;
    if (ident.effectKey !== '') form['m_effect_key'] = ident.effectKey;
    if (prompt !== undefined) form['m_prompt'] = prompt;

    Object.assign(form, modelFields(flags, ident.schema));
    const chosen = chooseFiles(ident.schema?.files ?? null, flags);
    const { files } = chosen;
    const byLength = ident.schema?.billedByUploadDuration === true;
    const seconds = byLength ? await billedSeconds(chosen, ident.options?.['m_duration_priority']) : null;

    /* ── The price, always. Not only for --dry-run ──────────────────────────
       A person who typed a model slug wrong, or asked for a duration the model
       charges ten times more for, should see the number before it is spent.
       This is the same endpoint --dry-run uses; --dry-run simply stops here. */
    let credits: number | null = null;
    try {
        const quote = stripProviderCost(
            // What the files add is told to the price alone: at submit they are counted and measured themselves.
            await request(cfg, {
                method: 'POST',
                path: 'info/model-credits',
                form: { ...form, ...chosen.counts, ...(seconds !== null && seconds > 0 ? { m_input_duration: String(seconds) } : {}) },
            })
        );
        credits = readCostCredits(quote, 'coins');
    } catch (err) {
        const why = err instanceof CostUnavailableError ? 'no price came back' : err instanceof Error ? err.message : 'unknown';
        // the whole command was the quote
        if (flags.has('--dry-run')) {
            throw err instanceof CostUnavailableError
                ? new Error('No price came back for this. The model may be unavailable, or an option it needs is missing.')
                : withHints(err, choicesFromOptions(ident.options, form), ident.schema?.names);
        }
        // Otherwise: a quote we could not get is not a reason to refuse the
        // generation the person asked for. Say so and carry on.
        warn(`Could not price this first (${why}).`);
    }

    if (credits !== null) note(`${bold(String(credits))} ${plural(credits, 'credit')}`);
    /* A price that is only a floor must say so: these models charge by the length of the
       clip, and this one's could not be read here (or none was given yet). */
    if (credits !== null && byLength && (seconds === null || files.length === 0)) {
        warn('This model charges by the length of the clip you send, so the real cost can be higher.');
    }

    if (flags.has('--dry-run')) {
        // stdout carries the number and nothing else, so `--dry-run` is usable
        // in a condition: [ "$(vidofy generate create … --dry-run)" -lt 50 ]
        if (credits === null) { note('No price returned.'); return 1; }
        out(String(credits));
        note(dim('Dry run — nothing was charged and no job was started.'));
        return 0;
    }

    /* The refusal the reader is most likely to meet arrives here, because a
       quote that already failed only WARNED above and carried on. So this is
       where the field hints have to be attached, not only on the --dry-run
       path — the owner's report showed both lines and neither named a flag. */
    let submitted: Record<string, unknown>;
    try {
        submitted = stripProviderCost(
            await request<Record<string, unknown>>(cfg, {
                method: 'POST',
                path: 'generate/submit',
                form,
                ...(files.length > 0 ? { files } : {}),
                /* Derived from the request's own content, so a retried command — the
                   same prompt, the same model, within a minute — cannot charge twice.
                   This is the audited helper from @vidofy/mcp, not a fresh uuid. */
                idempotencyKey: contentIdempotencyKey(form, files),
            })
        );
    } catch (err) {
        if (isUnclear(err)) {
            throw new Error(
                `${err instanceof Error ? err.message : 'No answer came back.'}\n`
                + '  It may have started all the same. Within a minute, the same command finds it and does not\n'
                + `  charge again; after that, look at your latest work first: ${cfg.baseUrl}/studio`
            );
        }
        throw withHints(err, choicesFromOptions(ident.options, form), ident.schema?.names);
    }

    const id = readId(submitted);
    if (id === '') throw new Error('The server accepted the request but returned no media id.');

    if (!flags.has('--wait')) {
        out(id);                                   // the answer: an id a script can keep
        note(dim(`Started. Follow it with: vidofy generate get ${id}`));
        if (flags.has('--output')) warn(`--output works with --wait. To save it there: ${fetchAgain(id, flags.value('--output'))}`);
        return 0;
    }

    note(dim(`Started ${id} — waiting… (if this is cut short: ${fetchAgain(id, flags.value('--output'))})`));
    const result = await pollUntilDone(cfg, id);
    return await saveFile(cfg, readOutputUrl(result), flags.value('--output'), id, fetchAgain(id, flags.value('--output')));
}

/** The command that waits for a job already paid for, and saves it. */
const fetchAgain = (id: string, output: string | undefined): string =>
    `vidofy generate get ${id} --wait` + (output !== undefined ? ` --output "${output}"` : '');

/* ── generate get ────────────────────────────────────────────────────────── */

async function getGeneration(argv: readonly string[]): Promise<number> {
    const flags = parseFlags(argv, 1);
    const id = flags.words[0] ?? '';
    if (id === '') { note('Which generation? `vidofy generate get <id>`'); return 2; }
    const other = flags.fields()[0] ?? ['model', 'prompt', 'dry-run'].find((f) => flags.has(`--${f}`));
    if (other !== undefined) throw new UsageError(`\`generate get\` takes --wait and --output, not --${other}.`);

    const cfg = await loadSession();

    if (flags.has('--wait')) {
        const result = await pollUntilDone(cfg, id);
        return await saveFile(cfg, readOutputUrl(result), flags.value('--output'), id, fetchAgain(id, flags.value('--output')));
    }

    const status = await readStatus(cfg, id);

    out(status.status ?? 'unknown');
    if (isTerminalSuccess(status)) {
        const result = mapResult(stripProviderCost(
            await request(cfg, { method: 'GET', path: `generate/result/${encodeURIComponent(id)}` })
        ));
        return await saveFile(cfg, readOutputUrl(result), flags.value('--output'), id, fetchAgain(id, flags.value('--output')));
    }
    if (isTerminalFailure(status)) note(status.error ?? 'It could not be made.');
    return 0;
}

/**
 * One reading of a job.
 *
 * A job that FAILED is not a failed call: it arrives as a refusal with the whole job
 * beside it. Without `allowEnvelopeError` it was taken for a dropped connection, and
 * --wait asked about a dead job for half an hour.
 */
const readStatus = async (cfg: Config, id: string): Promise<GenerationStatus> =>
    mapStatus(stripProviderCost(
        await request(cfg, { method: 'GET', path: `generate/status/${encodeURIComponent(id)}`, allowEnvelopeError: true })
    ));

/* ── the waiting ─────────────────────────────────────────────────────────── */

async function pollUntilDone(cfg: Config, id: string): Promise<GenerationResult> {
    const startedAt = Date.now();
    let lastSaid = '';

    for (;;) {
        if (Date.now() - startedAt > POLL_CEILING_MS) {
            throw new Error(
                `Still not finished after 30 minutes. It may yet complete — `
                + `check with \`vidofy generate get ${id}\`.`
            );
        }

        let status: GenerationStatus;
        try {
            status = await readStatus(cfg, id);
        } catch (err) {
            if (isFinal(err)) throw err;   // no such job, or not this account's: it will not appear by waiting
            /* A blip is not a failure. The job is running on our servers whether
               or not this laptop's wifi held, and killing the wait would leave
               the person with a charge and no file. The 30-minute ceiling is
               what eventually stops us, not one bad response. */
            note(dim(`  (transient: ${err instanceof Error ? err.message : 'network'})`));
            await sleep(POLL_INTERVAL_MS);
            continue;
        }

        const state = status.status ?? 'unknown';
        if (state !== lastSaid) { note(dim(`  ${state}`)); lastSaid = state; }

        if (isTerminalSuccess(status)) {
            return mapResult(stripProviderCost(
                await request(cfg, { method: 'GET', path: `generate/result/${encodeURIComponent(id)}` })
            ));
        }
        if (isTerminalFailure(status)) {
            const msg = status.error ?? state;
            throw new Error(`Generation ${state}: ${msg}`);
        }

        await sleep(POLL_INTERVAL_MS);
    }
}

/* ── THE SUCCESS STATE IS `success`. THERE IS NO `completed`. ──────────────
 *
 * Measured against the live endpoint, which answers {"m_status":"success"},
 * and against the mapper's own list (map/b2c.ts:119):
 *
 *     TERMINAL = success · error · failed · blocked · deleted_media
 *
 * The first version of this file waited for 'completed', a value I invented.
 * The generation finished in seconds, the row said `success`, and the CLI kept
 * polling it for as long as it was allowed to — the worst shape of bug this
 * command can have, because the person has already been charged and the tool
 * says nothing is ready.
 *
 * `done` is the mapper's own flag over that list, so these read it rather than
 * comparing strings a second time: two opinions on one question disagree the
 * day a state is renamed, and the mapper is the one that gets updated. */
const FAILURE_STATES = new Set(['error', 'failed', 'blocked', 'deleted_media']);

const isTerminalSuccess = (s: GenerationStatus): boolean =>
    s.done === true && !FAILURE_STATES.has(s.status ?? '');

const isTerminalFailure = (s: GenerationStatus): boolean =>
    s.done === true && FAILURE_STATES.has(s.status ?? '');

/* ── the file ────────────────────────────────────────────────────────────── */

/* The mapper already normalised the two response shapes into `url`, so there is
   one field to read and no guessing between output_public_url / output_url. */
function readOutputUrl(result: GenerationResult): string {
    const u = result.url;
    return typeof u === 'string' && u.startsWith('http') ? u : '';
}

/**
 * One slug in, every identifier submit needs out.
 *
 * `--model` takes a slug because that is what `models list` prints and what the
 * page tells people to pipe into it. submit needs more than that, and each
 * missing piece failed differently — which is why they are gathered here rather
 * than discovered one at a time by whoever runs the command:
 *
 *   m_model_key  missing → "Please select a valid model to proceed."
 *   m_mode       missing → HTTP 500. The kind of media comes from the mode, so
 *                          without it the request fails with nothing to read.
 *   m_effect_key on an effect model, missing → a default price and an empty
 *                          scene: the wrong amount for the wrong output, with
 *                          no error at all.
 *
 * The same four @vidofy/mcp's toWire sends (src/tools/generation.ts:42-53).
 * They are read from the catalogue, never derived: `flux-schnell-t2i` against
 * `Flux_schnell_t2i` looks like a transformation until a model breaks it.
 *
 * A failure here is not fatal — the form still carries m_slug, pricing works on
 * that alone, so `--dry-run` still answers. Only submit needs the rest, and it
 * says so itself.
 */
interface ModelIdent {
    modelKey: string;
    mode: string;
    effectKey: string;
    /**
     * The model's own `m_options`, kept rather than discarded.
     *
     * It arrives in this same response and costs nothing extra to hold, and it
     * is what lets a refused field be answered with the values that field
     * accepts — see fields.ts. Reading it from a SECOND request would be a
     * second source of truth for the same question.
     */
    options: Record<string, unknown> | null;
    /** The same response, read by @vidofy/mcp: the files the model takes, and how it charges. */
    schema: ModelSchema | null;
}

async function resolveModel(cfg: Config, slug: string): Promise<ModelIdent> {
    try {
        const info = stripProviderCost(
            await request<Record<string, unknown>>(cfg, {
                method: 'GET',
                path: `info/model-info/${encodeURIComponent(slug)}`,
            })
        );
        /* The row is under `model`, NOT `data`. Measured shape:
               { success, by, slug, mode, mode_code, model: { m_model_key, … } }
           I assumed `data` first — the envelope most of /app/v1 uses — and it
           silently returned '', so submit failed with the same "select a valid
           model" as before and the fix looked like it had not worked. */
        const row = (info['model'] ?? info['data'] ?? info) as Record<string, unknown>;

        /* `mode`, the LONG key (text-to-image) — never `mode_code` (t2i). Both
           are in this response, and @vidofy/mcp's schema.ts says which is
           which: the LONG key is what `m_mode` means on submit and on
           model-credits, and what the media row stores. Never post the
           other one. */
        /* m_options may arrive already parsed or still as a JSON string — the
           endpoint has answered both ways. Neither is an error; a shape we
           cannot read simply means no values to suggest later. */
        const raw = row['m_options'];
        let options: Record<string, unknown> | null = null;
        if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
            options = raw as Record<string, unknown>;
        } else if (typeof raw === 'string' && raw !== '') {
            try {
                const parsed: unknown = JSON.parse(raw);
                if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    options = parsed as Record<string, unknown>;
                }
            } catch { /* not JSON — leave it null */ }
        }

        let schema: ModelSchema | null = null;
        try { schema = buildModelSchema(info); } catch { /* only a command that sends a file needs it */ }

        return {
            modelKey: str(row['m_model_key']),
            mode: str(info['mode']),
            effectKey: str(row['m_effect_key']),
            options,
            schema,
        };
    } catch {
        return { modelKey: '', mode: '', effectKey: '', options: null, schema: null };
    }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

function readId(payload: Record<string, unknown>): string {
    const d = (payload['data'] ?? payload) as Record<string, unknown>;
    for (const key of ['media_id', 'm_id', 'id']) {
        const v = d[key];
        if (typeof v === 'string' && v !== '') return v;
    }
    return '';
}

/* ── flags ───────────────────────────────────────────────────────────────── */

interface Flags {
    /** What was typed without a flag, e.g. the id of `generate get <id>`. */
    words: readonly string[];
    has(flag: string): boolean;
    value(flag: string): string | undefined;
    /** Every value of a flag that may be repeated, in the order typed. */
    values(flag: string): readonly string[];
    /** The names of every flag that is not this program's own: the model's fields and files. */
    fields(): string[];
}

/** This program's own flags. Everything else belongs to the model. */
const SWITCHES = new Set(['--dry-run', '--wait']);
const OWN = new Set(['--model', '--prompt', '--output', ...SWITCHES]);

/**
 * Nothing typed is passed over in silence, because what follows is paid for.
 *
 * `--dry_run` used to be an unknown field, dropped by the server, and the job ran.
 * So the two spellings are one flag, a flag without its value is refused, and so is a
 * word that belongs to no flag — "—dry-run" with one long dash, as a chat window
 * writes it, is such a word.
 */
function parseFlags(argv: readonly string[], wordsAllowed = 0): Flags {
    const found = new Map<string, string[]>();
    const words: string[] = [];

    for (let i = 0; i < argv.length; i++) {
        const a = argv[i] ?? '';
        if (!a.startsWith('--')) {
            if (words.length >= wordsAllowed) throw strayWord(a);
            words.push(a);
            continue;
        }
        const eq = a.indexOf('=');
        const typed = eq > 0 ? a.slice(0, eq) : a;
        // `--aspect-ratio`, `--aspect_ratio` and `--m_aspect_ratio` are the same field.
        const own = typed.replace(/_/g, '-');
        const flag = OWN.has(own) ? own : '--' + typed.slice(2).replace(/-/g, '_').replace(/^m_/, '');

        if (SWITCHES.has(flag)) {
            if (eq > 0) throw new UsageError(`${typed} takes no value.`);
            found.set(flag, []);
            continue;
        }
        const next = argv[i + 1];
        const value = eq > 0 ? a.slice(eq + 1) : next !== undefined && !next.startsWith('--') ? (i++, next) : undefined;
        if (value === undefined || (value.trim() === '' && flag !== '--prompt')) throw new UsageError(`${typed} needs a value.`);
        found.set(flag, [...(found.get(flag) ?? []), value]);
    }

    return {
        words,
        has: (f) => found.has(f),
        value: (f) => found.get(f)?.[0],
        values: (f) => found.get(f) ?? [],
        fields: () => [...found.keys()].filter((f) => !OWN.has(f)).map((f) => f.slice(2)),
    };
}

/**
 * The model's fields, as the form wants them.
 *
 * Checked against the model's own description, which comes from the server — so a field
 * added to a model today is accepted today. One it does not have is refused here: the
 * server drops it without a word, and the job would run, and be paid for, without it.
 */
function modelFields(flags: Flags, schema: ModelSchema | null): Record<string, string> {
    const files = fileFlags(schema?.files ?? null);
    const known = schema === null ? null : new Set([...Object.values(schema.wire), 'm_public', 'm_output_number']);
    const form: Record<string, string> = {};
    for (const name of flags.fields()) {
        const values = flags.values(`--${name}`);
        if (files.has(name)) continue;
        const wire = `m_${name}`;
        if (known !== null && !known.has(wire)) {
            const takes = [...Object.keys(schema!.wire).filter((k) => k !== 'prompt'), ...schema!.files.map((f) => flagOf(f, schema!.files))];
            throw new UsageError(
                `This model has no --${name}, so nothing was started.`
                + (takes.length > 0 ? ` It takes: ${takes.map((k) => '--' + k).join(' ')}` : '')
            );
        }
        if (values.length > 1) throw new UsageError(`--${name} was given twice.`);
        // --voice_id takes the name of a voice too: for some models the value is an identifier nobody knows.
        form[wire] = valueNamed(schema?.names[name], values[0] ?? '') ?? values[0] ?? '';
    }
    return form;
}
