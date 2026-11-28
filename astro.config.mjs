import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import { d1, kvCache } from "@emdash-cms/cloudflare";
import auditLogPlugin from "@emdash-cms/plugin-audit-log";
import { embedsPlugin } from "@emdash-cms/plugin-embeds";
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import { fileURLToPath } from "node:url";

import {
	buildOutDir,
	isTestAuthBuild,
	testAuthDeployConfigGuard,
} from "./scripts/test-auth-build.mjs";
import { emdashAdminFont } from "./src/lib/emdash-admin-font.ts";
import {
	CLOUDFLARE_ACCESS_TEAM_DOMAIN,
	PUBLIC_SITE_URL,
} from "./src/lib/site-config.ts";

const legacyContentPluginEntrypoint = fileURLToPath(
	new URL("./src/plugins/legacy-content-blocks.ts", import.meta.url),
);
const cloudflareAccessAuthEntrypoint = fileURLToPath(
	new URL("./src/lib/cloudflare-access-auth.ts", import.meta.url),
);
const testAuthEntrypoint = fileURLToPath(
	new URL("./src/lib/test-auth.ts", import.meta.url),
);
const cloudflareCacheProviderEntrypoint = fileURLToPath(
	new URL("./src/lib/cloudflare-cache-provider.ts", import.meta.url),
);
const cloudflareAccessInviteRouteEntrypoint = fileURLToPath(
	new URL("./src/emdash-routes/cloudflare-access-invite.ts", import.meta.url),
);
const useTestAuth = isTestAuthBuild();
const allowTestAuth = process.env.EMDASH_ALLOW_TEST_AUTH === "1";
const emdashTypesCheckState = process.env.EMDASH_TYPES_CHECK_STATE;

if (useTestAuth && !allowTestAuth) {
	throw new Error(
		"EMDASH_TEST_AUTH requires EMDASH_ALLOW_TEST_AUTH=1 and must only be used by local e2e builds.",
	);
}

function localEmDashRoutes() {
	return {
		name: "engaged-philosophy-local-emdash-routes",
		hooks: {
			"astro:config:setup": ({ injectRoute }) => {
				injectRoute({
					pattern: "/_emdash/api/auth/invite",
					entrypoint: cloudflareAccessInviteRouteEntrypoint,
				});
			},
		},
	};
}

export const emdashPlugins = [
	auditLogPlugin,
	embedsPlugin({ types: ["youtube", "vimeo"] }),
	{
		id: "legacy-image-blocks",
		version: "0.1.0",
		entrypoint: legacyContentPluginEntrypoint,
	},
];

export default defineConfig({
	site: PUBLIC_SITE_URL,
	output: "server",
	// Test-auth builds go to dist-e2e/ so they never replace the deployable build.
	outDir: buildOutDir(),
	adapter: cloudflare({
		...(emdashTypesCheckState
			? { persistState: { path: emdashTypesCheckState } }
			: {}),
	}),
	// Self-hosted so builds do not fetch the admin font from Google Fonts.
	fonts: [emdashAdminFont],
	cache: {
		provider: {
			name: "cloudflare",
			entrypoint: cloudflareCacheProviderEntrypoint,
		},
	},
	vite: {
		define: {
			// EmDash's preview URL resolver does not supply dates for date tokens.
			"import.meta.env.EMDASH_PREVIEW_PATH_PATTERN":
				JSON.stringify("/{collection}/{id}"),
		},
		css: {
			preprocessorOptions: {
				scss: {
					silenceDeprecations: [
						"import",
						"global-builtin",
						"color-functions",
						"if-function",
					],
				},
			},
		},
		build: {
			chunkSizeWarningLimit: 4096,
		},
	},
	integrations: [
		react(),
		localEmDashRoutes(),
		emdash({
			admin: { locales: ["en"] },
			siteUrl: PUBLIC_SITE_URL,
			// The admin font comes from `fonts` above instead.
			fonts: false,
			database: d1({ binding: "DB", session: "disabled" }),
			objectCache: kvCache({
				binding: "SESSION",
				keyPrefix: "ep:object-cache",
				defaultTtl: 86_400,
			}),
			storage: {
				entrypoint: fileURLToPath(
					new URL("./src/lib/media-storage.ts", import.meta.url),
				),
				config: { binding: "MEDIA" },
			},
			auth: useTestAuth
				? {
						type: "test",
						entrypoint: testAuthEntrypoint,
						config: {
							autoProvision: useTestAuth,
							defaultRole: 50,
						},
					}
				: {
						type: "cloudflare-access",
						entrypoint: cloudflareAccessAuthEntrypoint,
						config: {
							teamDomain: CLOUDFLARE_ACCESS_TEAM_DOMAIN,
							audienceEnvVar: "CF_ACCESS_AUDIENCE",
							autoProvision: false,
						},
					},
			plugins: emdashPlugins,
		}),
		// Restores the deploy redirect at build:done, or on exit if the build ends
		// early.
		...(useTestAuth ? [testAuthDeployConfigGuard()] : []),
	],
	devToolbar: { enabled: false },
});
