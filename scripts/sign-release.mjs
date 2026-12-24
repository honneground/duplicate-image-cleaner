import { execFileSync } from "node:child_process";
import path from "node:path";

const PUBKEY = "IVDhBEN4L5sSEjyhpHjdDuhIs0OyDuSPzmhCLnuOb6Y=";
const script = path.resolve(process.cwd(), "core", "scripts", "sign-release.mjs");
execFileSync(process.execPath, [script, "--pubkey", PUBKEY, ...process.argv.slice(2)], {
  stdio: "inherit",
});
