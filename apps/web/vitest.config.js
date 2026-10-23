import { assertLocalTestEnvironment } from "./scripts/test-environment.mjs";
import { defineConfig } from "vitest/config";
import { transformWithEsbuild } from "vite";

assertLocalTestEnvironment();

// App Router pages (app/**/page.js) are `.js` files that contain JSX, which Next compiles but Vite's
// import analysis rejects. Transform exactly those files with the JSX loader so jsdom tests can import them.
const jsxInJs = {
  name: "pa:jsx-in-app-js",
  enforce: "pre",
  async transform(code, id) {
    if (!/\/apps\/web\/app\/.*\.js$/.test(id) || id.includes("/node_modules/") || !/<[A-Za-z]/.test(code)) return null;
    return transformWithEsbuild(code, id, { loader: "jsx", jsx: "automatic" });
  },
};

export default defineConfig({
  plugins: [jsxInJs],
  test: {
    globals: true,
    environment: "node",
    include: ["__tests__/**/*.test.{js,jsx}"],
    setupFiles: ["./__tests__/setup/jsdom-storage.js", "./__tests__/setup/llm-config.js"],
  },
});
