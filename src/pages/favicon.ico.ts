import type { APIRoute } from "astro";
import { getSiteSettings } from "emdash";

import { SITE_SETTINGS_CACHE_TAG } from "../lib/cache-tags";
import {
	PUBLIC_EDGE_CACHE_MAX_AGE_SECONDS,
	PUBLIC_EDGE_CACHE_SWR_SECONDS,
} from "../lib/site-config";

// Pages link the configured favicon directly. This route serves clients that
// request /favicon.ico without reading a page.
export const GET: APIRoute = async ({ cache }) => {
	cache.set({
		maxAge: PUBLIC_EDGE_CACHE_MAX_AGE_SECONDS,
		swr: PUBLIC_EDGE_CACHE_SWR_SECONDS,
		tags: [SITE_SETTINGS_CACHE_TAG],
	});
	const url = (await getSiteSettings())?.favicon?.url;
	if (!url) {
		return new Response(null, {
			status: 404,
			headers: { "Cache-Control": "public, max-age=0, s-maxage=60" },
		});
	}
	return new Response(null, {
		status: 302,
		headers: {
			"Cache-Control":
				"public, max-age=300, s-maxage=3600, stale-while-revalidate=86400",
			Location: url,
		},
	});
};
