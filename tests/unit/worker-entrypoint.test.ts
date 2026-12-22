import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { EmDashWorker } from "@emdash-cms/cloudflare/worker";

import EngagedPhilosophyWorker from "../../src/worker";
import createSiteCacheProvider from "../../src/lib/cloudflare-cache-provider";
import {
	cachePurgeCalls,
	exports as loopbackExports,
	resetCachePurgeMock,
	setCachePurgeSupported,
} from "../support/cloudflare-workers";

const mocks = vi.hoisted(() => ({
	astroFetch: vi.fn(),
	runScheduledTasks: vi.fn(),
}));

vi.mock("@astrojs/cloudflare/entrypoints/server", () => ({
	default: { fetch: mocks.astroFetch },
}));

// EmDash resolves the site's cache provider from the Astro app manifest, as
// it does in the built Worker.
vi.mock("astro/app/entrypoint", () => ({
	createApp: () => ({
		manifest: {
			cacheProvider: async () => ({ default: createSiteCacheProvider }),
			cacheConfig: { options: undefined },
		},
	}),
}));

vi.mock("emdash/middleware", () => ({
	runScheduledTasks: mocks.runScheduledTasks,
}));

// Co-editing is off, so the room engine is never loaded.
vi.mock("virtual:emdash/room-engine", () => ({ loadRoomEngine: vi.fn() }));

function createContext() {
	const pending: Promise<unknown>[] = [];
	const ctx = {
		waitUntil: (promise: Promise<unknown>) => pending.push(promise),
		passThroughOnException: () => {},
		props: {},
	} as unknown as ExecutionContext;
	return { ctx, settled: () => Promise.all(pending) };
}

function createWorker(env: Record<string, unknown> = {}) {
	const { ctx, settled } = createContext();
	const worker = new EngagedPhilosophyWorker(ctx, env as never);
	return { worker, settled };
}

const controller = {
	cron: "*/5 * * * *",
	scheduledTime: 0,
	noRetry: () => {},
} as ScheduledController;

beforeEach(() => {
	resetCachePurgeMock();
	mocks.astroFetch.mockReset();
	mocks.runScheduledTasks.mockReset();
	delete loopbackExports.default;
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("Worker default entrypoint", () => {
	test("extends EmDashWorker and keeps its scheduled and invalidation methods", () => {
		expect(EngagedPhilosophyWorker.prototype).toBeInstanceOf(EmDashWorker);
		expect(Object.hasOwn(EngagedPhilosophyWorker.prototype, "scheduled")).toBe(
			false,
		);
		expect(
			Object.hasOwn(EngagedPhilosophyWorker.prototype, "emdashInvalidateCache"),
		).toBe(false);
	});

	test("purges Workers Cache for cron publishes through the default entrypoint", async () => {
		mocks.runScheduledTasks.mockImplementation(async ({ onPublished }) => {
			await onPublished([{ collection: "posts", id: "post-1" }]);
			return { published: [{ collection: "posts", id: "post-1" }] };
		});
		const { worker, settled } = createWorker();
		loopbackExports.default = worker;
		vi.spyOn(console, "log").mockImplementation(() => {});

		await worker.scheduled(controller);
		await settled();

		expect(mocks.runScheduledTasks).toHaveBeenCalledOnce();
		expect(cachePurgeCalls).toEqual([{ tags: ["posts", "post-1"] }]);
	});

	test("sends cron invalidations to the loopback default entrypoint, not the running instance", async () => {
		mocks.runScheduledTasks.mockImplementation(
			async ({ invalidateContentCache }) => {
				await invalidateContentCache(["pages"]);
				return { published: [] };
			},
		);
		const loopback = { emdashInvalidateCache: vi.fn(async () => {}) };
		loopbackExports.default = loopback;
		const { worker, settled } = createWorker();

		await worker.scheduled(controller);
		await settled();

		expect(loopback.emdashInvalidateCache).toHaveBeenCalledWith(["pages"]);
		expect(cachePurgeCalls).toEqual([]);
	});

	test("reports cron publishes that cannot reach the loopback entrypoint", async () => {
		mocks.runScheduledTasks.mockImplementation(async ({ onPublished }) => {
			await onPublished([{ collection: "posts", id: "post-1" }]);
			return { published: [] };
		});
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});
		const { worker, settled } = createWorker();

		await worker.scheduled(controller);
		await settled();

		expect(consoleError).toHaveBeenCalledWith(
			"[scheduled] runScheduledTasks failed:",
			expect.objectContaining({
				message: expect.stringContaining(
					"Default-entrypoint cache invalidation requires",
				),
			}),
		);
		expect(cachePurgeCalls).toEqual([]);
	});

	test("skips the purge where the runtime has none, as local Wrangler does", async () => {
		setCachePurgeSupported(false);
		const { worker } = createWorker();

		await expect(worker.emdashInvalidateCache(["pages"])).resolves.toBe(
			undefined,
		);
		expect(cachePurgeCalls).toEqual([]);
	});
});

describe("Worker request safeguards", () => {
	test("rejects scanner probes before rendering", async () => {
		const { worker } = createWorker();

		const response = await worker.fetch(
			new Request("https://www.engagedphilosophy.com/.env.production"),
		);

		expect(response.status).toBe(404);
		await expect(response.text()).resolves.toBe("Not found.\n");
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(mocks.astroFetch).not.toHaveBeenCalled();
	});

	test("blocks high-volume crawlers before rendering", async () => {
		const { worker } = createWorker();

		const response = await worker.fetch(
			new Request("https://www.engagedphilosophy.com/topic/art/", {
				headers: { "user-agent": "MJ12bot/v1.4.8" },
			}),
		);

		expect(response.status).toBe(403);
		expect(response.headers.get("x-content-type-options")).toBe("nosniff");
		expect(mocks.astroFetch).not.toHaveBeenCalled();
	});

	test("renders public pages with security headers and without request logs", async () => {
		mocks.astroFetch.mockResolvedValue(
			new Response("<!doctype html>", {
				headers: { "content-type": "text/html; charset=utf-8" },
			}),
		);
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
		const env = { EXAMPLE: "value" };
		const { ctx } = createContext();
		const worker = new EngagedPhilosophyWorker(ctx, env as never);

		const response = await worker.fetch(
			new Request("https://www.engagedphilosophy.com/about/?utm_source=test"),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("content-security-policy")).toContain(
			"script-src 'self'",
		);
		expect(response.headers.get("x-ep-request-id")).toBeNull();
		expect(consoleLog).not.toHaveBeenCalled();
		const [renderedRequest, renderedEnv, renderedCtx] =
			mocks.astroFetch.mock.calls[0];
		expect((renderedRequest as Request).url).toBe(
			"https://www.engagedphilosophy.com/about/",
		);
		expect(renderedEnv).toBe(env);
		expect(renderedCtx).toBe(ctx);
	});

	test("logs observed admin requests and tags the response with the request ID", async () => {
		mocks.astroFetch.mockResolvedValue(
			new Response("ok", { headers: { "Server-Timing": "db;dur=3" } }),
		);
		const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
		const { worker, settled } = createWorker();
		vi.useFakeTimers();

		const response = await worker.fetch(
			new Request("https://www.engagedphilosophy.com/_emdash/admin"),
		);
		// The request must not stay open until the slow-request timer.
		expect(vi.getTimerCount()).toBe(0);
		await settled();

		const requestId = response.headers.get("x-ep-request-id");
		expect(requestId).toBeTruthy();
		expect(consoleLog.mock.calls.map(([entry]) => entry)).toEqual([
			expect.objectContaining({ event: "ep.request.start", requestId }),
			expect.objectContaining({
				event: "ep.request.complete",
				requestId,
				status: 200,
				serverTiming: "db;dur=3",
			}),
		]);
	});

	test("warns about a slow admin request before it completes", async () => {
		let respond = (_response: Response) => {};
		mocks.astroFetch.mockReturnValue(
			new Promise<Response>((resolve) => {
				respond = resolve;
			}),
		);
		vi.spyOn(console, "log").mockImplementation(() => {});
		const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});
		const { worker, settled } = createWorker();
		vi.useFakeTimers();

		const pending = worker.fetch(
			new Request("https://www.engagedphilosophy.com/_emdash/admin"),
		);
		vi.runAllTimers();
		expect(consoleWarn).toHaveBeenCalledWith(
			expect.objectContaining({ event: "ep.request.slow" }),
		);
		respond(new Response("ok"));
		await pending;
		await settled();
	});

	test("logs and rethrows render errors on observed requests", async () => {
		mocks.astroFetch.mockRejectedValue(new TypeError("render failed"));
		vi.spyOn(console, "log").mockImplementation(() => {});
		const consoleError = vi
			.spyOn(console, "error")
			.mockImplementation(() => {});
		const { worker } = createWorker();

		await expect(
			worker.fetch(
				new Request("https://www.engagedphilosophy.com/_emdash/admin"),
			),
		).rejects.toThrow("render failed");
		expect(consoleError).toHaveBeenCalledWith(
			expect.objectContaining({
				event: "ep.request.error",
				errorName: "TypeError",
				errorMessage: "render failed",
			}),
		);
	});
});
