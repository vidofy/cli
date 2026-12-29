/**
 * `--image` and its siblings: a file leaves this machine under the name the model reads.
 *
 * Until 0.1.3 none did — every one was refused before it was opened — and no test sent
 * one. These send real bytes to the stub and read back the field each arrived in.
 */

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { report, stub } from './stub.mjs';

const settings = (more = {}) => ({ label: 'Photo', allowed_extensions: ['jpg', 'png'], max_size: 1, ...more });
const MODELS = {
    single: { m_upload_image: true, m_upload_image_settings: settings() },
    numbered: { m_multi_upload: { active: true, type: 'image', number: 4, min_media: 1, allowed_extensions: ['jpg,png'], max_size: 1 } },
    slots: { m_multi_upload: { active: true, slots: { image: { number: 3, min_media: 1, allowed_extensions: [] }, audio: { number: 1, min_media: 0 } } } },
    frames: { m_upload_frames: true, m_upload_frames_settings: { first_frame: settings(), last_frame: settings() } },
    both: { m_upload_image: true, m_multi_upload: { active: true, slots: { image: { number: 3, min_media: 0 } } } },
    seconds: { m_upload_video: true, m_upload_video_settings: settings({ allowed_extensions: ['mp4'] }), pricing_mode: 'per_second' },
    none: {},
    speech: { m_dynamic_fields: [{ name: 'm_voice_id', type: 'select', label: 'Voice', required: true, options: [
        { text: 'English', value: 'en', is_label: true }, { text: 'Ada — calm, clear reader', value: 'k3Jd82LqPz0sVn4TbW1x' }, { text: 'Bo — quick, cheerful guide', value: 'x9Fh27RtYc6mQa5UeG8z' },
    ] }] },
};

const site = async (model, routes = {}) => {
    const s = await stub('generate', {
        [`GET info/model-info/${model}`]: { raw: { success: true, slug: model, mode: 'image-to-video', model: { m_slug: model, m_model_key: `Key_${model}`, m_name: model, m_options: MODELS[model] ?? {} } } },
        'POST info/model-credits': { raw: { cost_credits: 12 } },
        'POST generate/submit': { data: { media_id: '123' } },
        ...routes,
    });
    for (const f of ['a.jpg', 'b.png', 'clip.mp4', 'voice.mp3', 'notes.txt']) writeFileSync(join(s.home, f), `bytes of ${f}`);
    writeFileSync(join(s.home, 'big.jpg'), Buffer.alloc(1024 * 1024 + 1));
    return s;
};
/** The smallest file that states a length the way an MP4 does. */
const mp4 = (seconds) => {
    const box = (type, body) => { const b = Buffer.alloc(8 + body.length); b.writeUInt32BE(b.length, 0); b.write(type, 4, 'latin1'); body.copy(b, 8); return b; };
    const head = Buffer.alloc(20); head.writeUInt32BE(1000, 12); head.writeUInt32BE(seconds * 1000, 16);
    return Buffer.concat([box('ftyp', Buffer.from('isom')), box('moov', box('mvhd', head))]);
};
/** field → file name, for every file of the submitted form. */
const sent = (s) => Object.fromEntries([...(s.seen.find((x) => x.key === 'POST generate/submit')?.body ?? '')
    .matchAll(/name="([^"]+)"; filename="([^"]+)"/g)].map((m) => [m[1], m[2]]));
const create = (model, ...rest) => ['create', '--model', model, '--prompt', 'x', ...rest];

const goes = (model, args, expected, label) => async (ok) => {
    const s = await site(model);
    try {
        const r = await s.run(create(model, ...args), { signedIn: true });
        ok(r.code === 0 && r.out === '123\n' && JSON.stringify(sent(s)) === JSON.stringify(expected), label, JSON.stringify(sent(s)) + r.err);
        ok(s.seen.find((x) => x.key === 'POST generate/submit').body.includes(`bytes of ${Object.values(expected)[0]}`), 'with its own bytes');
        ok(!/name="m_(image|first_frame|last_frame|image_files)"\r/.test(s.seen.at(-1).body), 'and no path sent as text');
    } finally { s.close(); }
};
const refused = (model, args, word, label) => async (ok) => {
    const s = await site(model);
    try {
        const r = await s.run(create(model, ...args));
        ok(r.code !== 0 && r.out === '' && r.err.includes(word) && s.count('POST generate/submit') === 0, label, `exit ${r.code}: ${r.err}`);
    } finally { s.close(); }
};

/** Typed wrong: refused with exit 2, and nothing is started. */
const typo = (args, word) => async (ok) => {
    const s = await site('single');
    try {
        const r = await s.run(create('single', ...args));
        ok(r.code === 2 && r.out === '' && r.err.includes(word) && s.count('POST generate/submit') === 0, word, `exit ${r.code}: ${r.err.slice(0, 200)}`);
    } finally { s.close(); }
};

/** What was submitted for a voice typed one way or another. */
const voiced = (typed, value) => async (ok) => {
    const s = await site('speech');
    try {
        const r = await s.run(create('speech', '--voice_id', typed), { signedIn: true });
        const body = s.seen.find((x) => x.key === 'POST generate/submit')?.body ?? '';
        ok(r.code === 0 && body.includes(value), `--voice_id ${typed} sends ${value}`, r.err + body.slice(0, 300));
    } finally { s.close(); }
};

await report({
    'a voice by its name': voiced('ada', 'k3Jd82LqPz0sVn4TbW1x'),
    'by its whole name': voiced('Bo — quick, cheerful guide', 'x9Fh27RtYc6mQa5UeG8z'),
    'by its value': voiced('x9Fh27RtYc6mQa5UeG8z', 'x9Fh27RtYc6mQa5UeG8z'),
    'a voice the model does not have goes as typed, for the site to refuse': voiced('Nobody', 'Nobody'),
    'one image': goes('single', ['--image', 'a.jpg'], { m_image: 'a.jpg' }, 'a model with one image reads m_image'),
    'a numbered list': goes('numbered', ['--image', 'a.jpg', '--image=b.png'], { m_multi_file_0: 'a.jpg', m_multi_file_1: 'b.png' }, 'repeated --image fills the list, in order'),
    'a list for each kind': goes('slots', ['--image', 'b.png', '--audio', 'voice.mp3'], { m_multi_image_file_0: 'b.png', m_multi_audio_file_0: 'voice.mp3' }, 'each kind is numbered apart, and undeclared types fall back to the usual ones'),
    'two frames': goes('frames', ['--first_frame', 'a.jpg', '--last_frame', 'b.png'], { m_first_frame: 'a.jpg', m_last_frame: 'b.png' }, 'the first and the last frame are files'),
    'an image and a list of images': goes('both', ['--image', 'a.jpg', '--image_files', 'b.png'], { m_image: 'a.jpg', m_multi_image_file_0: 'b.png' }, '--image is the single one, --image_files the list'),

    'dashes and prefixes': goes('frames', ['--first-frame', 'a.jpg', '--m_last_frame', 'b.png'], { m_first_frame: 'a.jpg', m_last_frame: 'b.png' }, 'other spellings of a field reach it'),

    'a field it does not have': typo(['--aspct_ratio', '1:1'], 'no --aspct_ratio'),
    'a frame it does not have': typo(['--first_frame', 'a.jpg'], 'no --first_frame'),
    'one long dash': typo(['\u2014dry-run'], 'two plain dashes'),
    'a prompt without quotes': typo(['red', 'bicycle'], 'Did not expect "red"'),
    'a field without a value': typo(['--duration', '--wait'], '--duration needs a value'),
    'a prompt typed twice': typo(['--prompt', 'y'], 'given twice'),
    'an empty output': typo(['--output', ''], '--output needs a value'),

    async 'the other spelling of --dry-run, and --help'(ok) {
        const s = await site('single');
        try {
            ok((await s.run(create('single', '--dry_run'))).out === '12\n', '--dry_run is --dry-run');
            const h = await s.run(create('single', '--help'));
            ok(h.code === 0 && h.out === '' && h.err.includes('vidofy generate create'), '--help shows the help', h.err.slice(0, 80));
            ok(s.count('POST generate/submit') === 0, 'and neither starts anything');
        } finally { s.close(); }
    },

    async 'the same pictures the other way round'(ok) {
        const s = await site('frames');
        try {
            await s.run(create('frames', '--first_frame', 'a.jpg', '--last_frame', 'b.png'));
            await s.run(create('frames', '--first_frame', 'b.png', '--last_frame', 'a.jpg'));
            await s.run(create('frames', '--last_frame', 'b.png', '--first_frame', 'a.jpg'));
            const keys = s.seen.filter((x) => x.key === 'POST generate/submit').map((x) => x.headers['idempotency-key']);
            ok(keys.length === 3 && keys[0] !== keys[1], 'is another request, not a repeat of the first');
            ok(keys[0] === keys[2], 'while the order they are typed in changes nothing');
        } finally { s.close(); }
    },

    async 'a job that failed, and one that is not there'(ok) {
        const s = await site('single', {
            'GET generate/status/9': { raw: { success: false, status: 'failed', error: 'FAILED', message: 'It was refused.', data: { m_id: '9', m_status: 'failed', m_api_error: 'It was refused.' } } },
            'GET generate/status/8': { http: 404, error: 'NOT_FOUND', message: 'No such generation.' },
        });
        try {
            const f = await s.run(['get', '9', '--wait']);
            ok(f.code === 1 && s.count('GET generate/status/9') === 1 && f.err.includes('failed'), 'a failed job ends the wait at once', f.err);
            const g = await s.run(['get', '9']);
            ok(g.code === 0 && g.out === 'failed\n', 'and is a state like any other without --wait', g.out + g.err);
            const n = await s.run(['get', '8', '--wait']);
            ok(n.code === 1 && s.count('GET generate/status/8') === 1, 'an unknown id is not waited for', n.err);
        } finally { s.close(); }
    },

    async 'paid for, then something breaks'(ok) {
        let status = 200;
        const s = await site('single', {
            'GET generate/status/123': { raw: { success: true, data: { m_id: '123', m_status: 'success' } } },
            'GET generate/result/123': () => ({ raw: { success: true, data: { m_id: '123', m_status: 'success', result: { output_public_url: `${s.base}/file/x.png` } } } }),
            'GET /file/x.png': () => (status === 200 ? { bytes: Buffer.from('PNG') } : { http: status, error: 'GONE' }),
        });
        try {
            const d = await s.run(create('single', '--wait', '--output', './'));
            ok(d.code === 0 && d.last.endsWith('/vidofy-123.png'), '--output with a directory keeps the generated name', d.out + d.err);
            status = 403;
            const e = await s.run(create('single', '--wait', '--output', 'x.png'));
            ok(e.code === 1 && e.out === '' && /could not be saved[^]*without paying again: vidofy generate get 123 --wait --output "x\.png"/.test(e.err), 'a failed download says how to fetch it without paying', e.err);
        } finally { s.close(); }
        const t = await site('single', { 'POST generate/submit': { http: 401, error: 'AUTH_REQUIRED', message: 'Sign in again.' } });
        try { ok((await t.run(create('single'))).code === 3, 'a token that is no longer accepted is exit 3'); } finally { t.close(); }
    },

    'not for this model': refused('frames', ['--image', 'a.jpg'], '--first_frame, --last_frame', 'names the files it does take'),
    'a model without files': refused('none', ['--image', 'a.jpg'], 'takes no files', 'says so'),
    'two for one': refused('single', ['--image', 'a.jpg', '--image', 'b.png'], 'takes one file', 'a second image is not dropped in silence'),
    'the same input twice': refused('numbered', ['--image', 'a.jpg', '--image_files', 'b.png'], 'same input', 'two flags for one input'),
    'a flag with no path': refused('single', ['--image', '--wait'], 'needs a value', 'nothing is made without the picture'),
    'a private file': refused('single', ['--image', 'notes.txt'], 'accepts .jpg, .png', 'a type the model does not take never leaves the disk'),
    'too large': refused('single', ['--image', 'big.jpg'], 'up to 1 MB', 'nor one over its limit'),
    'missing': refused('single', ['--image', 'nowhere.jpg'], 'nowhere.jpg', 'nor one that is not there'),

    async 'the price'(ok) {
        const s = await site('numbered');
        try {
            const r = await s.run(create('numbered', '--image', 'a.jpg', '--image', 'b.png', '--dry-run'));
            ok(r.code === 0 && r.out === '12\n' && s.form('POST info/model-credits').get('m_multi_files_count') === '2', 'counts the images, for the models that charge for them', s.seen.at(-1)?.body);
            ok(s.count('POST generate/submit') === 0, 'and starts nothing');
        } finally { s.close(); }
        const t = await site('seconds');
        try {
            const r = await t.run(create('seconds', '--video', 'clip.mp4', '--dry-run'));
            ok(r.out === '12\n' && r.err.includes('length of the clip'), 'a price that is only a floor says so', r.err);
            writeFileSync(join(t.home, 'clip.mp4'), mp4(7.2));
            const m = await t.run(create('seconds', '--video', 'clip.mp4', '--dry-run'));
            ok(new URLSearchParams(t.seen.at(-1).body).get('m_input_duration') === '8' && !m.err.includes('length of the clip'), 'a clip that states its length is priced by it', t.seen.at(-1).body + m.err);
        } finally { t.close(); }
    },

    async 'a model that could not be read'(ok) {
        const s = await site('single', { 'GET info/model-info/single': { http: 404, error: 'NOT_FOUND', message: 'x' } });
        try {
            const r = await s.run(create('single', '--image', 'a.jpg'));
            ok(r.code === 1 && s.count('POST generate/submit') === 0, 'a file is never sent under a guessed name', r.err);
        } finally { s.close(); }
    },
});
