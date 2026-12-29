# @vidofy/cli

[![npm](https://img.shields.io/npm/v/@vidofy/cli?color=cb3837&logo=npm)](https://www.npmjs.com/package/@vidofy/cli)
[![node](https://img.shields.io/badge/node-%E2%89%A518-5fa04e?logo=node.js&logoColor=white)](https://nodejs.org)
[![licence](https://img.shields.io/badge/licence-MIT-blue)](./LICENSE)

Generate AI **video, images, audio and speech from your terminal** — one command,
billed to your own [Vidofy](https://vidofy.ai) account. Scriptable, pipeable,
CI-ready.

Over 570 models, including **Gemini Omni**, **Kling 4.0**, **Flux 2**,
**Seedance 2.5**, **Wan 2.7**, **Hailuo 2.3**, **Runway**, **Luma Ray 2**,
**Qwen Image 3.0**, **Vidu Q3** and **LTX 2** — text-to-video, image-to-video,
text-to-image, image editing, video and photo effects, lipsync, text-to-speech
and voice cloning.

```bash
npm i -g @vidofy/cli
vidofy auth login
vidofy generate create --model nano-banana-2-t2i --prompt "a red bicycle" \
    --aspect_ratio 1:1 --wait
```

Needs Node 18 or newer. Works on macOS, Linux, Windows, and inside a container.

Most models require at least one option of their own — this one wants an aspect
ratio. You never have to guess which: leave it out and the error names it, or run
the command with `--dry-run` first, which prices it without spending anything.
See [*Model options*](#model-options).

---

## Signing in

```bash
vidofy auth login
```

Opens your browser, you approve once, and the token is written to
`~/.vidofy/credentials.json`. **No API key to copy into a config file.**

The approval happens on vidofy.ai, where your existing session identifies you —
this program never sees your password.

```bash
vidofy auth status     # which account, without a network call
vidofy auth logout     # forget the token on this machine
```

### On a server, or in CI

Create a **personal token** at **vidofy.ai → Studio → Account → MCP Access**, and
give it to the runner:

```bash
export VIDOFY_TOKEN="vmt_..."
```

**Do not copy the token out of `~/.vidofy/`.** This page used to tell you to, and
it does not work: `vidofy auth login` obtains its token through the browser
sign-in, which binds it to that one client. Sent any other way it is refused —
with the unhelpfully general *"This MCP token is not valid. Create a new one"*,
which no new sign-in would fix. A token you create on the account page carries no
such binding, which is what makes it the one to put in an environment variable.

It is also the safer half of the trade. A CI token is a separate credential you
can revoke on its own; copying your workstation's means revoking one revokes both,
usually at the least convenient moment.

`VIDOFY_TOKEN` takes precedence over the file, so a CI runner cannot pick up a
developer's token from a mounted home directory.

---

## Commands

### `vidofy balance`

```console
$ vidofy balance
494
credits · you@example.com
```

The number is on **stdout**; the label is on stderr. So this works:

```bash
if [ "$(vidofy balance)" -lt 100 ]; then echo "top up"; fi
```

### `vidofy models list [--mode <mode>]`

```console
$ vidofy models list --mode text-to-image
gpt-image-2-5-t2i
nano-banana-2-t2i
…
```

`--mode` accepts any of the three spellings a mode has — `text-to-image`, `t2i`,
or `Text to Image`. With no `--mode` it lists the modes instead.

**The modes, and roughly what each holds:**

| Mode | `--mode` | What it does |
|---|---|---|
| Video Effects | `video-effects` | one-click effects applied to a clip |
| Image to Video | `i2v` | animate a still — Gemini Omni, Kling 4.0, Hailuo 2.3, Wan 2.7 |
| Text to Video | `t2v` | a clip from a prompt — Gemini Omni, Seedance 2.5, LTX 2, Vidu Q3 |
| Photo Effects | `photo-effects` | one-click effects applied to a photo |
| Text to Image | `t2i` | an image from a prompt — Flux 2, Qwen Image 3.0, Nano Banana |
| Image to Image | `i2i` | edit or restyle an existing image |
| First to Last Frame | `flf2v` | a clip that travels between two stills |
| Reference to Video | `r2v` | a clip that keeps a reference subject |
| Image Tools | `image-tools` | upscale, remove background, and similar |
| Video to Video | `v2v` | restyle or transform an existing clip |
| Text to Speech | `t2s` | speech from text |
| Lip Sync | `lipsync` | match a face to an audio track |
| Motion Control | `m2c` | drive motion from a reference |
| Voice Cloning | `v2c` | speech in a cloned voice |

The catalogue changes without a release of this package — `vidofy models list`
always answers from the server, never from a table baked in here.

One slug per line on stdout, so:

```bash
MODEL=$(vidofy models list --mode t2i | head -1)
```

### `vidofy generate create`

```bash
vidofy generate create --model <slug> --prompt "…" [options]
```

| Option | What it does |
|---|---|
| `--dry-run` | Prints the cost and exits. **Nothing is charged and no job starts.** |
| `--wait` | Waits, downloads the result, prints its absolute path as the last line. |
| `--output <path>` | With `--wait`: write it there. Missing directories are created; a directory keeps the generated name. |
| `--image <path>` | Send a file from this machine. Same for `--video`, `--audio`. See *Sending files* below. |
| `--<field>` | Any other flag is one of the model's own fields — see *Model options* below. |

**Sending files.** `--image`, `--video` and `--audio` go to whichever input of that kind
the model has. When it takes several, repeat the flag:

```bash
vidofy generate create --model nano-banana-2-i2i --prompt "put the lamp on this desk" \
    --image lamp.jpg --image desk.jpg --aspect_ratio 1:1 --wait
```

A model that animates between two stills takes `--first_frame` and `--last_frame`, and
an input with a name of its own takes that name. The type and size are checked against
the model's own limits before anything is uploaded, and a file the model has no use for
is refused with the list of what it takes. A few models charge by the length of the clip
you send. It is measured here for the price; when a file does not state its length, the
price shown is the least it can cost, and the command says so.

**Price it first:**

```console
$ vidofy generate create --model nano-banana-2-t2i --prompt "…" --aspect_ratio 1:1 --dry-run
12 credits
12
Dry run — nothing was charged and no job was started.
```

**Wait for it, and capture the file:**

```bash
HERO=$(vidofy generate create --model nano-banana-2-t2i --prompt "a red bicycle" \
        --aspect_ratio 1:1 --wait)
open "$HERO"
```

The path is the **last line on stdout**, and it is the only thing on stdout —
progress goes to stderr. That is what makes `$( )` work.

**Or don't wait:**

```console
$ vidofy generate create --model nano-banana-2-t2i --prompt "…" --aspect_ratio 1:1
8446935260421334812574237
Started. Follow it with: vidofy generate get 8446935260421334812574237
```

### `vidofy generate get <id>`

```bash
vidofy generate get <id>            # prints the status, and saves the file once it is ready
vidofy generate get <id> --wait     # waits, saves it, prints the path
```

### `vidofy ads` — a video ad of your product

You give photos of the product and choose a style; Vidofy writes the script and makes
the ad. Presenters are AI people, not real customers. There is no model to pick.

```bash
vidofy ads styles                                   # UGC review, unboxing, TV commercial, …
vidofy ads style ugc-review                         # its lengths, shapes, presenters, templates

PRODUCT=$(vidofy ads add-product --name "Lumo Lamp" --photo lamp.jpg --feature "Warm light")

vidofy ads create --style ugc-review --product "$PRODUCT" --presenter 182 --dry-run
AD=$(vidofy ads create --style ugc-review --product "$PRODUCT" --presenter 182 --wait)
```

`--dry-run`, `--wait` and `--output` do what they do for `generate create`. An ad takes
about three minutes, and it is private to your account.

| Option of `ads create` | What it does |
|---|---|
| `--style`, `--product` | Required. From `ads styles` and `ads products`. |
| `--presenter <id>` | Who appears. Some styles need one, some show the product alone. |
| `--seconds`, `--aspect_ratio`, `--language` | One of the values `ads style` prints. |
| `--request "…"` | What the ad should say or feel like. Vidofy writes the script from it. |
| `--script "…"` | Your own spoken lines, said word for word. |
| `--template <id>` | Follow a finished ad scene by scene, for your product. |
| `--no-brand` | Without the brand of the product. See *Brands* below. |
| `--quote <code>` | Make the ad of a price you already have. See below. |

`ads add-product` takes 1 to 4 `--photo` (JPG, PNG or WEBP, up to 10 MB, the product
alone: a photo with a face is refused), and optionally `--description`,
`--pronunciation`, and up to 10 `--feature`.

```bash
vidofy ads products          # ids of your products
vidofy ads list              # ids of your latest ads
vidofy ads get <id> --wait   # wait for one, download it, print the path
```

#### A product from its page

```bash
vidofy ads read-product https://your-store.com/lamp          # what the page says, and nothing is saved
vidofy ads read-product https://your-store.com/lamp --save   # saves it as it was read, prints its id
vidofy ads edit-product <id> --description "…" --photo new.jpg
vidofy ads delete-product <id> --yes
```

Without `--save` it prints one fact a line: `name`, `description`, `feature`, `photo` and
`link_token`, each with a tab after it. Read them before you save: an ad says them as fact.
`read-product --photo lamp.jpg` writes the text from your own photos instead. Some stores do
not let their pages be read; use your photos then.

#### Presenters of your own

Every style offers presenters. To cast your own:

```bash
vidofy ads people            # the ones you made, and what a new one costs
vidofy ads add-person --name Maya --gender female --age 30s \
    --description "Curly dark hair, a green linen shirt" --dry-run
MAYA=$(vidofy ads add-person --name Maya --gender female --age 30s \
    --description "Curly dark hair, a green linen shirt")
vidofy ads person "$MAYA"    # wait for the picture and save it
```

`--photo` adds pictures for the look, up to 4, and `--from <id>` keeps a person you have and
changes what the description says. **The same command again returns the same person and charges
nothing;** `--take 2` asks for another one from the same details.

#### Brands

A product with a brand makes ads that speak for it: its tone, the words it never says, its
closing line, and two seconds of its logo, colour and website at the end if you want them.
`ads create` says so before it charges, and `--no-brand` makes one without it.

```bash
vidofy ads read-brand your-brand.com                 # its voice and colours, its logos saved here
vidofy ads add-brand --name "Lumo" --website your-brand.com --tone "warm, plain" \
    --avoid "cheap" --logo your-brand.com-logo-1.png --end-card --product "$PRODUCT"
vidofy ads try-brand <id>                            # two lines in its voice
vidofy ads edit-brand <id> --no-end-card
vidofy ads read-brand your-brand.com --products      # what the site sells
```

`vidofy ads get <id> --without-end-card` downloads an ad without the card of its brand.

**Running `ads create` twice makes two ads.** A second run is a second version, and is
charged as one. If a run was cut short, do not start again: it printed a
`--quote <code>` line before anything was charged, and that command finishes the same
ad. One code makes one ad, however often you send it, and a code nobody used expires
after about 15 minutes.

---

## Model options

Every model has its own fields — aspect ratio, duration, resolution, quality,
voice, and others that differ per model. Pass them as flags:

```bash
vidofy generate create --model gemini-omni-1-2-flash-t2v --prompt "…" \
    --aspect_ratio 16:9 --duration 8 --resolution 1080p --wait
```

The CLI does not keep a list of these: it asks the model. New fields added to a model
work the day they are added, without updating this package.

**You do not have to look them up first.** A required option you left out, or a
value the model does not accept, comes back with the flag and the list:

```console
$ vidofy generate create --model flux-schnell-t2i --prompt "…" --aspect_ratio 7:3 --dry-run
✗ Please choose a valid value for: Aspect Ratio.
  --aspect_ratio  one of: 1:1, 3:4, 4:3, 9:16, 16:9   (you sent 7:3)
```

Put `--dry-run` on it and that costs nothing at all — it prices the request and
stops, so this is a free way to find out what a model wants.

To browse them instead, open the model on
[vidofy.ai/en/models](https://vidofy.ai/en/models) — the same options the page
shows are the flags this CLI takes, and the price it shows is in the same coins
this CLI spends.

**A flag the model does not have is refused**, with exit `2`, before anything is
charged. So a typo like `--aspct_ratio` costs nothing, and the error lists the flags
the model does take. `--aspect-ratio` and `--aspect_ratio` are the same flag.

---

## Exit codes

| | |
|---|---|
| `0` | It worked |
| `1` | The request failed — network, server, or a refused generation |
| `2` | You asked for something that does not exist — a bad flag, an unknown mode |
| `3` | Not signed in, or a token the site no longer accepts |

`2` and `3` are separate on purpose: a job that gets `3` should refresh its
token, while one that gets `2` has a mistake in its own command and retrying
will never help.

---

## Troubleshooting

**`Not signed in. Run `vidofy auth login`…`** — exit `3`. No token on this
machine. On a server with no browser, set `VIDOFY_TOKEN` instead (see *On a
server, or in CI*).

**`All of 7421, 7422, 7423, 7424, 7425 are in use`** — `auth login` waits for the
browser on one of five loopback ports, and every one is taken. Free one and run
it again. The ports are fixed because the sign-in redirect must match a list the
server publishes; a random port cannot be on it.

**`That is an API key (vky_…)`** — this CLI signs in to a personal Vidofy account
and spends its coins. It does not take an API key. Run `vidofy auth login`.

**`--model is required`** — exit `2`. Find one with
`vidofy models list --mode t2i`.

**`Missing required fields: …`** / **`Please choose a valid value for: …`** — the
model wants an option you did not send, or one it does not accept. The line under
the error names the flag and lists what it takes, so there is nothing to look up:

```console
$ vidofy generate create --model flux-schnell-t2i --prompt "a red bicycle" --dry-run
✗ Missing required fields: Aspect Ratio
  --aspect_ratio  one of: 1:1, 3:4, 4:3, 9:16, 16:9
```

**`This model has no --…`** — exit `2`, nothing was charged. The flag is misspelled, or
belongs to another model. The rest of the line lists what this one takes.

**`It may have started all the same`** — no answer came back after the job was sent. Run
the same command again within a minute: it finds the job and does not charge twice.
After that it would be a new one, so look at your latest work on the site first.

**`It is ready, but it could not be saved`** — it is made and paid for. The line under
the error is the command that fetches it, at no cost.

**`Could not price this first`** — the estimate failed, not the generation. With
`--dry-run` nothing was charged; without it the job still ran and was billed at
the real price.

**`Finished, but the result carried no file URL`** — the generation reached a
final state with no output. Nothing to download; check it with
`vidofy generate get <id>`.

Set `VIDOFY_DEBUG=1` to print a stack trace on any failure.

---

## Environment

| Variable | Effect |
|---|---|
| `VIDOFY_TOKEN` | Use this token instead of `~/.vidofy/`. The CI path. |
| `VIDOFY_API_BASE` | Point at a different origin. Defaults to `https://vidofy.ai`. |
| `VIDOFY_CONFIG_DIR` | Store credentials somewhere other than `~/.vidofy/`. |
| `VIDOFY_DEBUG` | Print a stack trace on failure. |
| `NO_COLOR` | Turn off colour. Also off automatically when stderr is not a terminal. |

---

## How this relates to the MCP connector

Same account, same balance, same models. The difference is who is typing.

- **This CLI** — you, or a script, or a coding agent that already lives in your
  shell. It can read files straight off your disk.
- **[The MCP connector](https://vidofy.ai/mcp)** — Claude or ChatGPT, in a
  conversation. Nothing to install: you paste one URL.

A generation started in either shows up in the same studio history.

---

## Development

```bash
npm install
npm test
```

The tests assert the contract published at
[vidofy.ai/cli](https://vidofy.ai/cli) and run with no network and no
credentials.

This package depends on [`@vidofy/mcp`](https://github.com/vidofy/mcp) for its
HTTP layer — signing in, retries, and the key that makes the same command, sent again
within a minute, find the first job instead of paying for a second — so there is one audited path to the API rather than
two that drift.

## Licence

MIT
