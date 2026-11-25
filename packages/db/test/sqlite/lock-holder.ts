// A second process for the lockfile tests: takes the lock on argv[2], says so, then waits to be
// killed. Run with `node --import tsx`.
import { acquireLock } from "../../src/sqlite/lockfile.js";

acquireLock(process.argv[2]!);
process.stdout.write("locked\n");
setInterval(() => undefined, 60_000);
