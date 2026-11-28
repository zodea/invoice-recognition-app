import ts from 'typescript-eslint'
import vue from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'

const source = ['src/**/*.ts', 'tests/**/*.ts', '*.config.ts']
const components = ['src/**/*.vue']
const rules = { '@typescript-eslint/no-explicit-any': 'error', '@typescript-eslint/ban-ts-comment': 'error',
  '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }] }

export default [
  { ignores: ['**/*.d.ts', 'dist/**', 'node_modules/**', 'src-tauri/**', 'coverage/**',
    'test-results/**', 'release-output/**', 'public/**', 'scripts/**', '**/*.js', '**/*.mjs'] },
  { files: source, plugins: { '@typescript-eslint': ts.plugin }, languageOptions: { parser: ts.parser }, rules },
  { files: components, plugins: { vue, '@typescript-eslint': ts.plugin },
    languageOptions: { parser: vueParser, parserOptions: { parser: ts.parser, sourceType: 'module' } },
    rules: { ...rules, 'vue/valid-v-model': 'error', 'vue/no-mutating-props': 'error', 'vue/require-v-for-key': 'error' } },
]
