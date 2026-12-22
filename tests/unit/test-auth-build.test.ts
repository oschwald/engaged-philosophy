import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
	assertNoTestAuthEnv,
	buildOutDir,
	buildOutputDir,
	findTestAuthMarkers,
	presentTestAuthEnvVars,
	TEST_AUTH_HEADER,
} from "../../scripts/test-auth-build.mjs";

let root: string;

beforeEach(async () => {
	root = await mkdtemp(path.join(tmpdir(), "test-auth-build-"));
});

afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

describe("test-auth build output", () => {
	test("writes test-auth builds outside the deployable dist directory", () => {
		expect(buildOutDir({})).toBe("dist");
		expect(buildOutDir({ EMDASH_TEST_AUTH: "1" })).toBe("dist-e2e");
	});

	test("refuses to deploy with any test-auth variable set", () => {
		const disabled = { EMDASH_TEST_AUTH: "0", EMDASH_ALLOW_TEST_AUTH: "" };
		const allowed = { EMDASH_ALLOW_TEST_AUTH: "1" };

		expect(presentTestAuthEnvVars({})).toEqual([]);
		expect(() => assertNoTestAuthEnv({})).not.toThrow();
		expect(presentTestAuthEnvVars(disabled)).toEqual([
			"EMDASH_TEST_AUTH",
			"EMDASH_ALLOW_TEST_AUTH",
		]);
		expect(() => assertNoTestAuthEnv(allowed)).toThrow(
			/Unset EMDASH_ALLOW_TEST_AUTH/,
		);
	});

	test("checks the header that the test-auth provider trusts", () => {
		const provider = readFileSync(
			new URL("../../src/lib/test-auth.ts", import.meta.url),
			"utf8",
		);
		expect(provider).toContain(`"${TEST_AUTH_HEADER}"`);
	});

	test("guards deploys and test-auth builds in the build config", () => {
		const config = readFileSync(
			new URL("../../astro.config.mjs", import.meta.url),
			"utf8",
		);
		expect(config).toMatch(/outDir:\s*buildOutDir\(\)/);
		expect(config).toMatch(/useTestAuth \? \[testAuthOutputGuard\(\)\]/);

		const packageJson = readFileSync(
			new URL("../../package.json", import.meta.url),
			"utf8",
		);
		const deploy: string = JSON.parse(packageJson).scripts.deploy;
		expect(deploy.split(" && ")).toEqual([
			"node scripts/check-deploy-env.mjs",
			"pnpm run build",
			"pnpm run test:worker-bundle",
			"cf deploy --prebuilt",
		]);
	});
});

describe("test-auth build guard", () => {
	const output = () => path.join(buildOutputDir(root), "v1", "entry.mjs");

	// Run the guard in a child process, because it ends the process on a signal.
	function runBuild(end: string) {
		const guard = new URL("../../scripts/test-auth-build.mjs", import.meta.url)
			.href;
		return spawnSync(
			process.execPath,
			[
				"--input-type=module",
				"--eval",
				`
				import { mkdirSync, writeFileSync } from "node:fs";
				import { dirname } from "node:path";
				import { testAuthOutputGuard } from ${JSON.stringify(guard)};
				const { hooks } = testAuthOutputGuard();
				hooks["astro:config:done"]({ config: { root: new URL(${JSON.stringify(pathToFileURL(`${root}/`).href)}) } });
				hooks["astro:build:start"]();
				const output = ${JSON.stringify(output())};
				mkdirSync(dirname(output), { recursive: true });
				writeFileSync(output, "test-auth");
				${end}
				`,
			],
			{ encoding: "utf8", timeout: 10_000 },
		);
	}

	test("moves a finished build out of the deployable output", () => {
		const result = runBuild('hooks["astro:build:done"]();');

		expect(result.stderr).toBe("");
		expect(result.status).toBe(0);
		expect(existsSync(buildOutputDir(root))).toBe(false);
		expect(
			readFileSync(
				path.join(
					buildOutputDir(path.join(root, "dist-e2e")),
					"v1",
					"entry.mjs",
				),
				"utf8",
			),
		).toBe("test-auth");
	});

	test("deletes the output of a build that fails", () => {
		const result = runBuild('throw new Error("build failed");');

		expect(result.status).toBe(1);
		expect(existsSync(buildOutputDir(root))).toBe(false);
	});

	test.each([
		["SIGINT", 130],
		["SIGTERM", 143],
		["SIGHUP", 129],
	])("deletes the output on %s and ends the build", (signal, status) => {
		const result = runBuild(
			`process.kill(process.pid, "${signal}"); setTimeout(() => {}, 9000);`,
		);

		expect(result.status).toBe(status);
		expect(existsSync(buildOutputDir(root))).toBe(false);
	});
});

describe("test-auth bundle markers", () => {
	test("finds the test-auth header in nested bundle files", async () => {
		await mkdir(path.join(root, "chunks"), { recursive: true });
		await writeFile(path.join(root, "entry.mjs"), "export default {};");
		await writeFile(
			path.join(root, "chunks", "auth.mjs"),
			`const header = "${TEST_AUTH_HEADER}";`,
		);

		expect(findTestAuthMarkers(root)).toEqual([
			path.join(root, "chunks", "auth.mjs"),
		]);
	});

	test("finds the header name in any case", async () => {
		await writeFile(
			path.join(root, "entry.mjs"),
			`headers.get("${TEST_AUTH_HEADER.toLowerCase()}");`,
		);

		expect(findTestAuthMarkers(root)).toEqual([path.join(root, "entry.mjs")]);
	});

	test("follows a symlink to a bundle file", async () => {
		await mkdir(path.join(root, "linked"), { recursive: true });
		const target = path.join(root, "linked", "auth.mjs");
		await writeFile(target, `const header = "${TEST_AUTH_HEADER}";`);
		await mkdir(path.join(root, "bundle"), { recursive: true });
		await symlink(target, path.join(root, "bundle", "auth.mjs"));

		expect(findTestAuthMarkers(path.join(root, "bundle"))).toEqual([
			path.join(root, "bundle", "auth.mjs"),
		]);
	});

	test("refuses a symlinked directory it cannot scan", async () => {
		await mkdir(path.join(root, "shared"), { recursive: true });
		await mkdir(path.join(root, "bundle"), { recursive: true });
		const link = path.join(root, "bundle", "chunks");
		await symlink(path.join(root, "shared"), link);

		expect(() => findTestAuthMarkers(path.join(root, "bundle"))).toThrow(
			/links to a directory/,
		);
	});

	test("passes a bundle without the header", async () => {
		await writeFile(path.join(root, "entry.mjs"), "export default {};");

		expect(findTestAuthMarkers(root)).toEqual([]);
	});
});
