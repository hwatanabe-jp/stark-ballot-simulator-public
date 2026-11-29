import type { FileSystemServeOptions } from 'vite';

export const developmentFileRestrictions = {
  strict: 'extended',
  deny: [
    // Specifying deny replaces Vite's defaults.
    '.env',
    '.env.*',
    '*.{crt,pem,key,p12,pfx,cer,der}',
    '.npmrc',
    '.yarnrc.yml',
    '**/.git/**',
    '**/.tmp/**',
    '**/docs/**',
    '**/infra/terraform/**',
    'sessions.json{,.tmp}',
    'TEMP-*.md',
    '*.{tfvars,tfvars.json}',
  ],
} satisfies FileSystemServeOptions;
