import { homedir } from "node:os";
import { join } from "node:path";
import { existsSync } from "node:fs";

// Do not split an existing task host from its pairing or message cursors.
// New installations use their own directory, without touching other apps.
export function taskHostDirectory(home = homedir()) {
  const support = join(home, "Library", "Application Support");
  const current = join(support, "Polaris-Tasks", "host");
  const previous = join(support, "TaroBird-Tasks", "host");
  const hasState = (directory) =>
    ["hub.sqlite", "task-channels.json"].some((name) => existsSync(join(directory, name)));
  return !hasState(current) && hasState(previous) ? previous : current;
}
