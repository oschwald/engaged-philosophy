import type { APIRequestContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";

import { expectExactHeading } from "./assertions";

export type CollectionSlug = "pages" | "posts" | "projects";

export interface ContentItem {
	id: string;
	type: string;
	slug: string | null;
	status: string;
	data: Record<string, unknown>;
	createdAt: string;
	publishedAt: string | null;
}

export interface MediaItem {
	id: string;
	filename: string;
	mimeType: string;
	storageKey?: string | null;
	url?: string;
}

export interface TaxonomyTerm {
	id: string;
	name: string;
	slug: string;
	label: string;
}

const SINGULAR_LABEL: Record<CollectionSlug, string> = {
	pages: "Page",
	posts: "Post",
	projects: "Project",
};

function slugify(value: string) {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
}

function trimSlashes(value: string) {
	return value.replace(/^\/+|\/+$/g, "");
}

function dateParts(value?: string | null) {
	if (!value) return null;
	const date = new Date(value);
	if (Number.isNaN(date.getTime())) return null;
	return [
		String(date.getUTCFullYear()).padStart(4, "0"),
		String(date.getUTCMonth() + 1).padStart(2, "0"),
		String(date.getUTCDate()).padStart(2, "0"),
	];
}

interface JsonResponseLike {
	status: () => number;
	text: () => Promise<string>;
}

async function expectJsonResponse(response: JsonResponseLike, label: string) {
	const text = await response.text();
	expect(
		response.status(),
		`Expected ${label} to return 2xx\n${text}`,
	).toBeGreaterThanOrEqual(200);
	expect(
		response.status(),
		`Expected ${label} to return 2xx\n${text}`,
	).toBeLessThan(300);
	return text ? JSON.parse(text) : null;
}

export function uniqueTitle(prefix: string, testId: string) {
	const suffix = slugify(testId).slice(-18) || Date.now().toString(36);
	return `${prefix} ${suffix}`;
}

export function portableTextParagraph(text: string) {
	return [
		{
			_type: "block",
			_key: "body",
			style: "normal",
			markDefs: [],
			children: [
				{
					_type: "span",
					_key: "body-span",
					text,
					marks: [],
				},
			],
		},
	];
}

export function publicPathForItem(
	collection: CollectionSlug,
	item: ContentItem,
) {
	const slug = item.slug ?? item.id;
	const storedPath =
		typeof item.data.path === "string" ? trimSlashes(item.data.path) : "";

	if (collection === "pages") {
		return `/${storedPath || slug}/`;
	}

	if (collection === "projects") {
		return `/project/${slug}/`;
	}

	const parts = dateParts(item.publishedAt);
	return parts ? `/${[...parts, slug].join("/")}/` : `/posts/${item.id}/`;
}

export function canonicalAliasForItem(
	collection: CollectionSlug,
	item: ContentItem,
) {
	const slug = item.slug ?? item.id;
	return `/${collection}/${slug}/`;
}

async function isFirstAdminLogin(page: Page) {
	return page.evaluate(async () => {
		const response = await fetch("/_emdash/api/auth/me");
		if (!response.ok) return false;
		const body = (await response.json()) as {
			data?: { isFirstLogin?: boolean };
		};
		return body.data?.isFirstLogin === true;
	});
}

/**
 * Dismisses EmDash's first-login Welcome dialog. Call it on an admin page
 * signed in as the test user, right after opening that page.
 */
export async function dismissWelcome(page: Page, timeoutMs = 15_000) {
	await page
		.locator("#emdash-boot-loader")
		.waitFor({ state: "hidden", timeout: timeoutMs });

	// The boot loader goes away before the admin shell has loaded the current
	// user, and the shell opens the Welcome dialog only after that. Ask the
	// server whether the dialog is due instead of checking the page once, so
	// a dialog that opens late is still dismissed.
	if (!(await isFirstAdminLogin(page))) return;

	const dialog = page.getByRole("dialog", { name: /Welcome to EmDash/ });
	await dialog.waitFor({ state: "visible", timeout: timeoutMs });

	const primary = dialog.getByRole("button", { name: "Get Started" });
	const close = dialog.getByRole("button", { name: "Close" });
	if ((await primary.count()) > 0) {
		await primary.click();
	} else {
		await close.click();
	}
	await dialog.waitFor({ state: "hidden", timeout: 5000 });
}

export async function createContentViaApi(
	request: APIRequestContext,
	collection: CollectionSlug,
	options: {
		title: string;
		content?: string;
		slug?: string;
		data?: Record<string, unknown>;
		publishedAt?: string;
		taxonomies?: Record<string, string[]>;
	},
) {
	const response = await request.post(`/_emdash/api/content/${collection}`, {
		data: {
			slug: options.slug,
			publishedAt: options.publishedAt,
			taxonomies: options.taxonomies,
			data: {
				title: options.title,
				content: portableTextParagraph(options.content ?? options.title),
				...(options.data ?? {}),
			},
		},
	});
	const body = await expectJsonResponse(response, `create ${collection}`);
	return body?.data?.item as ContentItem;
}

export async function uploadMediaViaApi(
	request: APIRequestContext,
	options: {
		filename: string;
		mimeType: string;
		buffer: Buffer;
		width?: number;
		height?: number;
	},
) {
	const response = await request.post("/_emdash/api/media", {
		multipart: {
			file: {
				name: options.filename,
				mimeType: options.mimeType,
				buffer: options.buffer,
			},
			...(options.width ? { width: String(options.width) } : {}),
			...(options.height ? { height: String(options.height) } : {}),
		},
	});
	const body = await expectJsonResponse(response, "upload media");
	return body?.data?.item as MediaItem;
}

export async function createTaxonomyTermViaApi(
	request: APIRequestContext,
	taxonomy: string,
	options: { slug: string; label: string },
): Promise<TaxonomyTerm> {
	const response = await request.post(
		`/_emdash/api/taxonomies/${taxonomy}/terms`,
		{ data: options },
	);
	const body = await expectJsonResponse(
		response,
		`create ${taxonomy} taxonomy term`,
	);
	return body?.data?.term as TaxonomyTerm;
}

export async function deleteTaxonomyTermViaApi(
	request: APIRequestContext,
	taxonomy: string,
	slug: string,
): Promise<void> {
	const response = await request.delete(
		`/_emdash/api/taxonomies/${taxonomy}/terms/${slug}`,
	);
	await expectJsonResponse(response, `delete ${taxonomy} taxonomy term`);
}

export async function publishContentViaApi(
	request: APIRequestContext,
	collection: CollectionSlug,
	id: string,
	options: { publishedAt?: string } = {},
) {
	const response = await request.post(
		`/_emdash/api/content/${collection}/${id}/publish`,
		{
			data: options.publishedAt ? { publishedAt: options.publishedAt } : {},
		},
	);
	const body = await expectJsonResponse(response, `publish ${collection}`);
	return body?.data?.item as ContentItem;
}

export async function getPreviewUrlViaApi(
	request: APIRequestContext,
	collection: CollectionSlug,
	id: string,
) {
	const response = await request.post(
		`/_emdash/api/content/${collection}/${id}/preview-url`,
	);
	const body = await expectJsonResponse(response, `preview ${collection}`);
	return body?.data as { url: string; expiresAt: number };
}

export async function updateContentViaApi(
	request: APIRequestContext,
	collection: CollectionSlug,
	id: string,
	options: {
		slug?: string | null;
		data?: Record<string, unknown>;
		publishedAt?: string | null;
	},
) {
	const response = await request.put(
		`/_emdash/api/content/${collection}/${id}`,
		{
			data: options,
		},
	);
	const body = await expectJsonResponse(response, `update ${collection}`);
	return body?.data?.item as ContentItem;
}

export async function deleteContentViaApi(
	request: APIRequestContext,
	collection: CollectionSlug,
	id: string,
) {
	const response = await request.delete(
		`/_emdash/api/content/${collection}/${id}`,
	);
	await expectJsonResponse(response, `delete ${collection}`);
}

export async function createAndPublishContentViaApi(
	request: APIRequestContext,
	collection: CollectionSlug,
	options: Parameters<typeof createContentViaApi>[2],
) {
	const created = await createContentViaApi(request, collection, options);
	const published = await publishContentViaApi(
		request,
		collection,
		created.id,
		{
			publishedAt: options.publishedAt,
		},
	);
	return {
		created,
		published,
		publicPath: publicPathForItem(collection, published),
	};
}

export async function createAndPublishContentViaAdmin(
	page: Page,
	collection: CollectionSlug,
	options: { title: string; content: string; slug?: string },
) {
	await page.goto(`/_emdash/admin/content/${collection}/new`, {
		waitUntil: "domcontentloaded",
	});
	await dismissWelcome(page, 5000);

	await expectExactHeading(page, `New ${SINGULAR_LABEL[collection]}`);
	await page.getByLabel("Title", { exact: true }).fill(options.title);
	if (options.slug) {
		await page.getByLabel("Slug", { exact: true }).fill(options.slug);
	}

	const contentEditorIndex = collection === "pages" ? 0 : 1;
	const contentEditor = page
		.locator('[contenteditable="true"]')
		.nth(contentEditorIndex);
	await expect(contentEditor).toBeVisible();
	await contentEditor.click();
	await page.keyboard.type(options.content);

	const saveResponsePromise = page.waitForResponse(
		(response) =>
			response.request().method() === "POST" &&
			response.url().includes(`/_emdash/api/content/${collection}`) &&
			!response.url().includes("/publish"),
	);
	await page.getByRole("button", { name: "Save draft", exact: true }).click();
	const createdBody = await expectJsonResponse(
		await saveResponsePromise,
		`save ${collection}`,
	);
	const created = createdBody?.data?.item as ContentItem;

	await expect(page).toHaveURL(
		new RegExp(`/_emdash/admin/content/${collection}/${created.id}(?:\\?.*)?$`),
	);
	const publishResponsePromise = page.waitForResponse(
		(response) =>
			response.request().method() === "POST" &&
			response
				.url()
				.includes(`/_emdash/api/content/${collection}/${created.id}/publish`),
	);
	await page
		.getByRole("button", {
			name: "Publish now",
			exact: true,
		})
		.first()
		.click();
	await page
		.getByRole("dialog", { name: "Publish now?", exact: true })
		.getByRole("button", { name: "Publish now", exact: true })
		.click();
	const publishedBody = await expectJsonResponse(
		await publishResponsePromise,
		`publish ${collection}`,
	);
	const published = publishedBody?.data?.item as ContentItem;

	expect(published.status).toBe("published");
	expect(published.publishedAt).not.toBeNull();
	await expect(page.getByText("Content is now live")).toBeVisible();
	await expect(page.getByText("Published").first()).toBeVisible();

	return {
		created,
		published,
		publicPath: publicPathForItem(collection, published),
	};
}

export async function expectPublicContent(
	page: Page,
	pathName: string,
	title: string,
	bodyText: string,
) {
	const response = await page.goto(pathName, { waitUntil: "domcontentloaded" });
	expect(response, `Expected ${pathName} to return a response`).not.toBeNull();
	expect(
		response?.status(),
		`Expected ${pathName} to load`,
	).toBeGreaterThanOrEqual(200);
	expect(response?.status(), `Expected ${pathName} to load`).toBeLessThan(300);
	await expectExactHeading(page, title, { level: 1 });
	await expect(page.getByText(bodyText)).toBeVisible();
	await expect(page.getByText("Authentication required")).toHaveCount(0);
}
