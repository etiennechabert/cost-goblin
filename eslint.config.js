import tseslint from '@typescript-eslint/eslint-plugin';
import tsparser from '@typescript-eslint/parser';

export default [
  {
    files: ['packages/*/src/**/*.ts', 'packages/*/src/**/*.tsx'],
    ignores: ['**/dist/**', '**/node_modules/**'],
    languageOptions: {
      parser: tsparser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      '@typescript-eslint': tseslint,
    },
    rules: {
      ...tseslint.configs?.['strict-type-checked']?.rules,
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      'no-console': 'error',
      // Untrusted HTML (e.g. update release notes) must be rendered from an
      // allow-listed tree. The Property selectors also catch createElement
      // props and JSX spreads, which a JSXAttribute-only selector misses.
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "JSXAttribute[name.name='dangerouslySetInnerHTML'], Property[key.name='dangerouslySetInnerHTML'], Property[key.value='dangerouslySetInnerHTML']",
          message: 'Render untrusted HTML via an allow-listed tree (see ReleaseNotes).',
        },
      ],
    },
  },
  // A plugin keeps the packages' dependency rules inside its own folder
  // (packages/plugins/src/<plugin>/): `api.ts` and `core/` use no framework,
  // `ui/` takes plugin logic as types only, `main/` and `mcp/` never load the
  // UI, and each layer reaches its host package through that package's
  // plugin kit only. A layer is reached by a relative path or by its
  // `@costgoblin/plugins/<plugin>/<layer>` export, so each rule names both.
  {
    // The sandboxed preload bundles `api.ts` through `@costgoblin/core/api`:
    // it is data and types, and loads no other layer and no value of core.
    files: ['packages/plugins/src/*/api.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: '@costgoblin/core', allowTypeImports: true, message: "A plugin's api.ts is bundled into the sandboxed preload: it takes core as types only." }],
        patterns: [
          {
            group: ['react', 'react-dom', 'electron', 'lucide-react', '@costgoblin/ui', '@costgoblin/ui/*', '@costgoblin/desktop', '@costgoblin/desktop/*', '@costgoblin/mcp', '@costgoblin/mcp/*', './core/*', './ui/*', './main/*', './mcp/*', '@costgoblin/plugins/*/core', '@costgoblin/plugins/*/ui', '@costgoblin/plugins/*/main', '@costgoblin/plugins/*/mcp'],
            message: "A plugin's api.ts is data and types: it loads no framework and no other layer.",
          },
          { group: ['@costgoblin/core/*'], allowTypeImports: true, message: "A plugin's api.ts is bundled into the sandboxed preload: it takes core as types only." },
        ],
      }],
    },
  },
  {
    files: ['packages/plugins/src/*/core/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['react', 'react-dom', 'electron', 'lucide-react', '@costgoblin/ui', '@costgoblin/ui/*', '@costgoblin/desktop', '@costgoblin/desktop/*', '@costgoblin/mcp', '@costgoblin/mcp/*', '../ui/*', '../main/*', '../mcp/*', '../../ui/*', '../../main/*', '../../mcp/*', '@costgoblin/plugins/*/ui', '@costgoblin/plugins/*/main', '@costgoblin/plugins/*/mcp'],
          message: "A plugin's core/ uses no framework and no other layer.",
        }],
      }],
    },
  },
  {
    files: ['packages/plugins/src/*/ui/**/*.ts', 'packages/plugins/src/*/ui/**/*.tsx'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [
          { name: '@costgoblin/core', allowTypeImports: true, message: "A plugin's UI layer takes core values from @costgoblin/core/browser." },
          { name: '@costgoblin/ui', message: "A plugin's UI layer takes what it needs from @costgoblin/ui/plugin-kit." },
        ],
        patterns: [
          { group: ['electron', '@costgoblin/desktop', '@costgoblin/desktop/*', '@costgoblin/mcp', '@costgoblin/mcp/*', '../main/*', '../mcp/*', '../../main/*', '../../mcp/*', '@costgoblin/plugins/*/main', '@costgoblin/plugins/*/mcp'], message: "A plugin's UI layer never loads its main-process or MCP layer." },
          { group: ['../core/*', '../../core/*', '@costgoblin/plugins/*/core'], allowTypeImports: true, message: "A plugin's UI layer takes its core layer as types only." },
        ],
      }],
    },
  },
  {
    files: ['packages/plugins/src/*/main/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          group: ['react', 'react-dom', 'lucide-react', '@costgoblin/ui', '@costgoblin/ui/*', '@costgoblin/mcp', '@costgoblin/mcp/*', '../ui/*', '../mcp/*', '../../ui/*', '../../mcp/*', '@costgoblin/plugins/*/ui', '@costgoblin/plugins/*/mcp'],
          message: "A plugin's main-process layer never loads its UI or MCP layer.",
        }],
      }],
    },
  },
  {
    files: ['packages/plugins/src/*/mcp/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        paths: [{ name: '@costgoblin/mcp', message: "A plugin's MCP layer takes what it needs from @costgoblin/mcp/plugin-kit." }],
        patterns: [{
          group: ['react', 'react-dom', 'electron', 'lucide-react', '@costgoblin/ui', '@costgoblin/ui/*', '@costgoblin/desktop', '@costgoblin/desktop/*', '../ui/*', '../main/*', '../../ui/*', '../../main/*', '@costgoblin/plugins/*/ui', '@costgoblin/plugins/*/main'],
          message: "A plugin's MCP layer never loads its UI or main-process layer.",
        }],
      }],
    },
  },
  {
    files: ['packages/*/src/__tests__/**/*.ts', 'packages/plugins/src/**/__tests__/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
  {
    ignores: ['**/dist/**', '**/node_modules/**', '**/out/**', '**/*.config.*', '**/__fixtures__/generate.ts'],
  },
];
