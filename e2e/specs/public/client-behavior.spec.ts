import { test, expect } from "../../fixtures/worker";
import {
	createAndPublishContentViaApi,
	deleteContentViaApi,
	uniqueTitle,
} from "../../support/content";

test("links skip navigation only to targets present on every page", async ({
	publicPage,
}) => {
	await publicPage.goto("/");

	const skipLinks = publicPage.locator(".skip-link a");
	await expect(skipLinks).toHaveCount(1);
	await expect(skipLinks).toHaveAttribute("href", "#content");
	await expect(publicPage.locator("#content")).toHaveCount(1);
});

test("advertises the feed and shows the current year in the footer", async ({
	publicPage,
}) => {
	await publicPage.goto("/");

	await expect(
		publicPage.locator('link[rel="alternate"][type="application/rss+xml"]'),
	).toHaveAttribute("href", "/feed/");
	// Workers run in UTC.
	await expect(publicPage.locator("#page-footer")).toContainText(
		`\u00a9 ${new Date().getUTCFullYear()} Engaged Philosophy, all rights reserved.`,
	);
});

test("uses Bootstrap data APIs for public theme interactions", async ({
	authedRequest,
	publicPage,
}, testInfo) => {
	const firstTitle = uniqueTitle("E2E Carousel First", testInfo.testId);
	const secondTitle = uniqueTitle("E2E Carousel Second", testInfo.testId);
	const projectIds: string[] = [];

	try {
		for (const [title, menuOrder] of [
			[firstTitle, 1],
			[secondTitle, 2],
		] as const) {
			const { created } = await createAndPublishContentViaApi(
				authedRequest,
				"projects",
				{
					title,
					data: {
						highlight: true,
						menu_order: menuOrder,
					},
				},
			);
			projectIds.push(created.id);
		}

		await publicPage.goto("/");

		const carousel = publicPage.locator("#projects_carousel");
		await expect(carousel).toHaveAttribute("data-bs-interval", "30000");
		await expect(
			carousel
				.locator(".carousel-item.active")
				.getByRole("heading", { name: firstTitle, exact: true }),
		).toBeVisible();

		await carousel.getByRole("button", { name: "Next" }).click();
		await expect(
			carousel
				.locator(".carousel-item.active")
				.getByRole("heading", { name: secondTitle, exact: true }),
		).toBeVisible();

		const resources = publicPage.getByRole("link", { name: "Resources" });
		await resources.click();
		await expect(
			resources.locator("xpath=..").locator(".dropdown-menu"),
		).toHaveClass(/show/);
	} finally {
		const cleanupErrors: unknown[] = [];
		for (const id of projectIds) {
			try {
				await deleteContentViaApi(authedRequest, "projects", id);
			} catch (error) {
				cleanupErrors.push(error);
			}
		}
		if (cleanupErrors.length > 0) {
			throw new AggregateError(
				cleanupErrors,
				"Failed to clean up one or more test projects",
			);
		}
	}
});
