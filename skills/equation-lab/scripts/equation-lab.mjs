import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const args = process.argv.slice(2);
const explicit = args[0] === '--repo';
const root = explicit ? args.splice(0, 2)[1] : fileURLToPath(new URL('../../../', import.meta.url));
const engine = root && resolve(root, 'src/headless-cli.mjs');
if (!engine || !existsSync(engine)) {
  console.error('Equation Lab engine unavailable. Use scripts/run or --repo ROOT.');
  process.exitCode = explicit && !root ? 2 : 1;
} else {
  const { main } = await import(pathToFileURL(engine).href);
  await main(args);
}
