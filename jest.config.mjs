const swc = {
  '^.+\\.tsx?$': [
    '@swc/jest',
    {
      jsc: {
        parser: { syntax: 'typescript', decorators: true },
        transform: { decoratorMetadata: true, legacyDecorator: true },
        target: 'es2023',
      },
      module: { type: 'commonjs' },
    },
  ],
};
export default {
  // An integration test makes dozens of real requests; on a busy laptop each can take a second.
  testTimeout: 30_000,
  // On GitHub, a failed test is also named on the page of the run.
  reporters: ['default', ['github-actions', { silent: false }]],
  projects: [
    {
      displayName: 'unit',
      testEnvironment: 'node',
      transform: swc,
      testMatch: ['<rootDir>/packages/**/src/**/*.spec.ts', '<rootDir>/apps/**/src/**/*.spec.ts'],
      modulePathIgnorePatterns: ['/dist/', '/.next/'],
    },
    {
      displayName: 'integration',
      testEnvironment: 'node',
      transform: swc,
      testMatch: ['<rootDir>/tests/integration/**/*.test.ts'],
      setupFiles: ['<rootDir>/tests/env.ts'],
      globalSetup: '<rootDir>/tests/global-setup.ts',
      modulePathIgnorePatterns: ['/dist/', '/.next/'],
    },
  ],
};
