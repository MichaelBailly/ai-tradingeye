#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';

function api(endpoint, payload) {
	const args = ['api', endpoint];
	if (payload) args.push('--method', 'POST', '--input', '-');
	else args.push('--paginate', '--slurp');
	const result = spawnSync('gh', args, {
		encoding: 'utf8',
		input: payload ? JSON.stringify(payload) : undefined,
		maxBuffer: 16 * 1024 * 1024
	});
	if (result.error || result.status !== 0) {
		throw new Error(`gh ${args.join(' ')}: ${result.error?.message ?? result.stderr.trim()}`);
	}
	const response = JSON.parse(result.stdout);
	return payload ? response : response.flat();
}

function validate(manifest) {
	const fail = (message) => {
		throw new Error(`Invalid manifest: ${message}`);
	};
	const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
	const fields = (value, allowed) => Object.keys(value).every((key) => allowed.includes(key));
	if (!object(manifest) || !fields(manifest, ['repo', 'parent', 'tickets']))
		fail('expected repo, parent, tickets');
	if (
		typeof manifest.repo !== 'string' ||
		!/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9_.-]+$/.test(manifest.repo)
	)
		fail('repo must be owner/name');
	if (!Number.isSafeInteger(manifest.parent) || manifest.parent <= 0)
		fail('parent must be a positive issue number');
	if (!Array.isArray(manifest.tickets) || !manifest.tickets.length)
		fail('tickets must be a nonempty array');
	const tickets = new Map();
	for (const ticket of manifest.tickets) {
		if (!object(ticket) || !fields(ticket, ['id', 'title', 'body', 'blockedBy']))
			fail('unknown ticket fields');
		if (
			typeof ticket.id !== 'string' ||
			!/^[a-zA-Z0-9_-]+$/.test(ticket.id) ||
			tickets.has(ticket.id)
		)
			fail('ticket IDs must be unique nonempty keys');
		if (typeof ticket.title !== 'string' || !ticket.title.trim() || typeof ticket.body !== 'string')
			fail(`${ticket.id} needs a title and body`);
		if (
			ticket.blockedBy !== undefined &&
			(!Array.isArray(ticket.blockedBy) ||
				ticket.blockedBy.some((id) => typeof id !== 'string') ||
				new Set(ticket.blockedBy).size !== ticket.blockedBy.length)
		)
			fail(`${ticket.id} blockedBy must contain unique ticket IDs`);
		tickets.set(ticket.id, ticket);
	}
	const visited = new Set();
	const visiting = new Set();
	function visit(id) {
		if (!tickets.has(id)) fail(`unknown blocker ${id}`);
		if (visiting.has(id)) fail(`dependency cycle at ${id}`);
		if (visited.has(id)) return;
		visiting.add(id);
		for (const blocker of tickets.get(id).blockedBy ?? []) visit(blocker);
		visiting.delete(id);
		visited.add(id);
	}
	for (const id of tickets.keys()) visit(id);
}

const usage = `Usage: node scripts/publish-tickets.mjs <manifest.json|manifest.yaml> [--dry-run]
Creates sub-issues under manifest.parent and links blockedBy ticket IDs.
Requires authenticated gh with Issues write access. See scripts/README.md.
`;

function main() {
	const args = process.argv.slice(2);
	if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
		console.log(usage);
		return;
	}
	const files = args.filter((arg) => !arg.startsWith('-'));
	if (
		files.length !== 1 ||
		args.some((arg) => arg.startsWith('-') && arg !== '--dry-run') ||
		args.filter((arg) => arg === '--dry-run').length > 1
	)
		throw new Error(usage);
	const manifestPath = files[0];
	const manifest = parse(readFileSync(manifestPath, 'utf8'));
	validate(manifest);
	if (args.includes('--dry-run')) {
		console.log(JSON.stringify(manifest, null, 2));
		return;
	}
	const statePath = `${manifestPath}.published.json`;
	const fingerprint = createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
	const lock = `${statePath}.lock`;
	writeFileSync(lock, String(process.pid), { flag: 'wx' });
	try {
		const state = existsSync(statePath)
			? JSON.parse(readFileSync(statePath, 'utf8'))
			: { fingerprint, issues: [] };
		if (
			state.fingerprint !== fingerprint ||
			!Array.isArray(state.issues) ||
			state.issues.some(
				(issue) =>
					!manifest.tickets.some((ticket) => ticket.id === issue.key) ||
					!Number.isSafeInteger(issue.id) ||
					issue.id <= 0 ||
					!Number.isSafeInteger(issue.number) ||
					issue.number <= 0
			) ||
			new Set(state.issues.map((issue) => issue.key)).size !== state.issues.length
		) {
			throw new Error(`State does not match manifest: ${statePath}`);
		}
		function save() {
			writeFileSync(`${statePath}.tmp`, JSON.stringify(state, null, 2) + '\n');
			renameSync(`${statePath}.tmp`, statePath);
		}
		// Check that progress can be saved before any GitHub mutations.
		save();
		const base = `repos/${manifest.repo}/issues`;
		const [parent] = api(`${base}/${manifest.parent}`);
		if (parent.pull_request) throw new Error('Parent must be an issue, not a pull request');
		const children = new Set(api(`${base}/${manifest.parent}/sub_issues`).map((issue) => issue.id));
		const issues = new Map(state.issues.map((issue) => [issue.key, issue]));
		for (const ticket of manifest.tickets) {
			if (!issues.has(ticket.id)) {
				const created = api(base, { title: ticket.title, body: ticket.body });
				const issue = { key: ticket.id, id: created.id, number: created.number };
				state.issues.push(issue);
				save();
				issues.set(ticket.id, issue);
			}
			const issue = issues.get(ticket.id);
			if (!children.has(issue.id)) {
				api(`${base}/${manifest.parent}/sub_issues`, { sub_issue_id: issue.id });
				children.add(issue.id);
			}
		}
		for (const ticket of manifest.tickets) {
			if (!ticket.blockedBy?.length) continue;
			const endpoint = `${base}/${issues.get(ticket.id).number}/dependencies/blocked_by`;
			const blockers = new Set(api(endpoint).map((issue) => issue.id));
			for (const blocker of ticket.blockedBy) {
				const issue = issues.get(blocker);
				if (!blockers.has(issue.id)) api(endpoint, { issue_id: issue.id });
			}
		}
		console.log(
			JSON.stringify(
				{ repo: manifest.repo, parent: manifest.parent, tickets: state.issues },
				null,
				2
			)
		);
	} finally {
		unlinkSync(lock);
	}
}

try {
	main();
} catch (error) {
	console.error(`publish-tickets: ${error.message}`);
	process.exitCode = 1;
}
