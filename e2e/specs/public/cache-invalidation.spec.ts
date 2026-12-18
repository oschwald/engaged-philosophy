import { readFile } from "node:fs/promises";
import { test, expect } from "../../fixtures/worker";
import {
	createAndPublishContentViaApi,
	createContentViaApi,
	createTaxonomyTermViaApi,
	deleteContentViaApi,
	deleteTaxonomyTermViaApi,
	expectPublicContent,
	portableTextParagraph,
	publicPathForItem,
	publishContentViaApi,
	updateContentViaApi,
	uploadMediaViaApi,
	uniqueTitle,
} from "../../support/content";
import { PUBLIC_MEDIA_URL } from "../../../src/lib/site-config";

const UPLOAD_FIXTURE = new URL("../../../public/img/logo.png", import.meta.url);

test.describe("public page cache", () => {
	test("updates public taxonomy assignments without publishing pending edits", async ({
		authedRequest,
		publicPage,
	}, testInfo) => {
		const title = uniqueTitle("E2E Immediate Terms", testInfo.testId);
		const body = `${title} published body.`;
		const draftBody = `${title} pending body.`;
		const term = await createTaxonomyTermViaApi(authedRequest, "topic", {
			slug: "e2e-immediate-topic",
			label: "E2E Immediate Topic",
		});
		let contentId: string | undefined;
		try {
			const created = await createContentViaApi(authedRequest, "projects", {
				title,
				content: body,
			});
			contentId = created.id;
			const published = await publishContentViaApi(
				authedRequest,
				"projects",
				contentId,
			);
			const publicPath = publicPathForItem("projects", published);
			await expectPublicContent(publicPage, publicPath, title, body);
			await updateContentViaApi(authedRequest, "projects", published.id, {
				data: { content: portableTextParagraph(draftBody) },
			});
			for (const assigned of [true, false]) {
				const response = await authedRequest.post(
					`/_emdash/api/content/projects/${published.id}/terms/topic`,
					{ data: { termIds: assigned ? [term.id] : [] } },
				);
				expect(response.ok(), await response.text()).toBe(true);
				await expectPublicContent(publicPage, publicPath, title, body);
				await expect(publicPage.getByText(draftBody)).toHaveCount(0);
				await expect(
					publicPage.locator(
						'.entry-content a[href="/topic/e2e-immediate-topic/"]',
					),
				).toHaveCount(assigned ? 1 : 0);
				await publicPage.goto("/topic/e2e-immediate-topic/", {
					waitUntil: "domcontentloaded",
				});
				await expect(
					publicPage.getByRole("heading", { name: title, exact: true }),
				).toHaveCount(assigned ? 1 : 0);
			}
		} finally {
			try {
				if (contentId) {
					await deleteContentViaApi(authedRequest, "projects", contentId);
				}
			} finally {
				await deleteTaxonomyTermViaApi(authedRequest, "topic", term.slug);
			}
		}
	});

	test("caches generated metadata with its data dependencies", async ({
		publicPage,
	}) => {
		const manifestResponse = await publicPage.request.get("/site.webmanifest");
		expect(manifestResponse.headers()["cache-tag"]).toContain(
			"emdash:settings",
		);
		expect(
			manifestResponse.headers()["cloudflare-cdn-cache-control"],
		).toContain("max-age=86400");

		const faviconResponse = await publicPage.request.get("/favicon.ico", {
			maxRedirects: 0,
		});
		expect(faviconResponse.headers()["cache-tag"]).toContain("emdash:settings");
	});

	test("uses public media URLs for site identity and the manifest", async ({
		authedRequest,
		publicPage,
	}, testInfo) => {
		const filename = `e2e-favicon-${testInfo.workerIndex}-${Date.now()}.png`;
		const media = await uploadMediaViaApi(authedRequest, {
			filename,
			mimeType: "image/png",
			buffer: await readFile(UPLOAD_FIXTURE),
			width: 481,
			height: 102,
		});
		expect(media.storageKey).toBeTruthy();

		try {
			const settingsResponse = await authedRequest.post(
				"/_emdash/api/settings",
				{
					data: {
						favicon: { mediaId: media.id },
						logo: { mediaId: media.id },
					},
				},
			);
			expect(settingsResponse.ok()).toBe(true);

			const pageResponse = await publicPage.request.get("/");
			const html = await pageResponse.text();
			const publicHref = `${PUBLIC_MEDIA_URL}/${media.storageKey}`;
			const internalHref = `/_emdash/api/media/file/${media.storageKey}`;

			expect(html).not.toContain(internalHref);
			expect(html.match(/rel="icon"/g)).toHaveLength(1);
			expect(html).toContain(`href="${publicHref}" type="image/png"`);
			expect(html).toContain(`src="${publicHref}"`);
			const manifest = await publicPage.request.get("/site.webmanifest");
			expect(manifest.ok()).toBe(true);
			expect((await manifest.json()).icons).toEqual([
				{ src: publicHref, sizes: "481x102", type: "image/png" },
			]);
			const favicon = await publicPage.request.get("/favicon.ico", {
				maxRedirects: 0,
			});
			expect(favicon.status()).toBe(302);
			expect(favicon.headers().location).toBe(publicHref);
		} finally {
			const deleteResponse = await authedRequest.delete(
				`/_emdash/api/media/${media.id}`,
			);
			expect(deleteResponse.ok()).toBe(true);
		}
	});

	test("keeps stateful HTML private and normalizes irrelevant variants", async ({
		publicPage,
	}) => {
		const anonymousResponse = await publicPage.request.get("/");
		expect(anonymousResponse.headers()["vary"]).toContain("Cookie");
		expect(anonymousResponse.headers()["cache-control"]).toBe(
			"public, max-age=0, must-revalidate",
		);
		expect(anonymousResponse.headers()["cache-tag"]).toContain(
			"emdash:settings",
		);
		expect(anonymousResponse.headers()["cache-tag"]).toContain(
			"emdash:menu:primary",
		);

		await publicPage.context().addCookies([
			{
				name: "analytics",
				value: "enabled",
				url: new URL(anonymousResponse.url()).origin,
			},
		]);
		const cookieResponse = await publicPage.request.get("/");
		expect(cookieResponse.headers()["cloudflare-cdn-cache-control"]).not.toBe(
			"no-store",
		);
		await publicPage.context().clearCookies();

		const statefulResponse = await publicPage.request.get("/", {
			headers: { Cookie: "emdash-edit-mode=true" },
		});
		expect(statefulResponse.headers()["cloudflare-cdn-cache-control"]).toBe(
			"no-store",
		);

		for (const cookie of [
			"__Host-astro-session=e2e-session-probe",
			"__Host-emdash_preview=e2e-preview-probe",
			"__Host-emdash_preview_params=e2e-preview-probe",
		]) {
			const prefixedResponse = await publicPage.request.get("/", {
				headers: { Cookie: cookie },
			});
			expect(
				prefixedResponse.headers()["cloudflare-cdn-cache-control"],
				cookie,
			).toBe("no-store");
			expect(
				prefixedResponse.headers()["content-security-policy"],
				cookie,
			).toContain("'unsafe-inline'");
		}

		const ignoredQueryResponse = await publicPage.request.get("/?unused=1");
		expect(
			ignoredQueryResponse.headers()["cloudflare-cdn-cache-control"],
		).not.toBe("no-store");

		const searchResponse = await publicPage.request.get("/?s=community");
		expect(searchResponse.headers()["cloudflare-cdn-cache-control"]).toBe(
			"no-store",
		);
	});

	test("caches published post pages at the edge", async ({
		authedRequest,
		publicPage,
	}, testInfo) => {
		const title = uniqueTitle("E2E Cached Post", testInfo.testId);
		const { published, publicPath } = await createAndPublishContentViaApi(
			authedRequest,
			"posts",
			{ title, content: `${title} body.` },
		);
		try {
			const response = await publicPage.request.get(publicPath);
			expect(response.status()).toBe(200);
			expect(response.headers()["cloudflare-cdn-cache-control"]).toContain(
				"max-age=86400",
			);
			expect(response.headers()["cache-tag"]).toContain("posts");
		} finally {
			await deleteContentViaApi(authedRequest, "posts", published.id);
		}
	});

	test("refreshes anonymous cached HTML after publishing an edit", async ({
		authedRequest,
		publicPage,
	}, testInfo) => {
		const title = uniqueTitle("E2E Cache Invalidation", testInfo.testId);
		const initialText = `${title} initial public body.`;
		const updatedText = `${title} updated public body.`;

		const { published, publicPath } = await createAndPublishContentViaApi(
			authedRequest,
			"pages",
			{
				title,
				content: initialText,
			},
		);

		await expectPublicContent(publicPage, publicPath, title, initialText);
		const cachedResponse = await publicPage.goto(publicPath, {
			waitUntil: "domcontentloaded",
		});
		const primedCacheStatus = cachedResponse?.headers()["cf-cache-status"];
		if (primedCacheStatus) {
			expect(primedCacheStatus).toMatch(/^(HIT|MISS|STALE|UPDATING)$/);
		} else {
			expect(
				cachedResponse?.headers()["cloudflare-cdn-cache-control"],
			).toContain("max-age=86400");
		}

		await updateContentViaApi(authedRequest, "pages", published.id, {
			data: {
				content: portableTextParagraph(updatedText),
			},
		});
		await publishContentViaApi(authedRequest, "pages", published.id);

		const refreshedResponse = await publicPage.goto(publicPath, {
			waitUntil: "domcontentloaded",
		});
		if (primedCacheStatus === "HIT") {
			expect(refreshedResponse?.headers()["cf-cache-status"]).not.toBe("HIT");
		}
		await expect(publicPage.getByText(updatedText)).toBeVisible();
		await expect(publicPage.getByText(initialText)).toHaveCount(0);
	});
});

test("tags taxonomy sidebars and project page lists with their collection dependencies", async ({
	authedRequest,
	publicPage,
}, testInfo) => {
	const term = await createTaxonomyTermViaApi(authedRequest, "schools", {
		slug: `sidebar-${Date.now()}`,
		label: "Sidebar cache dependencies",
	});
	let contentId: string | undefined;
	try {
		const archive = await publicPage.request.get(`/schools/${term.slug}/`);
		expect(archive.status()).toBe(200);
		expect(archive.headers()["cache-tag"]).toContain("posts");
		const { published, publicPath } = await createAndPublishContentViaApi(
			authedRequest,
			"projects",
			{
				title: uniqueTitle("E2E Page List Cache", testInfo.testId),
				data: { content: [{ _type: "legacyPageList", _key: "page-list" }] },
			},
		);
		contentId = published.id;
		const response = await publicPage.request.get(publicPath);
		expect(response.status()).toBe(200);
		expect(await response.text()).toContain('class="legacy-page-list"');
		expect(response.headers()["cache-tag"]).toContain("pages");
	} finally {
		if (contentId)
			await deleteContentViaApi(authedRequest, "projects", contentId);
		await deleteTaxonomyTermViaApi(authedRequest, "schools", term.slug);
	}
});
