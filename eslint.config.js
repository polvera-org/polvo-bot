// Flat ESLint config (ESLint 9 + typescript-eslint 8).
//
// Type-checked linting. Real correctness/type-safety issues are errors; the
// noisy `unsafe-*` family is a warning so it stays visible without blocking.

import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/build/**",
      "**/*.d.ts",
      "**/coverage/**",
      "docs/design/**",
      "**/.turbo/**",
      "**/.polvo/**",
      "**/playwright-report/**",
      "**/test-results/**",
      "**/.playwright/**",
      "**/.claude/worktrees/**",
      // vendored polvera character engine: a verbatim copy, not ours to lint
      "packages/ui/src/components/Polvera/vendor/**",
      "apps/web/public/**",
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-misused-promises": ["error", { checksVoidReturn: false }],
      "@typescript-eslint/only-throw-error": [
        "error",
        { allowThrowingUnknown: true, allowThrowingAny: true },
      ],
      "@typescript-eslint/require-await": "error",
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "@typescript-eslint/restrict-template-expressions": [
        "warn",
        { allowNumber: true, allowBoolean: true },
      ],
      "@typescript-eslint/no-unsafe-assignment": "warn",
      "@typescript-eslint/no-unsafe-member-access": "warn",
      "@typescript-eslint/no-unsafe-call": "warn",
      "@typescript-eslint/no-unsafe-return": "warn",
      "@typescript-eslint/no-unsafe-argument": "warn",
      "no-console": "off",
      "no-debugger": "error",

      // Cross-package imports go through the package's public index only.
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@polvo/*/src", "@polvo/*/src/*", "@polvo/*/dist/*"],
              message: "Import from the package's public index (@polvo/<pkg>), not its internals.",
            },
          ],
        },
      ],
    },
  },

  // Browser apps and UI lib: browser globals + hooks rules.
  {
    files: ["apps/web/**/*.{ts,tsx}", "apps/www/**/*.{ts,tsx}", "packages/ui/**/*.{ts,tsx}"],
    languageOptions: {
      globals: { ...globals.browser },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
    },
  },

  // The mock server is a transport detail: only src/api/transport.ts (and src/mock itself, tests)
  // may load it. Views never import it, so the build drops it when VITE_MOCK is off.
  // Restates the package-internals pattern: overriding a rule replaces its options.
  {
    files: [
      "apps/web/src/routes/**/*.{ts,tsx}",
      "apps/web/src/components/**/*.{ts,tsx}",
      "apps/web/src/layout/**/*.{ts,tsx}",
    ],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@polvo/*/src", "@polvo/*/src/*", "@polvo/*/dist/*"],
              message: "Import from the package's public index (@polvo/<pkg>), not its internals.",
            },
            {
              group: ["**/mock", "**/mock/*", "**/mock/**"],
              message:
                "Views never import the mock. Go through src/api; the transport switch picks mock or real.",
            },
          ],
        },
      ],
    },
  },

  // Node packages/apps.
  {
    files: ["apps/api/**/*.ts", "packages/**/*.ts"],
    ignores: ["packages/ui/**"],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  // Config files, tests and tooling sit outside the build tsconfigs: skip type-aware rules.
  {
    files: ["**/*.config.{ts,js,mjs}", "**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: { ...globals.node },
    },
  },
);
