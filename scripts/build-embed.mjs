// Bundles embed/ask-embed.js (+ the vendored address detector) into one
// self-contained script at public/embed/ask.js. Runs before `astro build`.
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// Fail the build if the vendored detector was edited by accident.
const expect = {
  "vendor/address-detector/detect-address.js": "c48e55980899985a42966b8b6aaff0da936cfcb985db7e53d6e45f6a7e4761b6",
  "vendor/address-detector/extract-address.js": "85c412183a7d70ec951e7793e75b10f746ca65104c36c42327abdeb1c9c6cd12",
};
for (const [f, h] of Object.entries(expect)) {
  const got = createHash("sha256").update(readFileSync(f)).digest("hex");
  if (got !== h) throw new Error(`${f} differs from the published v7 detector (${got})`);
}

await build({
  entryPoints: ["embed/ask-embed.js"],
  outfile: "public/embed/ask.js",
  bundle: true,
  minify: true,
  format: "iife",
  target: ["es2019"],
  legalComments: "none",
  banner: { js: "/* Ask Dream Neighborhood embed (prototype). Address detector: Dream Neighborhood v7. */" },
});
console.log("built public/embed/ask.js");
