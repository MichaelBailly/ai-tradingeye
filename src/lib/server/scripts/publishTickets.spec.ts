import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const directories: string[] = [];
afterEach(() => {
	for (const directory of directories.splice(0))
		rmSync(directory, { recursive: true, force: true });
});

function setup(manifest: unknown) {
	const directory = mkdtempSync(join(tmpdir(), 'publish-tickets-'));
	directories.push(directory);
	const file = join(directory, 'tickets.json');
	const remote = join(directory, 'remote.json');
	writeFileSync(file, JSON.stringify(manifest));
	writeFileSync(remote, JSON.stringify({ issues: [], children: [], dependencies: [] }));
	writeFileSync(
		join(directory, 'gh'),
		`#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';
const file = process.env.FAKE_REMOTE;
const state = JSON.parse(readFileSync(file, 'utf8'));
const args = process.argv.slice(2);
const endpoint = args[1];
const post = args.includes('POST');
const payload = post ? JSON.parse(readFileSync(0, 'utf8')) : null;
let response;
if (endpoint === 'repos/owner/repo/issues/10' && !post) response = { id: 1000, number: 10 };
else if (endpoint === 'repos/owner/repo/issues' && post) {
 response = { id: 5000 + state.issues.length, number: 20 + state.issues.length, ...payload };
 state.issues.push(response);
} else if (endpoint === 'repos/owner/repo/issues/10/sub_issues') {
 if (post) state.children.push(payload.sub_issue_id);
 response = state.children.map(id => ({ id }));
} else if (endpoint.includes('/dependencies/blocked_by')) {
 if (post && state.failDependency) {
  state.failDependency = false;
  writeFileSync(file, JSON.stringify(state));
  process.stderr.write('simulated GitHub failure');
  process.exit(1);
 }
 if (post) state.dependencies.push({ endpoint, ...payload });
 response = state.dependencies.filter(edge => edge.endpoint === endpoint).map(edge => ({ id: edge.issue_id }));
} else { process.stderr.write('Unexpected API request: ' + JSON.stringify(args)); process.exit(1); }
writeFileSync(file, JSON.stringify(state));
process.stdout.write(JSON.stringify(post ? response : [response]));
`,
		{ mode: 0o755 }
	);
	return {
		file,
		remote,
		run: (...args: string[]) =>
			spawnSync(process.execPath, [resolve('scripts/publish-tickets.mjs'), file, ...args], {
				encoding: 'utf8',
				env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, FAKE_REMOTE: remote }
			}),
		readRemote: () =>
			JSON.parse(readFileSync(remote, 'utf8')) as {
				issues: { id: number; number: number; title: string; body: string }[];
				children: number[];
				dependencies: { endpoint: string; issue_id: number }[];
			}
	};
}

const manifest = {
	repo: 'owner/repo',
	parent: 10,
	tickets: [
		{
			id: 'ui',
			title: 'Build UI',
			body: 'Use `data`\n\nNo shell expansion: $(touch nope)',
			blockedBy: ['api']
		},
		{ id: 'api', title: 'Build API', body: 'API details' }
	]
};

it('publishes sub-issues and resolves forward blockers to GitHub database IDs', () => {
	const fixture = setup(manifest);
	const result = fixture.run();
	expect(result.stderr).toBe('');
	expect(result.status).toBe(0);
	expect(fixture.readRemote()).toEqual({
		issues: [
			{ id: 5000, number: 20, title: 'Build UI', body: manifest.tickets[0].body },
			{ id: 5001, number: 21, title: 'Build API', body: 'API details' }
		],
		children: [5000, 5001],
		dependencies: [
			{ endpoint: 'repos/owner/repo/issues/20/dependencies/blocked_by', issue_id: 5001 }
		]
	});
});

it.each([
	{ ...manifest, repo: '../repo' },
	{ ...manifest, parent: 0 },
	{ ...manifest, tickets: [manifest.tickets[0]] },
	{ ...manifest, tickets: [manifest.tickets[0], manifest.tickets[0]] },
	{ ...manifest, tickets: [manifest.tickets[0], { ...manifest.tickets[1], blockedBy: ['ui'] }] },
	{ ...manifest, tickets: [{ ...manifest.tickets[0], blockedBy: ['ui'] }] },
	{ ...manifest, tickets: [{ ...manifest.tickets[1], blocked_by: ['ui'] }] }
])('rejects invalid manifests before creating any issues (%j)', (invalid) => {
	const fixture = setup(invalid);
	const result = fixture.run();
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('Invalid manifest');
	expect(fixture.readRemote().issues).toEqual([]);
});

it('resumes a failed dependency link and makes completed runs safe to repeat', () => {
	const fixture = setup(manifest);
	writeFileSync(fixture.remote, JSON.stringify({ ...fixture.readRemote(), failDependency: true }));
	const failed = fixture.run();
	expect(failed.status).toBe(1);
	expect(failed.stderr).toContain('simulated GitHub failure');
	expect(fixture.run().status).toBe(0);
	expect(fixture.run().status).toBe(0);
	expect(fixture.readRemote().issues).toHaveLength(2);
	expect(fixture.readRemote().children).toEqual([5000, 5001]);
	expect(fixture.readRemote().dependencies).toEqual([
		{ endpoint: 'repos/owner/repo/issues/20/dependencies/blocked_by', issue_id: 5001 }
	]);
});

it('previews a YAML manifest without GitHub access or creating progress files', () => {
	const fixture = setup(manifest);
	writeFileSync(
		fixture.file,
		`repo: owner/repo
parent: 10
tickets:
  - id: api
    title: Build API
    body: |
      Preserve Markdown.
      Second line.
`
	);
	const result = fixture.run('--dry-run');
	expect(result.status).toBe(0);
	expect(JSON.parse(result.stdout)).toMatchObject({
		tickets: [{ body: 'Preserve Markdown.\nSecond line.\n' }]
	});
	expect(fixture.readRemote().issues).toEqual([]);
	expect(() => readFileSync(`${fixture.file}.published.json`)).toThrow();
});

it('refuses to reuse progress for a changed manifest', () => {
	const fixture = setup(manifest);
	expect(fixture.run().status).toBe(0);
	writeFileSync(fixture.file, JSON.stringify({ ...manifest, parent: 11 }));
	const result = fixture.run();
	expect(result.status).toBe(1);
	expect(result.stderr).toContain('State does not match manifest');
	expect(fixture.readRemote().issues).toHaveLength(2);
});
