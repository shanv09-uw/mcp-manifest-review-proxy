import { spawn, type ChildProcessByStdio, type SpawnOptions } from "node:child_process";
import type { Readable, Writable } from "node:stream";

/** Child with stdin/stdout piped and stderr inherited, as the relay always spawns it. */
export type RelayChild = ChildProcessByStdio<Writable, Readable, null>;

/**
 * Quote one argument for cmd.exe. Only used on Windows, where commands
 * like `npx` and `npm` are `.cmd` shims that Node cannot spawn without
 * a shell (spawn reports ENOENT or EINVAL). Arguments are wrapped in
 * double quotes when they contain whitespace or cmd metacharacters.
 *
 * Known limitation: `%VAR%` expansion still happens inside double
 * quotes under cmd.exe. Server commands come from the user's own MCP
 * config, so this is acceptable for the prototype, but it should be
 * revisited before this runs on untrusted input.
 */
function quoteForCmd(arg: string): string {
  if (arg.length > 0 && !/[\s&|<>^"%()]/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

/**
 * Spawn a child process in a way that works on Linux, macOS, and
 * Windows. On POSIX this is a plain spawn with no shell. On Windows
 * the command line is assembled by hand and run through the shell so
 * that `.cmd` shims (npx, npm, tsx, ...) resolve.
 */
export function spawnPortable(command: string, args: string[], options: SpawnOptions): RelayChild {
  if (process.platform === "win32" && /(?:\.(?:cmd|bat)$|^(?:npx|npm|tsx)$)/i.test(command)) {
    const line = [command, ...args].map(quoteForCmd).join(" ");
    return spawn(line, [], { ...options, shell: true, windowsHide: true }) as RelayChild;
  }
  return spawn(command, args, { ...options, windowsHide: true }) as RelayChild;
}
