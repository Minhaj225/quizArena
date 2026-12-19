import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  clean: true,
  // The shared package is TypeScript source, so it has to be compiled into the bundle.
  noExternal: ['@quizarena/shared'],
});
