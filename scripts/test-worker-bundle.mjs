import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

import {
	assertNoTestAuthEnv,
	buildOutputDir,
	findTestAuthMarkers,
	TEST_AUTH_HEADER,
	workerOutputDir,
} from "./test-auth-build.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const CONFIG_FILE = path.join(workerOutputDir(ROOT), "worker.config.json");
const BUNDLE_DIR = path.join(workerOutputDir(ROOT), "bundle");
const cloudflareWorkersModule = `
export const env = {};
export const exports = {};
export function waitUntil(promise) {
	Promise.resolve(promise).catch(() => {});
}
export class DurableObject {}
export class WorkerEntrypoint {
	constructor(ctx = {}, env = {}) {
		this.ctx = ctx;
		this.env = env;
	}
}
`;
const cloudflareWorkersUrl = `data:text/javascript,${encodeURIComponent(
	cloudflareWorkersModule,
)}`;

async function findChunk(prefix) {
	const chunksDir = path.join(BUNDLE_DIR, "chunks");
	const entries = await readdir(chunksDir);
	const chunk = entries.find(
		(entry) => entry.startsWith(prefix) && entry.endsWith(".mjs"),
	);
	assert.ok(chunk, `Expected a ${prefix}*.mjs chunk in ${chunksDir}`);
	return path.join(chunksDir, chunk);
}

assertNoTestAuthEnv();

if (!existsSync(CONFIG_FILE)) {
	throw new Error("Run pnpm run build before pnpm run test:worker-bundle.");
}

// `cf deploy --prebuilt` publishes this directory.
const testAuthFiles = findTestAuthMarkers(buildOutputDir(ROOT));
assert.ok(
	testAuthFiles.length === 0,
	[
		`The Worker bundle contains the ${TEST_AUTH_HEADER} test-auth bypass. Rebuild with test-auth variables unset before deploying.`,
		...testAuthFiles.map((file) => `  ${path.relative(ROOT, file)}`),
	].join("\n"),
);

const config = JSON.parse(await readFile(CONFIG_FILE, "utf8"));
assert.deepEqual(config.triggers, [
	{ type: "scheduled", schedule: "*/5 * * * *" },
]);
// A preview build must not reach production, or production a preview.
assert.equal(config.env.SITE_PREVIEW, undefined);

execFileSync("pnpm", ["exec", "cf", "deploy", "--prebuilt", "--dry-run"], {
	cwd: ROOT,
	stdio: ["ignore", "ignore", "inherit"],
});

registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "cloudflare:workers") {
			return { url: cloudflareWorkersUrl, shortCircuit: true };
		}

		return nextResolve(specifier, context);
	},
});

const entryModule = await import(
	pathToFileURL(path.join(BUNDLE_DIR, "entry.mjs")).href
);
// EmDash's cron purges call emdashInvalidateCache() on the default entrypoint
// over the loopback, so the default export must be the EmDashWorker class.
assert.equal(typeof entryModule.default, "function");
// The site's own fetch() carries its request safeguards and logging; without
// it the class would fall back to EmDashWorker's stock fetch().
assert.ok(Object.hasOwn(entryModule.default.prototype, "fetch"));
assert.equal(typeof entryModule.default.prototype.scheduled, "function");
assert.equal(
	typeof entryModule.default.prototype.emdashInvalidateCache,
	"function",
);
assert.equal(typeof entryModule.PluginBridge, "function");

await import(pathToFileURL(await findChunk("wait-until_")).href);
await import(
	pathToFileURL(path.join(BUNDLE_DIR, "virtual_astro_middleware.mjs")).href
);

console.log("Worker bundle smoke test passed.");
