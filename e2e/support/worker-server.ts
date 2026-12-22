import assert from "node:assert/strict";
import {
	execFile,
	spawn,
	spawnSync,
	type ChildProcess,
} from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { cp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
	buildOutputDir,
	TEST_AUTH_HEADER,
	TEST_AUTH_OUT_DIR,
	workerOutputDir,
} from "../../scripts/test-auth-build.mjs";
import { hasWorkerErrors } from "../../scripts/worker-errors.mjs";

export { TEST_AUTH_HEADER };

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const TEST_AUTH_ROOT = path.join(ROOT, TEST_AUTH_OUT_DIR);
const TEST_AUTH_OUTPUT = buildOutputDir(TEST_AUTH_ROOT);
const STARTUP_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 15_000;
const SETUP_RETRY_COUNT = 3;
const WORKER_RESTART_MID_REQUEST_PATTERN = /Your worker restarted mid-request/;

export interface WorkerServer {
	baseURL: string;
	listObjectCacheKeys: () => Promise<string[]>;
	clearObjectCacheKeys: () => Promise<void>;
	assertNoErrors: () => void;
	getOutput: () => string;
	stop: () => Promise<void>;
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function hasWorkerRestartMidRequestError(
	error: unknown,
	seen = new Set<unknown>(),
): boolean {
	if (typeof error === "string") {
		return WORKER_RESTART_MID_REQUEST_PATTERN.test(error);
	}

	if (!error || typeof error !== "object" || seen.has(error)) {
		return false;
	}

	seen.add(error);

	if (
		error instanceof Error &&
		WORKER_RESTART_MID_REQUEST_PATTERN.test(error.message)
	) {
		return true;
	}

	const cause = "cause" in error ? (error as { cause?: unknown }).cause : null;
	return hasWorkerRestartMidRequestError(cause, seen);
}

function childProcessEnv(extra: NodeJS.ProcessEnv = {}) {
	const env = {
		...process.env,
		...extra,
	};

	delete env.FORCE_COLOR;
	delete env.NO_COLOR;

	return env;
}

function getFreePort() {
	return new Promise<number>((resolve, reject) => {
		const server = net.createServer();
		server.unref();
		server.on("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			server.close(() => {
				if (!address || typeof address === "string") {
					reject(new Error("Could not allocate a local port"));
					return;
				}

				resolve(address.port);
			});
		});
	});
}

async function fetchWithTimeout(url: string, options: RequestInit = {}) {
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

	try {
		return await fetch(url, {
			redirect: "manual",
			...options,
			signal: controller.signal,
		});
	} finally {
		clearTimeout(timeout);
	}
}

async function waitForWorker(
	port: number,
	child: ChildProcess,
	getOutput: () => string,
) {
	const url = `http://127.0.0.1:${port}/_emdash/api/manifest`;
	const startedAt = Date.now();

	while (Date.now() - startedAt < STARTUP_TIMEOUT_MS) {
		if (child.exitCode !== null) {
			throw new Error(`the preview server exited early\n${getOutput()}`);
		}

		try {
			const response = await fetchWithTimeout(url, {
				headers: {
					[TEST_AUTH_HEADER]: "1",
					"X-EmDash-Request": "1",
				},
			});
			const text = await response.text();
			if (
				response.status >= 200 &&
				response.status < 500 &&
				text.trim().startsWith("{")
			) {
				return;
			}
		} catch {
			await sleep(250);
		}
	}

	throw new Error(`Timed out waiting for the preview server\n${getOutput()}`);
}

async function stopProcess(child: ChildProcess) {
	if (child.exitCode !== null) return;

	try {
		if (child.pid) process.kill(-child.pid, "SIGTERM");
	} catch {
		child.kill("SIGTERM");
	}

	await Promise.race([
		new Promise((resolve) => child.once("exit", resolve)),
		sleep(3000).then(() => {
			if (child.exitCode === null) {
				try {
					if (child.pid) process.kill(-child.pid, "SIGKILL");
				} catch {
					child.kill("SIGKILL");
				}
			}
		}),
	]);
}

export function buildWorkerForE2E() {
	const result = spawnSync("pnpm", ["run", "build"], {
		cwd: ROOT,
		encoding: "utf8",
		env: childProcessEnv({
			EMDASH_ALLOW_TEST_AUTH: "1",
			EMDASH_TEST_AUTH: "1",
		}),
		stdio: ["ignore", "pipe", "pipe"],
	});

	if (result.status !== 0) {
		const output = [result.stdout, result.stderr].filter(Boolean).join("\n");
		throw new Error(`Test-auth Worker build failed\n${output}`);
	}

	if (!existsSync(TEST_AUTH_OUTPUT)) {
		throw new Error(
			`Expected test-auth build to create ${path.relative(ROOT, TEST_AUTH_OUTPUT)}.`,
		);
	}

	if (existsSync(buildOutputDir(ROOT))) {
		// Remove it, so `cf deploy --prebuilt` cannot publish that build.
		rmSync(buildOutputDir(ROOT), { recursive: true, force: true });
		throw new Error(
			"The test-auth build left output in .cloudflare/output. It has been removed.",
		);
	}

	process.env.EMDASH_E2E_BUILD_READY = "1";
}

function ensureWorkerBuild() {
	if (process.env.EMDASH_E2E_BUILD_READY !== "1") {
		buildWorkerForE2E();
		return;
	}

	if (!existsSync(TEST_AUTH_OUTPUT)) {
		buildWorkerForE2E();
	}
}

export async function jsonRequest(
	baseURL: string,
	pathName: string,
	options: RequestInit = {},
) {
	let response: Response;
	try {
		response = await fetchWithTimeout(`${baseURL}${pathName}`, {
			...options,
			headers: {
				[TEST_AUTH_HEADER]: "1",
				"X-EmDash-Request": "1",
				...(options.headers ?? {}),
			},
		});
	} catch (error) {
		throw new Error(`Request to ${pathName} failed or timed out`, {
			cause: error,
		});
	}

	const text = await response.text();
	let body: unknown = null;
	try {
		body = text ? JSON.parse(text) : null;
	} catch (error) {
		throw new Error(
			`Expected ${pathName} to return JSON, got ${response.status}\n${text}`,
			{ cause: error },
		);
	}

	assert.ok(
		response.status >= 200 && response.status < 300,
		`Expected ${pathName} to return 2xx, got ${response.status}\n${text}`,
	);

	return body;
}

export async function completeSetup(baseURL: string) {
	let body: unknown;
	for (let attempt = 1; attempt <= SETUP_RETRY_COUNT; attempt += 1) {
		try {
			body = await jsonRequest(baseURL, "/_emdash/api/setup", {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
				},
				body: JSON.stringify({
					title: "Engaged Philosophy",
					tagline: "Civic Engagement in Philosophy Classes",
					includeContent: false,
				}),
			});
			break;
		} catch (error) {
			if (
				attempt === SETUP_RETRY_COUNT ||
				!hasWorkerRestartMidRequestError(error)
			) {
				throw error;
			}

			await sleep(250 * attempt);
		}
	}

	const data =
		body && typeof body === "object" && "data" in body ? body.data : undefined;
	const setupComplete =
		data && typeof data === "object" && "setupComplete" in data
			? data.setupComplete
			: undefined;
	assert.equal(setupComplete, true);
}

export async function startWorkerServer(
	workerIndex: number,
	options: { preview?: boolean; queryLog?: boolean } = {},
): Promise<WorkerServer> {
	ensureWorkerBuild();

	// Each server gets its own copy of the build, for its own state and variables.
	const serverRoot = path.join(TEST_AUTH_ROOT, "servers", `${workerIndex}`);
	await rm(serverRoot, { recursive: true, force: true });
	await cp(TEST_AUTH_OUTPUT, buildOutputDir(serverRoot), { recursive: true });
	const configFile = path.join(
		workerOutputDir(serverRoot),
		"worker.config.json",
	);
	const config = JSON.parse(await readFile(configFile, "utf8"));
	if (options.preview) {
		config.env.SITE_PREVIEW = { type: "text", value: "true" };
	}
	if (options.queryLog) {
		config.env.EMDASH_QUERY_LOG = { type: "text", value: "1" };
	}
	await writeFile(configFile, JSON.stringify(config));

	const port = await getFreePort();
	let output = "";

	const child = spawn(
		process.execPath,
		[
			"scripts/preview-worker.mjs",
			serverRoot,
			String(port),
			options.queryLog ? "info" : "error",
		],
		{
			cwd: ROOT,
			detached: true,
			env: childProcessEnv(),
			stdio: ["ignore", "pipe", "pipe"],
		},
	);

	child.stdout?.setEncoding("utf8");
	child.stderr?.setEncoding("utf8");
	child.stdout?.on("data", (chunk) => {
		output += chunk;
	});
	child.stderr?.on("data", (chunk) => {
		output += chunk;
	});

	await waitForWorker(port, child, () => output);

	const cfKv = async (command: string, ...args: string[]) => {
		const { stdout } = await promisify(execFile)(
			"pnpm",
			[
				"exec",
				"cf",
				"kv",
				"keys",
				command,
				"--namespace-id",
				config.env.SESSION.id,
				"--local",
				"--persist-to",
				path.join(serverRoot, ".cloudflare", "state"),
				...args,
			],
			{ cwd: ROOT, env: childProcessEnv(), maxBuffer: 4 * 1024 * 1024 },
		);
		return stdout;
	};

	const listObjectCacheKeys = async () => {
		const stdout = await cfKv("list", "--prefix", "ep:object-cache:");
		const keys: Array<{ name: string }> = JSON.parse(stdout);
		return keys.map(({ name }) => name);
	};

	return {
		baseURL: `http://127.0.0.1:${port}`,
		listObjectCacheKeys,

		clearObjectCacheKeys: async () => {
			const keys = await listObjectCacheKeys();
			if (!keys.length) return;
			await cfKv("bulk-delete", "--force", "--body", JSON.stringify(keys));
			assert.deepEqual(await listObjectCacheKeys(), []);
		},
		getOutput: () => output,
		assertNoErrors: () => {
			assert.equal(
				hasWorkerErrors(output),
				false,
				`Worker e2e logged an error\n${output}`,
			);
		},
		stop: () => stopProcess(child),
	};
}
