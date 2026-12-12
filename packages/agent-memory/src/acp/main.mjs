import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { main } from "./relay.mjs";

let direct = false;
try {
  direct =
    process.argv[1] &&
    realpathSync(process.argv[1]) ===
      realpathSync(fileURLToPath(import.meta.url));
} catch {
  /* Imported entry. */
}
if (direct)
  main()
    .then((relay) =>
      process.stdin.once("end", async () => {
        await relay.stop();
        process.exit(0);
      }),
    )
    .catch((error) => {
      console.error(`acp-relay:${error.message}`);
      process.exitCode = 1;
    });
