import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("styles/tailwind.css is up to date (run npm run build:css after changing classes)", () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bordawax-css-")), "tailwind.css");
  execFileSync(
    "node_modules/.bin/tailwindcss",
    ["-c", "tailwind.config.cjs", "-i", "styles/tailwind.src.css", "-o", out, "--minify"],
    { stdio: "ignore" }
  );
  assert.ok(fs.readFileSync(out, "utf8") === fs.readFileSync("styles/tailwind.css", "utf8"), "styles/tailwind.css is stale");
});
