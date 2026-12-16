import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function ghPagesNoJekyllPlugin(): Plugin {
  return {
    name: 'gh-pages-nojekyll',
    closeBundle() {
      const outDir = path.resolve(process.cwd(), 'docs');
      if (fs.existsSync(outDir)) {
        fs.writeFileSync(path.join(outDir, '.nojekyll'), '', 'utf8');
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [ghPagesNoJekyllPlugin()],
  build: {
    outDir: 'docs',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    host: true,
    port: 5173,
  },
});
