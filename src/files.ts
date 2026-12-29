/**
 * Which files a command sends, and under which name.
 *
 * ── The model says, not this program ────────────────────────────────────────
 * "Send a photo" is one flag to a person and four different things on the wire: one
 * model reads a single image, another a numbered list of them, a third numbers each
 * kind of file apart, a fourth wants a first and a last frame. A file under any other
 * name is dropped, and the model is then told nothing was sent.
 *
 * So the names, the accepted types and the size limits come from the model's own
 * description, through the reader @vidofy/mcp already has. Until 0.1.3 this program
 * sent `--image` under one fixed name and with no accepted types — and a file whose
 * types are unknown is refused before it is read, so no `--image` ever left the
 * machine.
 */

import { readFile } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import type { FileField } from '@vidofy/mcp/backend';
import { durationSecFromBuffer } from '@vidofy/mcp/media-duration';
import type { FileInput } from '@vidofy/mcp/schema';
import { UsageError } from './errors.js';

/** The short flags. Each means "the model's input of this kind", whatever it is called there. */
const KINDS = ['image', 'video', 'audio'] as const;
/** Names that mean a file on any model, so one is known as a file even when the model could not be read. */
const ALWAYS = [...KINDS, 'first_frame', 'last_frame', 'image_files', 'video_files', 'audio_files'];

const VIDEO = new Set(['mp4', 'mov', 'webm']);
const AUDIO = new Set(['mp3', 'wav', 'm4a', 'ogg']);

export interface ChosenFiles {
    files: FileField[];
    /** How many were given to each list, for the price: some models charge for more than the first few. */
    counts: Record<string, string>;
    /** Those with a length, clips and recordings: some models charge by it. */
    videos: string[];
    audios: string[];
}

/** Every flag that names a file for this model, without its dashes. */
export function fileFlags(slots: readonly FileInput[] | null): Set<string> {
    return new Set(slots === null ? ALWAYS : [...KINDS, ...slots.map((s) => s.name)]);
}

/**
 * @param slots the model's file inputs, or null when its description could not be read
 */
export function chooseFiles(
    slots: readonly FileInput[] | null,
    flags: { values(flag: string): readonly string[] }
): ChosenFiles {
    const files: FileField[] = [];
    const counts: Record<string, string> = {};
    const filled = new Map<FileInput, string>();
    const videos: string[] = [];
    const audios: string[] = [];

    for (const name of fileFlags(slots)) {
        const paths = flags.values(`--${name}`);
        if (paths.length === 0) continue;
        if (slots === null) {
            throw new Error('Could not read which files this model takes, so nothing was sent. Try again in a moment.');
        }

        // `--image` is the single image when the model has one, and its list of images when it has not.
        const slot = slots.find((s) => s.name === name) ?? slots.find((s) => s.name === `${name}_files`);
        if (slot === undefined) {
            const takes = slots.map((s) => `--${flagOf(s, slots)}`);
            throw new UsageError(
                `This model takes no --${name}. `
                + (takes.length > 0 ? `The files it takes: ${takes.join(', ')}` : 'It takes no files.')
            );
        }
        const other = filled.get(slot);
        if (other !== undefined) throw new UsageError(`--${other} and --${name} are the same input of this model. Use one of them.`);
        filled.set(slot, name);

        const numbered = slot.wire.endsWith('_N');
        if (!numbered && paths.length > 1) {
            throw new UsageError(`--${name} takes one file for this model, but ${paths.length} were given.`);
        }
        paths.forEach((path, i) => {
            files.push({
                field: numbered ? slot.wire.replace(/_N$/, `_${i}`) : slot.wire,
                path: resolve(path),
                label: `--${name}`,
                accept: slot.accepts,
                ...(slot.maxSizeMb !== null ? { maxSizeMb: slot.maxSizeMb } : {}),
                ...(slot.maxDurationSec !== null ? { maxDurationSec: slot.maxDurationSec } : {}),
            });
            if (slot.accepts.some((type) => VIDEO.has(type))) videos.push(resolve(path));
            else if (slot.accepts.some((type) => AUDIO.has(type))) audios.push(resolve(path));
        });
        // m_multi_file_N → m_multi_files_count · m_multi_image_file_N → m_multi_image_files_count
        if (numbered) counts[slot.wire.replace(/_file_N$/, '_files_count')] = String(paths.length);
    }
    return { files, counts, videos, audios };
}

/**
 * The seconds a model that charges by length will count: 0 when nothing sent counts, and
 * null when a file does not state its length — the price is then a floor, and the caller
 * says so.
 *
 * `rule` is the model's own: which of the two kinds counts, the longer, or both.
 */
export async function billedSeconds(chosen: ChosenFiles, rule: unknown): Promise<number | null> {
    const total = async (paths: readonly string[]): Promise<number | null> => {
        let sum = 0;
        for (const path of paths) {
            const seconds = await readFile(path).then((b) => durationSecFromBuffer(b, extname(path)), () => null);
            if (seconds === null) return null;
            sum += seconds;
        }
        return sum;
    };
    const video = rule === 'audio' ? 0 : await total(chosen.videos);
    const audio = rule === 'video' ? 0 : await total(chosen.audios);
    if (video === null || audio === null) return null;
    return Math.ceil(rule === 'total' ? video + audio : Math.max(video, audio));
}

/** What to type for a slot: the short flag when it reaches it, its own name otherwise. */
export function flagOf(slot: FileInput, slots: readonly FileInput[]): string {
    const short = slot.name.replace(/_files$/, '');
    return (KINDS as readonly string[]).includes(short) && !slots.some((s) => s !== slot && s.name === short) ? short : slot.name;
}
