import {
	createAndPublishContentViaApi,
	deleteContentViaApi,
	uniqueTitle,
} from "../../support/content";
import { expect, test } from "../../fixtures/worker";

test.describe("public search", () => {
	test("finds published content through the EmDash index", async ({
		authedRequest,
		publicPage,
	}, testInfo) => {
		const searchTerm = `searchable-${testInfo.workerIndex}-${Date.now()}`;
		const title = uniqueTitle("E2E Search", testInfo.testId);

		const { publicPath } = await createAndPublishContentViaApi(
			authedRequest,
			"pages",
			{
				title,
				content: `${title} content containing ${searchTerm}.`,
				data: {
					content: [
						{
							_type: "block",
							_key: "content",
							style: "normal",
							markDefs: [],
							children: [
								{
									_type: "span",
									_key: "content-text",
									text: `${title} content containing ${searchTerm}.`,
									marks: [],
								},
							],
						},
					],
				},
			},
		);

		const searchResponse = await authedRequest.get(
			`/_emdash/api/search?q=${encodeURIComponent(searchTerm)}&collections=pages`,
		);
		expect(searchResponse.ok()).toBe(true);
		await expect(searchResponse.json()).resolves.toMatchObject({
			data: {
				items: [{ collection: "pages" }],
			},
		});

		await publicPage.goto(`/?s=${encodeURIComponent(searchTerm)}`);

		await expect(
			publicPage.getByRole("heading", {
				name: `Search Results for: ${searchTerm}`,
			}),
		).toBeVisible();
		await expect(
			publicPage.getByRole("heading", { name: title }),
		).toBeVisible();
		await expect(
			publicPage.getByRole("link", { name: "Continue reading →" }),
		).toHaveAttribute("href", publicPath);
		// Search results render on "/" but must not mark Home as current.
		await expect(publicPage.locator("#access [aria-current]")).toHaveCount(0);
	});

	test("shows the current page while moving between result pages", async ({
		authedRequest,
		publicPage,
	}, testInfo) => {
		const searchTerm = `paged${testInfo.workerIndex}x${Date.now()}`;
		const ids: string[] = [];

		try {
			// One more than a page of results.
			for (let index = 0; index < 11; index += 1) {
				const { created } = await createAndPublishContentViaApi(
					authedRequest,
					"posts",
					{ title: `${searchTerm} ${index}`, content: "Paged result." },
				);
				ids.push(created.id);
			}

			await publicPage.goto(`/?s=${searchTerm}`);
			const pager = publicPage.getByRole("navigation", {
				name: "Page navigation",
			});
			await expect(pager.locator('[aria-current="page"]')).toHaveText("1");
			await pager.getByRole("link", { name: "Next" }).click();
			await expect(pager.locator('[aria-current="page"]')).toHaveText("2");
			await pager.getByRole("link", { name: "Previous" }).click();
			await expect(pager.locator('[aria-current="page"]')).toHaveText("1");
		} finally {
			for (const id of ids) {
				await deleteContentViaApi(authedRequest, "posts", id);
			}
		}
	});
});
