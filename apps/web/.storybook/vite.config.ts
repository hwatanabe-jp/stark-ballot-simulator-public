import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { developmentFileRestrictions } from '../vite-file-access.ts';
import { deriveViteAliases, loadRepositoryWorkspaceMetadata } from '../../../tooling/workspace/workspace-metadata.ts';

const repositoryRoot = path.resolve(import.meta.dirname, '../../..');

export default {
  resolve: {
    alias: deriveViteAliases(loadRepositoryWorkspaceMetadata(repositoryRoot), repositoryRoot),
  },
  css: { postcss: repositoryRoot },
  server: { watch: { ignored: ['**/.tmp/**'] } },
  plugins: [
    {
      name: 'storybook-preview-config',
      // The builder supplies its own server options and injects the mocker after HTML discovery.
      config: () => ({
        server: {
          fs: {
            ...developmentFileRestrictions,
            allow: [fileURLToPath(import.meta.resolve('storybook/internal/mocking-utils/mocker-runtime'))],
          },
        },
        // Storybook's prebundled runtime dominates the 1.12 MB preview entry.
        build: { chunkSizeWarningLimit: 1200 },
      }),
    },
  ],
};
