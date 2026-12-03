// Use the parser already distributed in Junban's locked Prettier, not a second grammar.
const { createRequire } = require("node:module");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { createHash } = require("node:crypto");
const requireAt = createRequire(resolve(process.argv[2], "package.json"));
const parserPath = requireAt.resolve("prettier/plugins/typescript");
const parser = requireAt(parserPath).parsers.typescript;
const files = {};

function callName(n) {
  if (!n) return "";
  if (n.type === "CallExpression") return callName(n.callee);
  if (n.type === "MemberExpression") return `${callName(n.object)}.${callName(n.property)}`;
  return n.name || "";
}
for (const path of JSON.parse(readFileSync(0, "utf8"))) {
  const source = readFileSync(path, "utf8");
  const tree = parser.parse(source, { filepath: path });
  const imports = [],
    functions = [],
    seen = new Map();
  function visit(n, parent, scope) {
    if (!n || typeof n.type !== "string") return;
    if (
      [
        "ImportDeclaration",
        "ExportNamedDeclaration",
        "ExportAllDeclaration",
        "ImportExpression",
      ].includes(n.type) &&
      n.source
    ) {
      if (typeof n.source.value === "string")
        imports.push([n.type, n.source.value, n.loc.start.line]);
    } else if (
      n.type === "NewExpression" &&
      n.callee.name === "URL" &&
      n.arguments[0]?.value?.startsWith?.(".")
    ) {
      imports.push(["URL", n.arguments[0].value, n.loc.start.line]);
    }
    if (["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"].includes(n.type)) {
      const call =
        parent?.type === "CallExpression" && parent.arguments.includes(n)
          ? callName(parent.callee)
          : "";
      const test =
        /^(?:it|test)(?:\.(?:only|skip|each|fails|concurrent|sequential|runIf|skipIf))*$/.test(
          call,
        );
      const name =
        n.id?.name ||
        parent?.id?.name ||
        parent?.key?.name ||
        (call && `${call}(${JSON.stringify(parent.arguments[0]?.value ?? "")})`) ||
        "<callback>";
      scope = scope ? `${scope}::${name}` : name;
      const count = (seen.get(scope) ?? 0) + 1;
      seen.set(scope, count);
      const span = test ? parent.loc : n.loc;
      functions.push([
        span.start.line,
        span.end.line,
        scope + (count === 1 ? "" : `#${count}`),
        test,
      ]);
    }
    for (const key of Object.keys(n)) {
      if (["comments", "tokens", "loc", "range", "parent"].includes(key)) continue;
      const child = n[key];
      if (Array.isArray(child)) for (const c of child) visit(c, n, scope);
      else visit(child, n, scope);
    }
  }
  visit(tree, null, "");
  files[path] = { imports, functions };
}
process.stdout.write(
  JSON.stringify({
    files,
    version: requireAt("prettier").version,
    parser_sha256: createHash("sha256").update(readFileSync(parserPath)).digest("hex"),
  }),
);
