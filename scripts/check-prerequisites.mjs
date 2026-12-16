import path from 'node:path';
import process from 'node:process';
import { collectHostPrerequisites, formatPrerequisiteReport } from './prerequisites.mjs';

const repoRoot = path.resolve(import.meta.dirname, '..');
const result = collectHostPrerequisites(repoRoot);

console.log(formatPrerequisiteReport(result));

if (!result.ok) {
	process.exit(1);
}
