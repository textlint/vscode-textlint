import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, test } from "node:test";

type JsonObject = Record<string, unknown>;
type ConfigCase = readonly [string, unknown];

const SCHEMA_PATH = "./schemas/textlintrc.schema.json";
const REPO_ROOT = new URL("../../", import.meta.url);

const isRecord = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJson = (text: string): unknown => JSON.parse(text) as unknown;

const readRepoFile = (relativePath: string): string =>
  readFileSync(new URL(relativePath, REPO_ROOT), "utf8");

const readRepoJson = (relativePath: string): unknown => parseJson(readRepoFile(relativePath));

const readSchemaObject = (): JsonObject => {
  const parsed = readRepoJson("schemas/textlintrc.schema.json");
  assert.ok(isRecord(parsed), "schema root must be a JSON object");
  return parsed;
};

const resolveRef = (ref: string, root: JsonObject): JsonObject => {
  assert.ok(ref.startsWith("#/definitions/"), `unsupported $ref: ${ref}`);
  assert.ok(isRecord(root.definitions), "schema definitions must be an object");
  const target = root.definitions[ref.slice("#/definitions/".length)];
  assert.ok(isRecord(target), `missing schema definition for $ref: ${ref}`);
  return target;
};

const matchesType = (value: unknown, expectedType: string): boolean => {
  if (expectedType === "object") {
    return isRecord(value);
  }
  if (expectedType === "array") {
    return Array.isArray(value);
  }
  if (expectedType === "null") {
    return value === null;
  }
  return typeof value === expectedType;
};

const validateArray = (value: unknown[], schema: JsonObject, root: JsonObject): boolean => {
  const { items } = schema;
  if (items === undefined) {
    return true;
  }
  assert.ok(isRecord(items), "schema items must be an object");
  return value.every((item) => validateSchema(item, items, root));
};

const validateObject = (value: JsonObject, schema: JsonObject, root: JsonObject): boolean => {
  const properties = isRecord(schema.properties) ? schema.properties : undefined;
  const { additionalProperties } = schema;

  for (const [key, propValue] of Object.entries(value)) {
    if (properties !== undefined && Object.hasOwn(properties, key)) {
      const propSchema = properties[key];
      assert.ok(isRecord(propSchema), `property schema for "${key}" must be an object`);
      if (!validateSchema(propValue, propSchema, root)) {
        return false;
      }
      continue;
    }
    if (additionalProperties === false) {
      return false;
    }
    if (isRecord(additionalProperties) && !validateSchema(propValue, additionalProperties, root)) {
      return false;
    }
  }
  return true;
};

const validateOneOf = (value: unknown, variants: unknown[], root: JsonObject): boolean => {
  let matches = 0;
  for (const variant of variants) {
    assert.ok(isRecord(variant), "oneOf variant must be an object");
    if (validateSchema(value, variant, root)) {
      matches += 1;
    }
  }
  return matches === 1;
};

const validateSchema = (value: unknown, schema: JsonObject, root: JsonObject): boolean => {
  if (typeof schema.$ref === "string") {
    return validateSchema(value, resolveRef(schema.$ref, root), root);
  }
  if (typeof schema.type === "string" && !matchesType(value, schema.type)) {
    return false;
  }
  if (
    typeof schema.minLength === "number" &&
    typeof value === "string" &&
    value.length < schema.minLength
  ) {
    return false;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((entry) => Object.is(entry, value))) {
    return false;
  }
  if (Array.isArray(value) && !validateArray(value, schema, root)) {
    return false;
  }
  if (isRecord(value) && !validateObject(value, schema, root)) {
    return false;
  }
  if (Array.isArray(schema.oneOf) && !validateOneOf(value, schema.oneOf, root)) {
    return false;
  }
  return true;
};

const collectRefs = (node: unknown, refs: string[]): void => {
  if (Array.isArray(node)) {
    for (const item of node) {
      collectRefs(item, refs);
    }
    return;
  }
  if (!isRecord(node)) {
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string") {
      refs.push(value);
    } else {
      collectRefs(value, refs);
    }
  }
};

const VALID_CONFIGS: readonly ConfigCase[] = [
  ["empty configuration", {}],
  ["empty sections with array plugins", { plugins: [], filters: {}, rules: {} }],
  ["empty sections with object plugins", { plugins: {}, filters: {}, rules: {} }],
  ["createConfig template", { filters: {}, rules: {} }],
  [
    "config with $schema",
    { $schema: "https://example.com/textlintrc.schema.json", rules: { "no-todo": true } },
  ],
  ["plugins as string array", { plugins: ["html", "@textlint/markdown"] }],
  [
    "plugins as object map",
    { plugins: { html: true, latex2e: false, empty: {}, custom: { extensions: [".hown"] } } },
  ],
  [
    "filters as object map",
    {
      filters: {
        comments: true,
        allowlist: false,
        empty: {},
        custom: { nodeTypes: ["BlockQuote"] },
      },
    },
  ],
  [
    "rules with booleans, severities, custom options, and preset overrides",
    {
      rules: {
        "no-todo": true,
        "max-ten": false,
        "empty-options": {},
        "severity-error": { severity: "error" },
        "severity-warning": { severity: "warning" },
        "severity-info": { severity: "info" },
        "custom-options": {
          severity: "warning",
          max: 3,
          enabled: true,
          fallback: null,
          patterns: ["foo", "bar"],
          nested: { strict: false },
        },
        "preset-foo": { "sub-rule": false, "sub-rule-2": { severity: "warning", max: 3 } },
      },
    },
  ],
];

const INVALID_CONFIGS: readonly ConfigCase[] = [
  ["array root", []],
  ["string root", "textlint"],
  ["null root", null],
  ["number root", 123],
  ["unknown top-level property rule", { rule: {} }],
  ["unknown top-level property extends", { extends: "foo" }],
  ["numeric $schema", { $schema: 123 }],
  ["boolean $schema", { $schema: true }],
  ["boolean plugins", { plugins: true }],
  ["string plugins", { plugins: "html" }],
  ["plugins array with number", { plugins: [123] }],
  ["plugins array with empty string", { plugins: [""] }],
  ["plugins array with object", { plugins: [{ html: true }] }],
  ["plugins map with string value", { plugins: { html: "true" } }],
  ["plugins map with array value", { plugins: { html: [] } }],
  ["plugins map with null value", { plugins: { html: null } }],
  ["array filters", { filters: [] }],
  ["filters map with string value", { filters: { comments: "true" } }],
  ["filters map with number value", { filters: { comments: 1 } }],
  ["filters map with array value", { filters: { comments: [] } }],
  ["filters map with null value", { filters: { comments: null } }],
  ["array rules", { rules: [] }],
  ["rules map with string value", { rules: { "no-todo": "error" } }],
  ["rules map with number value", { rules: { "no-todo": 1 } }],
  ["rules map with array value", { rules: { "no-todo": [] } }],
  ["rules map with null value", { rules: { "no-todo": null } }],
  ["invalid rule severity fatal", { rules: { "no-todo": { severity: "fatal" } } }],
  ["invalid rule severity none", { rules: { "no-todo": { severity: "none" } } }],
  ["invalid rule severity number", { rules: { "no-todo": { severity: 2 } } }],
];

void describe("textlintrc JSON Schema manifest and packaging", () => {
  void test("registers jsonValidation in package.json for .textlintrc files", () => {
    const pkg = readRepoJson("package.json");
    assert.ok(isRecord(pkg));
    assert.ok(isRecord(pkg.contributes));
    assert.ok(Array.isArray(pkg.contributes.jsonValidation));

    const entry = pkg.contributes.jsonValidation.find(
      (item): item is JsonObject => isRecord(item) && item.url === SCHEMA_PATH,
    );
    assert.ok(entry !== undefined, "expected jsonValidation entry for textlintrc schema");
    assert.deepStrictEqual(entry.fileMatch, [".textlintrc", ".textlintrc.json"]);

    const schemaUrl = new URL(SCHEMA_PATH, REPO_ROOT);
    assert.strictEqual(existsSync(schemaUrl), true);
    assert.ok(isRecord(parseJson(readFileSync(schemaUrl, "utf8"))));
  });

  void test("whitelists the schema file in .vscodeignore", () => {
    const lines = readRepoFile(".vscodeignore")
      .split(/\r?\n/u)
      .map((line) => line.trim());
    assert.strictEqual(lines.includes("!schemas/textlintrc.schema.json"), true);
  });
});

void describe("textlintrc JSON Schema structure", () => {
  const schema = readSchemaObject();

  void test("uses Draft-07 metadata and documents all top-level properties", () => {
    assert.strictEqual(schema.$schema, "http://json-schema.org/draft-07/schema#");
    assert.strictEqual(schema.type, "object");
    assert.strictEqual(schema.additionalProperties, false);
    assert.ok(isRecord(schema.properties));

    for (const key of ["$schema", "plugins", "filters", "rules"]) {
      const prop: unknown = schema.properties[key];
      assert.ok(isRecord(prop), `top-level property "${key}" must be defined`);
      assert.ok(
        typeof prop.description === "string" && prop.description.trim().length > 0,
        `property "${key}" must have a non-empty description`,
      );
    }
  });

  void test("resolves every $ref target within definitions", () => {
    const refs: string[] = [];
    collectRefs(schema, refs);
    assert.ok(refs.length > 0);
    for (const ref of refs) {
      assert.ok(isRecord(resolveRef(ref, schema)));
    }
  });
});

void describe("textlintrc JSON Schema validation", () => {
  const schema = readSchemaObject();

  void test("accepts valid textlint configurations and repository configs", () => {
    const cases: readonly ConfigCase[] = [
      ...VALID_CONFIGS,
      ["repository .textlintrc.json", readRepoJson(".textlintrc.json")],
      ["fixture .textlintrc", readRepoJson("tests/fixtures/single-root-workspace/.textlintrc")],
    ];
    for (const [label, config] of cases) {
      assert.strictEqual(validateSchema(config, schema, schema), true, `expected valid: ${label}`);
    }
  });

  void test("rejects invalid textlint configurations", () => {
    for (const [label, config] of INVALID_CONFIGS) {
      assert.strictEqual(
        validateSchema(config, schema, schema),
        false,
        `expected invalid: ${label}`,
      );
    }
  });
});
