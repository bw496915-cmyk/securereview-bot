import { runCli } from './greet.ts';

export { greet, runCli } from './greet.ts';

if (import.meta.main) {
  runCli();
}
