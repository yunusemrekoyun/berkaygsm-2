import nextCoreWebVitals from "eslint-config-next/core-web-vitals";

// eslint-config-next 16 ships eslint-plugin-react-hooks v7, which adds the
// React Compiler rules (set-state-in-effect, immutability, purity, ...) as
// errors. Existing code predates them, so they are reported as warnings
// until the code is migrated; the classic rules-of-hooks stays an error.
const reactHooksConfig = nextCoreWebVitals.find(
  (config) => config.plugins && config.plugins["react-hooks"]
);

const reactCompilerRulesAsWarnings = Object.fromEntries(
  Object.entries(reactHooksConfig?.rules || {})
    .filter(
      ([rule, level]) =>
        rule.startsWith("react-hooks/") &&
        rule !== "react-hooks/rules-of-hooks" &&
        (level === "error" ||
          level === 2 ||
          (Array.isArray(level) && (level[0] === "error" || level[0] === 2)))
    )
    .map(([rule]) => [rule, "warn"])
);

const eslintConfig = [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "dist/**",
      "coverage/**",
      ".claude/**",
    ],
  },
  ...nextCoreWebVitals,
  {
    files: reactHooksConfig?.files,
    rules: reactCompilerRulesAsWarnings,
  },
];

export default eslintConfig;
