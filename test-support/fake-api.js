'use strict';
// A local stand-in for the TestingBot API, and a way to run the real CLI
// against it. Lives outside test/ so `node --test` does not run it as a test.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const CLI = path.join(__dirname, '..', 'lib', 'index.js');

/**
 * `routes` maps "METHOD /path" to a body, or to (request, n) => body, where n
 * counts the calls to that route from 1. A body is JSON, or
 * { status, raw } for anything else; HANG never answers.
 */
const HANG = Symbol('hang');
async function fakeApi(t, routes) {
	const requests = [];
	const counts = new Map();
	const handlers = Object.entries(routes).map(([route, answer]) => ({
		route,
		respond: typeof answer === 'function' ? answer : () => answer,
	}));
	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (c) => chunks.push(c));
		req.on('end', () => {
			const key = `${req.method} ${req.url}`;
			const request = { key, headers: req.headers, body: Buffer.concat(chunks).toString('latin1') };
			requests.push(request);
			counts.set(key, (counts.get(key) || 0) + 1);
			let answer;
			for (const handler of handlers) {
				if (handler.route === key) answer = handler.respond(request, counts.get(key));
			}
			if (answer === HANG) return;
			if (answer === undefined) answer = { status: 404, raw: '{"error":"Nothing found"}' };
			if (answer.raw !== undefined) {
				res.statusCode = answer.status || 200;
				return res.end(answer.raw);
			}
			res.end(JSON.stringify(answer));
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	return {
		url: `http://127.0.0.1:${server.address().port}`,
		requests,
		count: (key) => counts.get(key) || 0,
	};
}

function tempDir(t) {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-cypress-test-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
}

/** A Cypress project plus a testingbot.json next to it. */
function project(t, { run_settings, files = {}, ...overrides } = {}) {
	const dir = tempDir(t);
	const projectDir = path.join(dir, 'project');
	for (const [name, content] of Object.entries({ 'cypress/e2e/a.cy.js': '// a', ...files })) {
		const file = path.join(projectDir, name);
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, content);
	}
	const config = {
		auth: { key: 'the-key', secret: 'the-secret' },
		browsers: [{ browserName: 'chrome', platform: 'WIN10', version: 'latest' }],
		run_settings: {
			cypress_project_dir: projectDir,
			start_tunnel: false,
			local_ports: [],
			realTimeLogs: false,
			...run_settings,
		},
		...overrides,
	};
	const configFile = path.join(dir, 'testingbot.json');
	fs.writeFileSync(configFile, JSON.stringify(config));
	return { dir, projectDir, configFile, config };
}

/** Runs the compiled CLI; resolves with its exit code and output. */
function cli(args, { cwd, env = {}, timeoutMs = 30000 } = {}) {
	return new Promise((resolve) => {
		const inherited = { ...process.env };
		// Keep the machine's own settings (and the CI running these tests) out.
		for (const name of Object.keys(inherited)) {
			if (/^(TESTINGBOT_|GITHUB_|TF_BUILD|CI$|NODE_TEST)|_proxy$/i.test(name)) delete inherited[name];
		}
		const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...inherited, ...env } });
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (d) => (stdout += d));
		child.stderr.on('data', (d) => (stderr += d));
		const timer = setTimeout(() => {
			stderr += '\n[killed by the test: still running]';
			child.kill('SIGKILL');
		}, timeoutMs);
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({ code, stdout, stderr, output: stdout + stderr });
		});
	});
}

const run = (overrides = {}) => ({
	status: 'DONE',
	success: true,
	capabilities: { browserName: 'chrome', version: 'latest', platform: 'WIN10' },
	test: { sessionId: 'session-1', environment: { name: 'Chrome 150', os: 'Windows 10', version: '150' } },
	...overrides,
});

module.exports = { HANG, cli, fakeApi, project, run, tempDir };
