import { execSync } from "node:child_process";

/** The integration and packaging tests use the built plugin, so it has to match the source. */
export default function buildPlugin() {
  try {
    execSync("pnpm run build", { stdio: "pipe" });
  } catch (err) {
    const { stdout, stderr } = err as { stdout: Buffer; stderr: Buffer };
    throw new Error(`Could not build the plugin:\n${stdout}\n${stderr}`);
  }
}
