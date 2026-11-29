#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolveExpectedImageIdFromMapping } from '../../packages/validation/src/image-id-policy.js';

const args = process.argv.slice(2);
const usage = 'usage: node verifier-service/scripts/read-image-id.mjs <mapping-path>';
if (args.length === 1 && (args[0] === '--help' || args[0] === '-h')) {
  console.log(usage);
} else {
  try {
    if (args.length !== 1 || !args[0]) throw new Error(usage);
    process.stdout.write(resolveExpectedImageIdFromMapping(JSON.parse(readFileSync(args[0], 'utf8'))));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
