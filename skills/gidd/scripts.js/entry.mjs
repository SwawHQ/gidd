import { main } from './gidd.mjs';
import { windowsExitCodes } from './shared/attached-process.mjs';

export async function start(args = process.argv.slice(1)) {
  delete process.env.GIDD_ENTRY_DIRECTORY;
  delete process.env.GIDD_ENTRY_LOADER;
  const code = await main(args);
  if (code > 255) (await windowsExitCodes())?.exit(code);
  process.exitCode = code;
}
