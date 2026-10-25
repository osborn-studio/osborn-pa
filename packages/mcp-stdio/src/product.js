// The single place (besides package.json "name") where the published product name lives.
// Renaming the package is a two-line change: package.json "name" and this constant.
// test/product.test.js fails if the two drift apart.
export const PRODUCT_NAME = "@osborn-pa/mcp";

// Binary name as installed from package.json "bin"; used only in help text.
export const BIN_NAME = "osborn-pa-mcp";
