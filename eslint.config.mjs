import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

// eslint-config-next 16 exports { coreWebVitals } from a CJS module
const config = nextCoreWebVitals?.coreWebVitals ?? nextCoreWebVitals;
const rules = Array.isArray(config) ? config : [config];

const eslintConfig = [
  ...rules,
  {
    ignores: [
      "node_modules/**",
      ".next/**",
      ".data/**",
      "legacy/**",
      "playwright-report/**",
      "test-results/**",
      "next-env.d.ts",
    ],
  },
];

export default eslintConfig;
