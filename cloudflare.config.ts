import { bindings, defineConfig, triggers } from "cf/config";

import * as entrypoint from "./src/worker.ts" with { type: "cf-worker" };

export default defineConfig(({ isPreview }) => ({
	worker: {
		name: "engaged-philosophy",
		compatibilityDate: "2026-07-21",
		compatibilityFlags: ["nodejs_compat"],
		entrypoint,
		previewUrls: true,
		domains: ["engagedphilosophy.com", "www.engagedphilosophy.com"],
		triggers: [triggers.scheduled({ schedule: "*/5 * * * *" })],
		cache: { enabled: true, crossVersionCache: false },
		observability: {
			enabled: true,
			traces: { enabled: true, headSamplingRate: 0.05 },
			logs: { enabled: true, headSamplingRate: 1, invocationLogs: false },
		},
		env: isPreview
			? {
					SITE_PREVIEW: bindings.text("true"),
					SESSION: bindings.kv({ id: "493953d8fd1c4d85a1dac523013d6d4d" }),
					DB: bindings.d1({
						name: "engaged-philosophy-preview",
						id: "0d0c311a-1b53-47d0-a7f7-adcc04918479",
					}),
					MEDIA: bindings.r2({ name: "engaged-philosophy-preview-media" }),
				}
			: {
					SESSION: bindings.kv({ id: "933be9ebf8f14f78934b855dc054f7f8" }),
					DB: bindings.d1({
						name: "engaged-philosophy",
						id: "4fdc5af5-10a0-4aca-9e5f-54db71066fbd",
					}),
					MEDIA: bindings.r2({ name: "engaged-philosophy-media" }),
				},
	},
}));
