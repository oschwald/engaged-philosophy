import {
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { constants } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Test-auth builds trust this header as an admin login. A deployable bundle must
// never contain it. Keep in sync with src/lib/test-auth.ts.
export const TEST_AUTH_HEADER = "X-EmDash-Test-Auth";
export const TEST_AUTH_ENV_VARS = [
	"EMDASH_TEST_AUTH",
	"EMDASH_ALLOW_TEST_AUTH",
];
export const BUILD_OUT_DIR = "dist";
// Test-auth builds go to their own directory, away from the deployable output.
export const TEST_AUTH_OUT_DIR = "dist-e2e";

/** @param {NodeJS.ProcessEnv} [env] */
export function isTestAuthBuild(env = process.env) {
	return env.EMDASH_TEST_AUTH === "1";
}

/** @param {NodeJS.ProcessEnv} [env] */
export function buildOutDir(env = process.env) {
	return isTestAuthBuild(env) ? TEST_AUTH_OUT_DIR : BUILD_OUT_DIR;
}

/**
 * Names of test-auth variables present with any value. A deployable build and
 * its checks must have none.
 * @param {NodeJS.ProcessEnv} [env]
 */
export function presentTestAuthEnvVars(env = process.env) {
	return TEST_AUTH_ENV_VARS.filter((name) => env[name] !== undefined);
}

/** @param {NodeJS.ProcessEnv} [env] */
export function assertNoTestAuthEnv(env = process.env) {
	const names = presentTestAuthEnvVars(env);
	if (names.length) {
		throw new Error(
			`Unset ${names.join(", ")} to build, check or deploy a deployable Worker.`,
		);
	}
}

/**
 * The Build Output that `cf deploy --prebuilt` publishes from `root`.
 * @param {string} root
 */
export function buildOutputDir(root) {
	return path.join(root, ".cloudflare", "output");
}

/** @param {string} root */
export function workerOutputDir(root) {
	return path.join(buildOutputDir(root), "v1", "workers", "default");
}

const CLEANUP_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * Astro integration for test-auth builds. The Cloudflare Vite plugin always
 * writes to .cloudflare/output, where `cf deploy --prebuilt` would publish it.
 * Move a finished test-auth build to dist-e2e/, and delete one that fails or
 * gets SIGINT, SIGTERM or SIGHUP. SIGKILL can still leave one behind. The
 * bundle check in `pnpm run deploy` catches that.
 * @returns {import("astro").AstroIntegration}
 */
export function testAuthOutputGuard() {
	let root = "";
	const removeOutput = () => {
		rmSync(buildOutputDir(root), { recursive: true, force: true });
	};
	/** @param {NodeJS.Signals} signal */
	const onSignal = (signal) => {
		// Exiting runs removeOutput.
		process.exit(128 + constants.signals[signal]);
	};

	return {
		name: "engaged-philosophy-test-auth-output-guard",
		hooks: {
			"astro:config:done": ({ config }) => {
				root = fileURLToPath(config.root);
			},
			"astro:build:start": () => {
				if (!root) throw new Error("Astro root is not resolved.");
				process.on("exit", removeOutput);
				for (const signal of CLEANUP_SIGNALS) process.on(signal, onSignal);
			},
			"astro:build:done": () => {
				const target = buildOutputDir(path.join(root, TEST_AUTH_OUT_DIR));
				rmSync(target, { recursive: true, force: true });
				mkdirSync(path.dirname(target), { recursive: true });
				renameSync(buildOutputDir(root), target);
				process.off("exit", removeOutput);
				for (const signal of CLEANUP_SIGNALS) process.off(signal, onSignal);
			},
		},
	};
}

/**
 * Files under `dir` that contain the test-auth header.
 * @param {string} dir
 * @returns {string[]}
 */
export function findTestAuthMarkers(dir) {
	/** @type {string[]} */
	const matches = [];
	const entries = readdirSync(dir, { recursive: true, withFileTypes: true });
	for (const entry of entries) {
		const file = path.join(entry.parentPath, entry.name);
		if (entry.isSymbolicLink() && !isLinkedFile(file)) continue;
		if (!entry.isFile() && !entry.isSymbolicLink()) continue;
		// Header names are case-insensitive, so match the name in any case.
		const text = readFileSync(file, "latin1").toLowerCase();
		if (text.includes(TEST_AUTH_HEADER.toLowerCase())) {
			matches.push(file);
		}
	}

	return matches.sort();
}

/**
 * Whether a symlink points at a file to scan. A dangling link has nothing to
 * read. A linked directory is not followed, so refuse it rather than pass it.
 * @param {string} link
 */
function isLinkedFile(link) {
	let stats;
	try {
		stats = statSync(link);
	} catch {
		return false;
	}
	if (stats.isDirectory()) {
		throw new Error(`${link} links to a directory the test-auth scan skips.`);
	}
	return stats.isFile();
}
