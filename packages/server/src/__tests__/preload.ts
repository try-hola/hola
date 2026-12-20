/**
 * Server-package test preload (wired in `packages/server/bunfig.toml`).
 *
 * Runs before any test file is evaluated. `server.ts` decides at module
 * evaluation whether to start its HTTP listener, and a static
 * `import { route } from '../../server'` is hoisted above anything a test file
 * sets at runtime, so the switch has to be set here (hola#674).
 * `server-import-opens-no-port.test.ts` holds this in place.
 */
process.env.HOLA_DISABLE_AUTOSTART = 'true';
