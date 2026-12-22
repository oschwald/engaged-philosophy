import { test, expect } from "../../fixtures/worker";

const NOT_FOUND_CDN_CACHE_CONTROL =
	"public, max-age=60, stale-while-revalidate=0";

const MISSING_ROUTES = [
	{ kind: "page", path: "/e2e-missing-page/" },
	{ kind: "dated post", path: "/2099/12/31/e2e-missing-post/" },
	{ kind: "project", path: "/project/e2e-missing-project/" },
	{ kind: "category", path: "/category/e2e-missing-category/" },
	{ kind: "taxonomy", path: "/schools/e2e-missing-school/" },
	{
		kind: "category pagination",
		path: "/category/e2e-missing-category/page/2/",
	},
	{
		kind: "taxonomy pagination",
		path: "/schools/e2e-missing-school/page/2/",
	},
	{
		kind: "category pagination with a non-canonical page number",
		path: "/category/e2e-missing-category/page/1.0/",
	},
	{
		kind: "taxonomy pagination with a non-canonical page number",
		path: "/schools/e2e-missing-school/page/1.0/",
	},
	{ kind: "page alias", path: "/pages/e2e-missing-page/" },
	{ kind: "post alias", path: "/posts/e2e-missing-post/" },
	{ kind: "project alias", path: "/projects/e2e-missing-project/" },
] as const;

test.describe("public not-found responses", () => {
	for (const { kind, path } of MISSING_ROUTES) {
		test(`${kind} stays at the requested URL`, async ({ publicPage }) => {
			const response = await publicPage.goto(path, {
				waitUntil: "domcontentloaded",
			});

			expect(response?.status()).toBe(404);
			// EmDash caches content misses briefly, without stale-while-revalidate.
			expect(response?.headers()["cloudflare-cdn-cache-control"]).toBe(
				NOT_FOUND_CDN_CACHE_CONTROL,
			);
			expect(response?.headers().location).toBeUndefined();
			expect(new URL(publicPage.url()).pathname).toBe(path);
			await expect(
				publicPage.getByRole("heading", {
					name: "Page not found",
				}),
			).toBeVisible();
			await expect(
				publicPage.getByRole("searchbox", { name: "Search", exact: true }),
			).toBeVisible();
			await expect(
				publicPage.getByRole("heading", { name: "Recent Interviews" }),
			).toHaveCount(0);
		});
	}

	test("searches from the not-found page without a redirect", async ({
		publicPage,
	}) => {
		await publicPage.goto("/e2e-missing-page/");
		const search = publicPage.locator("#not-found-search");
		await search.fill("ethics");
		const [request] = await Promise.all([
			publicPage.waitForRequest((candidate) => candidate.isNavigationRequest()),
			search.press("Enter"),
		]);
		await publicPage.waitForLoadState();

		expect(new URL(request.url()).search).toBe("?s=ethics");
		expect(publicPage.url()).toBe(request.url());
	});

	test("rejects credential probes before rendering or querying EmDash", async ({
		publicPage,
	}) => {
		for (const path of [
			"/config%2etxt",
			"/env%2ejson%2ebak",
			"/vault/secrets",
			"/stripe-secret-key",
		]) {
			const response = await publicPage.request.get(path);
			expect(response.status()).toBe(404);
			expect(await response.text()).toBe("Not found.\n");
			expect(response.headers()["server-timing"]).toBeUndefined();
		}
	});

	test("rejects malformed search pagination without rendering the layout", async ({
		publicPage,
	}) => {
		const path = "/page/2/";
		const response = await publicPage.goto(path);

		expect(response?.status()).toBe(404);
		expect(response?.headers().location).toBeUndefined();
		expect(new URL(publicPage.url()).pathname).toBe(path);
		await expect(publicPage.getByText("Search page not found.")).toBeVisible();
		await expect(
			publicPage.getByRole("heading", {
				name: "Page not found",
			}),
		).toHaveCount(0);
	});

	test("EmDash logs the originally requested path", async ({
		authedRequest,
		publicPage,
	}) => {
		const path = "/e2e-original-404-log-path/";
		const response = await publicPage.goto(path);
		expect(response?.status()).toBe(404);

		await expect
			.poll(async () => {
				const logResponse = await authedRequest.get(
					`/_emdash/api/redirects/404s?search=${encodeURIComponent(path)}`,
				);
				expect(logResponse.ok()).toBe(true);
				const body = (await logResponse.json()) as {
					data?: { items?: Array<{ path?: string }> };
				};
				return body.data?.items?.map((entry) => entry.path) ?? [];
			})
			.toContain(path);

		const rewrittenPathResponse = await authedRequest.get(
			`/_emdash/api/redirects/404s?search=${encodeURIComponent("/404")}`,
		);
		expect(rewrittenPathResponse.ok()).toBe(true);
		const rewrittenPathBody = (await rewrittenPathResponse.json()) as {
			data?: { items?: Array<{ path?: string }> };
		};
		expect(
			rewrittenPathBody.data?.items?.map((entry) => entry.path) ?? [],
		).not.toContain("/404");
	});
});
