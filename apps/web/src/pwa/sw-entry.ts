import type { ShellManifest } from "./routing.ts";
import { startWorker, type WorkerScope } from "./worker.ts";

// sw.js: vite.config.ts builds this file on its own, after the shell, and
// replaces __TANSU_SHELL__ with the shell's version and precache list.
declare const __TANSU_SHELL__: ShellManifest;

startWorker(self as unknown as WorkerScope, __TANSU_SHELL__);
