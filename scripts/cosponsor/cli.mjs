import { runCli } from './commands.mjs';
runCli().catch(e => {
  console.error(e.message);
  process.exitCode = 1;
});
