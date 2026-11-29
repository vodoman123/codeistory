#!/usr/bin/env node
/** Entry point. Filters Node's experimental-feature warnings, then loads the CLI. */

import "./quiet.ts";

// A dynamic import, so node:sqlite loads only after the warning filter is in place.
const { run } = await import("./main.ts");
run();
