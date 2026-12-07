import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { describe, expect, test } from "vitest";

import {
	ADMIN_FONT_SUBSETS,
	emdashAdminFont,
} from "../../src/lib/emdash-admin-font.ts";

const require = createRequire(import.meta.url);
const read = (path: string) =>
	readFileSync(new URL(path, import.meta.url), "utf8");

const config = read("../../astro.config.mjs");
// The build runs the compiled integration; the admin route ships as source.
const emdashIntegration = read(
	"../../node_modules/emdash/dist/astro/index.mjs",
);
const emdashAdminRoute = read(
	"../../node_modules/emdash/src/astro/routes/admin.astro",
);

describe("EmDash admin font", () => {
	test("replaces EmDash's Google Fonts download with the local font", () => {
		expect(config).toMatch(/emdash\(\{\n(?:\t{3}.*\n)*?\t{3}fonts: false,\n/);
		expect(config).toMatch(/^\tfonts: \[emdashAdminFont\],$/m);
		expect(emdashAdminFont.provider.name).toBe("local");
	});

	test("matches EmDash's default family, variable, subsets and weights", () => {
		expect(emdashAdminRoute).toContain(
			`<Font cssVariable="${emdashAdminFont.cssVariable}" />`,
		);
		const block = emdashIntegration.match(
			/provider: notoSans\([\s\S]*?fallbacks: \[[^\]]*\]/,
		)?.[0];
		expect(block).toBeDefined();
		const field = (name: string) =>
			block?.match(
				new RegExp(`(?<![\\w$])${name}: (\\[[^\\]]*\\]|"[^"]*")`),
			)?.[1];
		const strings = (value = "") =>
			[...value.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
		const { variants } = emdashAdminFont.options;

		expect(strings(field("name"))).toEqual([emdashAdminFont.name]);
		expect(strings(field("cssVariable"))).toEqual([
			emdashAdminFont.cssVariable,
		]);
		expect(strings(field("fallbacks"))).toEqual(emdashAdminFont.fallbacks);
		expect(new Set(strings(field("subsets")))).toEqual(
			new Set(ADMIN_FONT_SUBSETS),
		);
		expect(new Set(strings(field("weights")))).toEqual(
			new Set(variants.map((variant) => variant.weight)),
		);
		expect(new Set(strings(field("styles")))).toEqual(
			new Set(variants.map((variant) => variant.style)),
		);
	});

	test("sizes the fallback from a copy of the upright Latin face", () => {
		// Astro measures the fallback from the first face. Measured from the
		// Cyrillic face, Arial got size-adjust 122.9% instead of 106.3%.
		const [first, ...rest] = emdashAdminFont.options.variants;
		expect(first.src[0]).toContain("-latin-wght-normal.");
		expect(first.style).toBe("normal");
		expect(rest.map((variant) => variant.src[0])).toEqual(
			["normal", "italic"].flatMap((style) =>
				ADMIN_FONT_SUBSETS.map(
					(subset) =>
						`@fontsource-variable/noto-sans/files/noto-sans-${subset}-wght-${style}.woff2`,
				),
			),
		);
	});

	test("covers each subset in normal and italic from installed files", () => {
		const { variants } = emdashAdminFont.options;
		expect(variants).toHaveLength(ADMIN_FONT_SUBSETS.length * 2 + 1);
		expect(variants.at(-1)?.src[0]).toContain("-latin-wght-italic.");
		for (const variant of variants) {
			for (const src of variant.src) {
				expect(existsSync(require.resolve(String(src)))).toBe(true);
			}
		}
	});
});
