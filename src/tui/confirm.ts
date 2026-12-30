import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

export const confirm = async (question: string): Promise<boolean> => {
  try {
    // The shell wrapper holds stdout and stderr until arbors exits, which would hide the question.
    writeFileSync("/dev/tty", `${question} [y/N] `);
  } catch (cause) {
    throw new Error("cannot ask for confirmation without a terminal", { cause });
  }

  const rl = createInterface({ input: process.stdin });
  const [answer = ""] = await Promise.race([once(rl, "line"), once(rl, "close")]);
  rl.close();

  return /^y(es)?$/i.test(answer.trim());
};
