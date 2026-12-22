import { cloudflare } from "@cloudflare/vite-plugin";
import { preview } from "vite";

// Serve the Build Output under a directory, as `cf deploy --prebuilt` would
// publish it. Local state goes to .cloudflare/state in the same directory.
const [root, port, logLevel = "error"] = process.argv.slice(2);

await preview({
	root,
	configFile: false,
	appType: "custom",
	logLevel: /** @type {import("vite").LogLevel} */ (logLevel),
	preview: { host: "127.0.0.1", port: Number(port), strictPort: true },
	plugins: [cloudflare({ inspectorPort: false, remoteBindings: false })],
});
