import fs from "node:fs";
import path from "node:path";

const assetDirectory = path.resolve(process.cwd(), process.argv[2] ?? "dist/assets");
const essentialRelativeTokens = [
  "--color-accent-hover",
  "--color-accent-action",
  "--color-accent-action-hover",
  "--color-accent-foreground",
  "--color-accent-foreground-hover",
  "--color-focus",
];
const staticOnAccentTokens = ["--color-on-accent", "--color-on-accent-action"];
const supportPattern = /@supports\s*\(\s*color\s*:\s*oklch\(from red l c h\)\s*\)\s*\{/g;
const relativeValuePattern = /^oklch\(from var\(--color-accent\) [\d.]+ [\d.]+ h\)$/;
const staticHexPattern = /^#[0-9a-f]{3}(?:[0-9a-f]{3})?$/i;

function fail(message) {
  throw new Error(`Built theme CSS compatibility check failed: ${message}`);
}

function tokenValues(css, token) {
  return Array.from(css.matchAll(new RegExp(`${token}:\\s*([^;{}]+)`, "g")), (match) =>
    match[1].trim(),
  );
}

function extractSupportBlocks(css) {
  const blocks = [];
  for (const match of css.matchAll(supportPattern)) {
    const start = match.index;
    const openingBrace = start + match[0].lastIndexOf("{");
    let depth = 1;
    let cursor = openingBrace + 1;
    while (cursor < css.length && depth > 0) {
      if (css[cursor] === "{") depth += 1;
      if (css[cursor] === "}") depth -= 1;
      cursor += 1;
    }
    if (depth !== 0) fail("relative-color @supports block is unbalanced");
    blocks.push({ start, end: cursor, body: css.slice(openingBrace + 1, cursor - 1) });
  }
  return blocks;
}

function removeBlocks(css, blocks) {
  let result = "";
  let cursor = 0;
  for (const block of blocks) {
    result += css.slice(cursor, block.start);
    cursor = block.end;
  }
  return result + css.slice(cursor);
}

if (!fs.existsSync(assetDirectory)) fail(`missing asset directory ${assetDirectory}`);
const cssFiles = fs
  .readdirSync(assetDirectory)
  .filter((file) => file.endsWith(".css"))
  .map((file) => path.join(assetDirectory, file));
if (cssFiles.length === 0) fail(`no CSS assets found in ${assetDirectory}`);

const css = cssFiles.map((file) => fs.readFileSync(file, "utf8")).join("\n");
const supportBlocks = extractSupportBlocks(css);
if (supportBlocks.length !== 3) {
  fail(
    `expected one relative-color @supports block per built-in theme, found ${supportBlocks.length}`,
  );
}
const fallbackCss = removeBlocks(css, supportBlocks);

supportBlocks.forEach((block, index) => {
  const precedingThemeCss = css.slice(index === 0 ? 0 : supportBlocks[index - 1].end, block.start);
  for (const token of [...essentialRelativeTokens, ...staticOnAccentTokens]) {
    const fallbacks = tokenValues(precedingThemeCss, token).filter((value) =>
      staticHexPattern.test(value),
    );
    if (fallbacks.length !== 1) {
      fail(`theme support block ${index + 1} is not preceded by one static ${token} fallback`);
    }
  }
});

for (const token of essentialRelativeTokens) {
  const fallbackValues = tokenValues(fallbackCss, token).filter((value) =>
    staticHexPattern.test(value),
  );
  if (fallbackValues.length !== 3) {
    fail(
      `expected three static ${token} fallbacks outside @supports, found ${fallbackValues.length}`,
    );
  }
  if (tokenValues(fallbackCss, token).some((value) => relativeValuePattern.test(value))) {
    fail(`${token} has a relative-color value outside @supports`);
  }

  supportBlocks.forEach((block, index) => {
    const overrides = tokenValues(block.body, token);
    if (overrides.length !== 1 || !relativeValuePattern.test(overrides[0])) {
      fail(`theme support block ${index + 1} does not contain one valid ${token} override`);
    }
  });
}

for (const token of staticOnAccentTokens) {
  const fallbacks = tokenValues(fallbackCss, token).filter((value) => staticHexPattern.test(value));
  if (fallbacks.length !== 3) {
    fail(`expected three static ${token} fallbacks outside @supports, found ${fallbacks.length}`);
  }
  supportBlocks.forEach((block, index) => {
    const overrides = tokenValues(block.body, token);
    const precedingThemeCss = css.slice(
      index === 0 ? 0 : supportBlocks[index - 1].end,
      block.start,
    );
    const fallback = tokenValues(precedingThemeCss, token).find((value) =>
      staticHexPattern.test(value),
    );
    if (
      overrides.length !== 1 ||
      !staticHexPattern.test(overrides[0]) ||
      overrides[0] !== fallback
    ) {
      fail(`theme support block ${index + 1} does not contain one matching ${token} override`);
    }
  });
}

console.log(
  "Built theme CSS contains static semantic fallbacks and guarded relative-color overrides.",
);
