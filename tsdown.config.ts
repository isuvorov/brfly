import { defineConfig } from 'tsdown';

export default defineConfig({
  // Ambient .d.ts shims (sherpa-onnx-node) are types only, not build entries
  entry: ['src/**/*.ts', '!src/**/*.d.ts'],
  format: 'esm',
  outDir: 'lib-tsdown',
  dts: true,
  splitting: false,
  clean: true,
  sourcemap: true,
});
