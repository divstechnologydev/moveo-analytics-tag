// Builds the Tag the way the deploy workflows do (.github/workflows/deploy-*.yml):
// fill the two address placeholders, then minify with `terser -c -m`.
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const TERSER = require.resolve("terser/bin/terser");

/**
 * @param {object} build
 * @param {string} build.sourceFile - Tag source containing the placeholders
 * @param {string} build.apiUrl - address events are sent to; replaces {{API_URL}}
 * @param {string} build.dolphinUrl - address of Dolphin, no trailing slash; replaces {{DOLPHIN_URL}}
 * @param {boolean} build.minify
 * @param {string} build.outFile
 * @returns {string} outFile
 */
function buildTag({ sourceFile, apiUrl, dolphinUrl, minify, outFile }) {
  const filled = fs
    .readFileSync(sourceFile, "utf8")
    .replaceAll("{{API_URL}}", () => apiUrl)
    .replaceAll("{{DOLPHIN_URL}}", () => dolphinUrl);

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  if (!minify) {
    fs.writeFileSync(outFile, filled);
    return outFile;
  }

  const filledFile = `${outFile}.filled.js`;
  fs.writeFileSync(filledFile, filled);
  try {
    execFileSync(process.execPath, [TERSER, filledFile, "-c", "-m", "-o", outFile]);
  } finally {
    fs.rmSync(filledFile, { force: true });
  }
  return outFile;
}

module.exports = { buildTag };
