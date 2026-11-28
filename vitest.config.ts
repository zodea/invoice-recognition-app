import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [vue()],
  test: {
    projects: [
      { extends:true, test:{name:'unit',include:['tests/unit/**/*.spec.ts'],environment:'node'} },
      { extends:true, test:{name:'component',include:['tests/component/**/*.spec.ts'],environment:'jsdom'} },
    ],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/storage/**/*.ts', 'src/lib/**/*.ts', 'src/composables/**/*.ts', 'src/components/ui/*.vue',
        'src/components/ConfirmAction.vue','src/components/reimbursement/*.vue'],
      exclude: ['**/*.d.ts', '**/*-types.ts'],
      reporter: ['text', 'lcov'],
      thresholds: { lines: 80, statements: 80, functions: 80, branches: 70 },
    },
  },
})
