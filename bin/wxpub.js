#!/usr/bin/env node
import { main } from '../src/cli.js';

main(process.argv.slice(2)).catch((err) => {
  console.error('\x1b[31m✗\x1b[0m ' + (err && err.message ? err.message : err));
  if (process.env.WXPUB_DEBUG) console.error(err);
  process.exit(1);
});
