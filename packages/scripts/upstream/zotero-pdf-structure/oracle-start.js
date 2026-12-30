import { GlobalWorkerOptions } from "./pdf.js/src/display/worker_options.js";

globalThis.DOMMatrix ??= class DOMMatrix {};
globalThis.Path2D ??= class Path2D {};
Math.sumPrecise ??= (values) => values.reduce((sum, value) => sum + value, 0);

// PDF.js reads this as it loads. It then imports its worker, not this file.
GlobalWorkerOptions.workerSrc = "pdf.worker.js";
