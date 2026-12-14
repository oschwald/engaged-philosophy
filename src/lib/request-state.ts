// EmDash adds the `__Host-` prefix to its session cookie in production builds
// and to its preview cookies on HTTPS, and it also accepts the unprefixed
// names, so both spellings are stateful. The zone Cache Rule must match every
// name here.
export const STATEFUL_COOKIE_NAMES = [
	"astro-session",
	"__Host-astro-session",
	"CF_Authorization",
	"CF_AppSession",
	"CF_Session",
	"emdash-edit-mode",
	"emdash_preview",
	"__Host-emdash_preview",
	"emdash_preview_params",
	"__Host-emdash_preview_params",
	"emdash_wp_auth",
	"__em_d1_bookmark",
];

export function getCookieNames(cookieHeader: string | null): string[] {
	if (!cookieHeader) return [];
	return cookieHeader
		.split(";")
		.map((cookie) => cookie.trim().split("=", 1)[0])
		.filter(Boolean);
}

export function hasStatefulCookie(cookieHeader: string | null): boolean {
	const names = getCookieNames(cookieHeader);
	return names.some((name) => STATEFUL_COOKIE_NAMES.includes(name));
}

export function isStatefulRequest(request: Request): boolean {
	return (
		hasStatefulCookie(request.headers.get("cookie")) ||
		request.headers.has("cf-access-jwt-assertion")
	);
}
