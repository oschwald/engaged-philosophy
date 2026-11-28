import unicodeRanges from "@fontsource-variable/noto-sans/unicode.json" with { type: "json" };
import type { AstroUserConfig } from "astro";
import { fontProviders } from "astro/config";

const provider = fontProviders.local();
type LocalFontFamily = NonNullable<
	AstroUserConfig<never, never, [typeof provider]>["fonts"]
>[0];

// The subsets EmDash requests from Google Fonts for its admin UI by default,
// in Google's @font-face order. Some ranges overlap, and browsers try the
// last-declared face first, so latin stays last as it does in Google's CSS.
export const ADMIN_FONT_SUBSETS = [
	"cyrillic-ext",
	"cyrillic",
	"devanagari",
	"greek-ext",
	"greek",
	"vietnamese",
	"latin-ext",
	"latin",
] as const;
const STYLES = ["normal", "italic"] as const;

function nonEmpty<T>(items: T[]): [T, ...T[]] {
	const [first, ...rest] = items;
	if (first === undefined) throw new Error("Expected at least one item");
	return [first, ...rest];
}

/**
 * Noto Sans for the EmDash admin UI, served from the
 * `@fontsource-variable/noto-sans` package instead of fetched from Google
 * Fonts during the build. Pass `fonts: false` to `emdash()` alongside this so
 * EmDash does not register its own Google-backed font on the same variable.
 * Unlike Google's, local faces carry no subset, so a subset-filtered preload of
 * this variable would match nothing. EmDash's admin route does not preload.
 */
export const emdashAdminFont = {
	provider,
	name: "Noto Sans",
	cssVariable: "--font-emdash",
	fallbacks: ["ui-sans-serif", "system-ui", "sans-serif"],
	options: {
		variants: nonEmpty(
			STYLES.flatMap((style) =>
				ADMIN_FONT_SUBSETS.map((subset) => ({
					src: nonEmpty([
						`@fontsource-variable/noto-sans/files/noto-sans-${subset}-wght-${style}.woff2`,
					]),
					weight: "100 900",
					style,
					unicodeRange: nonEmpty(unicodeRanges[subset].split(",")),
				})),
			),
		),
	},
} satisfies LocalFontFamily;
