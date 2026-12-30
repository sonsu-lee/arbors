import { closeSync, openSync, readSync, writeSync } from "node:fs";

// Uses the terminal directly: the shell wrapper holds stdout and stderr until arbors exits,
// and piped stdin must not count as an answer.
const openTerminal = (): number => {
  try {
    return openSync("/dev/tty", "r+");
  } catch (cause) {
    throw new Error("cannot ask for confirmation without a terminal", { cause });
  }
};

export const confirm = (question: string): boolean => {
  const terminal = openTerminal();
  const answer = Buffer.alloc(1024);

  writeSync(terminal, `${question} [y/N] `);
  const length = readSync(terminal, answer);
  closeSync(terminal);

  return /^y(es)?$/i.test(answer.toString("utf-8", 0, length).trim());
};
