export function greet(name = 'Bun'): string {
  return `Hello via ${name}!`;
}

export function runCli(
  argv: readonly string[] = process.argv.slice(2),
  write: (line: string) => void = console.log,
): number {
  write(greet(argv[0]));
  return 0;
}
