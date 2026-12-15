// Copies the speech engine into the extension. Run it after updating @huggingface/transformers.
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const to = join(root, "extension/vendor");
const transformers = join(root, "node_modules/@huggingface/transformers");
const onnx = join(root, "node_modules/onnxruntime-web");
mkdirSync(to, { recursive: true });

copyFileSync(join(transformers, "dist/transformers.min.js"), join(to, "transformers.min.js"));
for (const ext of ["mjs", "wasm"]) copyFileSync(join(onnx, `dist/ort-wasm-simd-threaded.asyncify.${ext}`), join(to, `ort-wasm-simd-threaded.asyncify.${ext}`));
if (existsSync(join(transformers, "LICENSE"))) copyFileSync(join(transformers, "LICENSE"), join(to, "LICENSE-transformers.txt"));

const version = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).version;
writeFileSync(
  join(to, "README.md"),
  `Copied by \`npm run vendor\`. Don't edit by hand.

- [Transformers.js](https://github.com/huggingface/transformers.js) ${version(transformers)}, Apache 2.0
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) ${version(onnx)}, MIT, Copyright (c) Microsoft Corporation
`,
);
