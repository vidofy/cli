#!/usr/bin/env node
/**
 * vidofy — the command line for Vidofy.
 *
 * ── Exit codes, because scripts read them ───────────────────────────────────
 *   0  it worked
 *   1  the request failed (network, server, a refused generation)
 *   2  you asked for something that does not exist (bad flag, unknown mode)
 *   3  not signed in
 *
 * 2 and 3 are separated on purpose: a CI job that gets 3 should re-run
 * `auth login` or fix VIDOFY_TOKEN, while one that gets 2 has a typo in its own
 * command and retrying will never help. Collapsing both into 1 is what makes a
 * pipeline retry forever on a mistake it cannot fix.
 *
 * ── No argument-parsing dependency ──────────────────────────────────────────
 * The page sells `npm i -g @vidofy/cli` as quick, and the surface here is small
 * and fixed. A parser library would be more code to audit than the twenty lines
 * it replaces, and it is the kind of dependency that later pulls in six more.
 */

import { VERSION } from './version.js';
import { NotSignedInError } from './session.js';
import { UsageError } from './errors.js';
import { hintsOf } from './fields.js';
import { fail, note, out, dim, bold } from './ui.js';
import { balanceCommand } from './commands/balance.js';
import { modelsCommand } from './commands/models.js';
import { authCommand } from './commands/auth.js';
import { generateCommand } from './commands/generate.js';
import { adsCommand, HELP as ADS_HELP } from './commands/ads.js';

const USAGE = `${bold('vidofy')} — generate AI video, images and voice from your terminal

  vidofy auth login              browser sign-in, token in ~/.vidofy/
  vidofy auth status             who is signed in
  vidofy auth logout             forget the token on this machine

  vidofy balance                 credits left on your account
  vidofy models list             every mode
  vidofy models list --mode t2i  every model in one mode

  vidofy generate create --model <slug> --prompt "…"
      --dry-run                  print the price and stop, spending nothing
      --wait                     wait for it, download it, print the path last
      --output <path>            where to write it
      --image <path>             send a file from this machine (repeat for several)
  vidofy generate get <id>       a generation you started earlier

  vidofy ads styles              a video ad of your product: the styles
  vidofy ads style <style>       its lengths, presenters and templates
  vidofy ads products            your products
  vidofy ads add-product --name "…" --photo <path>
  vidofy ads create --style <style> --product <id> --presenter <id>
      --dry-run  --wait  --output <path>      as above
  vidofy ads get <id>            an ad you started earlier
  vidofy ads list                your latest ads
  vidofy ads --help              and: a product from a link, your presenters, your brands

  --help        this
  --version     ${VERSION}

Docs: https://vidofy.ai/cli`;

async function main(argv: readonly string[]): Promise<number> {
    const [command, ...rest] = argv;

    if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
        note(USAGE);
        return command === undefined ? 2 : 0;
    }
    if (command === '--version' || command === '-v') {
        out(VERSION);
        return 0;
    }

    // `vidofy generate create … --help` asks for help. It must never start the job it asks about.
    if (rest.includes('--help') || rest.includes('-h')) {
        note(command === 'ads' ? ADS_HELP : USAGE);
        return 0;
    }

    switch (command) {
        case 'balance':
            return balanceCommand(rest);
        case 'models':
            return modelsCommand(rest);
        case 'auth':
            return authCommand(rest);
        case 'generate':
            return generateCommand(rest);
        case 'ads':
            return adsCommand(rest);
        default:
            note(`Unknown command "${command}".`);
            note();
            note(USAGE);
            return 2;
    }
}

main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((err: unknown) => {
        if (err instanceof NotSignedInError) {
            fail(err.message);
            process.exitCode = 3;
            return;
        }
        if (err instanceof UsageError) {
            note(err.message);
            process.exitCode = 2;
            return;
        }
        // Everything else: the message, and the stack only when asked for it.
        // A stack trace is the right thing for us and the wrong thing for
        // someone who mistyped a model slug.
        const message = err instanceof Error ? err.message : String(err);
        fail(message);

        /* Under it, the flag and the values — when the failure was about a
           field. The server's message names a human label ("Aspect Ratio") and
           nothing typeable; these lines are the rest of that answer. stderr,
           like every other line a person reads. */
        for (const line of hintsOf(err)) note(line);
        if ((process.env['VIDOFY_DEBUG'] ?? '') !== '' && err instanceof Error && err.stack) {
            note(dim(err.stack));
        }
        // A token the site no longer accepts is the same problem as no token: sign in, do not retry.
        const http = (err as { httpStatus?: unknown } | null)?.httpStatus;
        process.exitCode = http === 401 ? 3 : 1;
    });
