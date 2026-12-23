'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const Poller = require('../lib/utils/poller').default;
const { ApiError } = require('../lib/utils/api');
const { cli, fakeApi, project, run, tempDir } = require('../test-support/fake-api');

const spinner = () => ({ succeed() {}, fail() {} });
const poller = (answers, limits, interval = 1) => {
	const instance = new Poller({ auth: {} }, { onReady() {} }, interval, limits);
	let n = 0;
	instance.getApiResponse = async () => {
		n += 1;
		const answer = typeof answers === 'function' ? answers(n) : answers[Math.min(n, answers.length) - 1];
		if (answer instanceof Error) throw answer;
		return answer;
	};
	return { check: () => instance.check(1, spinner()), polls: () => n };
};
const ready = (id) => run({ status: 'READY', success: false, test: { sessionId: id } });
const waiting = run({ status: 'WAITING', success: false, test: undefined });

/** Runs the CLI against an API where the project finishes at once. */
async function finishedRun(t, { args = [], routes = {}, env = {}, runs = [run()], ...options } = {}) {
	const api = await fakeApi(t, {
		'POST /v1/cypress': { id: 7 },
		'GET /v1/cypress/7': { runs },
		...routes,
	});
	const p = project(t, options);
	const result = await cli(['run', '--cf', p.configFile, ...args], {
		cwd: p.dir,
		env: { TESTINGBOT_API_URL: api.url, ...env },
	});
	return { ...result, ...p, api, upload: api.requests[0]?.body };
}

// --- waiting ---------------------------------------------------------------

test('a queued run does not end a project that is still working', async () => {
	// 250 polls is past the old limit of 180 for a project with a waiting run.
	const { check, polls } = poller((n) => ({
		runs: n < 250 ? [ready('a'), waiting] : [run(), run()],
	}));
	assert.strictEqual((await check()).success, true);
	assert.strictEqual(polls(), 250);
});

test('a running project is not stopped after the old 900 polls', async () => {
	const { check } = poller((n) => ({ runs: [n < 950 ? ready('a') : run()] }), undefined, 0);
	assert.strictEqual((await check()).success, true);
});

test('the default limits are above those of the server', async (t) => {
	// Server: 6 hours in the queue, 3500 seconds per session.
	for (const [state, minutes, message] of [
		[waiting, 6 * 60, /no parallel slot/],
		[ready('a'), 3500 / 60, /still running after 65 minutes/],
	]) {
		let now = 0;
		const clock = t.mock.method(Date, 'now', () => now);
		const { check, polls } = poller((n) => {
			// First poll at 0, then just under the server's limit, then well over.
			now = [0, minutes, minutes, minutes + 30][Math.min(n, 4) - 1] * 60000;
			return { runs: [state] };
		});
		await assert.rejects(check(), message);
		assert.strictEqual(polls(), 4);
		clock.mock.restore();
	}
});

test('the time limit is per run, not for the project', async (t) => {
	let now = 0;
	t.mock.method(Date, 'now', () => now);
	// Three runs of 50 minutes, one after the other: 150 minutes in total.
	const { check } = poller((n) => {
		now = n * 50 * 60000;
		return { runs: [1, 2, 3].map((i) => (n > i ? run() : n === i ? ready(`s${i}`) : waiting)) };
	});
	assert.strictEqual((await check()).success, true);
});

test('bad credentials while polling fail at once, an outage is waited out', async () => {
	const denied = poller([new ApiError('HTTP 401', 401)]);
	await assert.rejects(denied.check(), /TestingBot API error: HTTP 401/);
	assert.strictEqual(denied.polls(), 1);

	const outage = poller((n) => (n <= 20 ? new ApiError('HTTP 503', 503) : { runs: [run()] }));
	assert.strictEqual((await outage.check()).success, true);
});

// --- options and config ----------------------------------------------------

const sentSettings = (upload) => JSON.parse(/name="settings"\r\n\r\n(\{.*?\})\r\n/.exec(upload)[1]);
const sentCapabilities = (upload) => JSON.parse(/name="capabilities"\r\n\r\n(\[.*?\])\r\n--/s.exec(upload)[1]);

for (const [name, config, args, expected] of [
	['the config file', { parallel: 5 }, [], 5],
	['the flag, over the config file', { parallel: 5 }, ['--parallel', '3'], 3],
	['the default', {}, [], 1],
]) {
	test(`parallel comes from ${name}`, async (t) => {
		const { upload, code, output } = await finishedRun(t, { run_settings: config, args });
		assert.strictEqual(code, 0, output);
		assert.strictEqual(sentSettings(upload).parallel, expected);
	});
}

test('--no-headless overrides headless in the config file', async (t) => {
	const on = await finishedRun(t, { run_settings: { headless: true } });
	assert.strictEqual(sentCapabilities(on.upload)[0].headless, true);
	const off = await finishedRun(t, { run_settings: { headless: true }, args: ['--no-headless'] });
	assert.strictEqual(sentCapabilities(off.upload)[0].headless, undefined);
});

test('auth can come from the environment alone, and local_ports can be left out', async (t) => {
	const { code, output, api } = await finishedRun(t, {
		auth: undefined,
		run_settings: { local_ports: undefined },
		env: { TESTINGBOT_KEY: 'env-key', TESTINGBOT_SECRET: 'env-secret' },
	});
	assert.strictEqual(code, 0, output);
	assert.strictEqual(
		api.requests[0].headers.authorization,
		`Basic ${Buffer.from('env-key:env-secret').toString('base64')}`,
	);
});

test('an incomplete config lists what is missing', async (t) => {
	const { code, output, api } = await finishedRun(t, { auth: undefined, browsers: undefined });
	assert.strictEqual(code, 1);
	assert.match(output, /valid TestingBot key/);
	assert.match(output, /valid TestingBot secret/);
	assert.match(output, /at least one browser/);
	assert.doesNotMatch(output, /Cannot read properties/);
	assert.strictEqual(api.requests.length, 0);
});

// --- init ------------------------------------------------------------------

test('init creates a config, and only overwrites one with --force', async (t) => {
	const cwd = tempDir(t);
	const file = path.join(cwd, 'testingbot.json');
	assert.strictEqual((await cli(['init'], { cwd })).code, 0);
	assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).auth);

	fs.writeFileSync(file, '{"auth":{"key":"mine"}}');
	const again = await cli(['init'], { cwd });
	assert.strictEqual(again.code, 1);
	assert.match(again.output, /already exists/);
	assert.match(fs.readFileSync(file, 'utf8'), /mine/);

	assert.strictEqual((await cli(['init', '--force'], { cwd })).code, 0);
	assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /mine/);
});

test('init in a directory that does not exist exits 1', async (t) => {
	const result = await cli(['init', '-p', path.join(tempDir(t), 'missing')]);
	assert.strictEqual(result.code, 1);
	assert.match(result.output, /does not exist/);
});

// --- upload ----------------------------------------------------------------

test('the archive has the project, without credentials, .git and old recordings', async (t) => {
	const wanted = [
		'cypress/e2e/a.cy.js', 'cypress.config.ts', 'src/App.vue', 'src/app.css', 'src/icon.svg',
		'src/util.mts', 'src/UPPER.CSS', 'cypress/fixtures/clip.mp4', '.env',
	];
	const unwanted = [
		'testingbot.json', 'sub/testingbot.json', '.git/hooks/x.json', 'sub/.git/y.json',
		'cypress/videos/old.mp4', 'cypress/screenshots/a/old.png', 'node_modules/m/index.js', 'package.json',
	];
	const { upload, code, output } = await finishedRun(t, {
		files: Object.fromEntries([...wanted, ...unwanted].map((f) => [f, 'x'])),
	});
	assert.strictEqual(code, 0, output);
	for (const file of wanted) assert.ok(upload.includes(file), `${file} is missing`);
	for (const file of unwanted) assert.ok(!upload.includes(file), `${file} was uploaded`);
});

test('a config file with another name inside the project stays out of the archive', async (t) => {
	const api = await fakeApi(t, { 'POST /v1/cypress': { id: 7 }, 'GET /v1/cypress/7': { runs: [run()] } });
	const { projectDir, config } = project(t, { files: { 'other.json': 'x' } });
	const name = 'tb (ci) [1].json';
	fs.writeFileSync(path.join(projectDir, name), JSON.stringify(config));
	const result = await cli(['run', '--cf', name], { cwd: projectDir, env: { TESTINGBOT_API_URL: api.url } });
	assert.strictEqual(result.code, 0, result.output);
	assert.ok(api.requests[0].body.includes('other.json'));
	assert.ok(!api.requests[0].body.includes(name));
});

// --- reports ---------------------------------------------------------------

const report = {
	results: [
		{
			title: '',
			tests: [],
			suites: [
				{
					title: 'Cart',
					tests: [
						{ fullTitle: 'Cart adds', pass: true, duration: 1500, err: {} },
						{ fullTitle: 'Cart removes', fail: true, duration: 500, err: { message: 'expected <1> & "0"\u001b[0m' } },
						{ fullTitle: 'Cart later', pending: true, duration: 0, err: {} },
					],
					suites: [{ title: 'nested', tests: [{ fullTitle: 'Cart nested works', pass: true, duration: 10, err: {} }] }],
				},
			],
		},
	],
};
const JUNIT = ['-r', 'junit', '-o', 'mochaFile=out.xml'];
const count = (text, pattern) => (text.match(pattern) || []).length;

// The API returns an object; older versions returned a string.
for (const [name, value] of [['an object', report], ['a string', JSON.stringify(report)]]) {
	test(`junit report from ${name}`, async (t) => {
		const { dir, output } = await finishedRun(t, {
			args: JUNIT,
			routes: { 'GET /v1/cypress/7/report': { success: true, report: value } },
		});
		assert.ok(fs.existsSync(path.join(dir, 'out.xml')), output);
		const xml = fs.readFileSync(path.join(dir, 'out.xml'), 'utf8');
		assert.match(xml, /<testsuites name="Cypress Tests" tests="4" failures="1" skipped="1"/);
		assert.match(xml, /<testsuite name="Cart" [^>]*tests="3" failures="1" skipped="1" time="2"/);
		assert.match(xml, /<testsuite name="Cart nested" [^>]*tests="1" failures="0"/);
		assert.strictEqual(count(xml, /<failure /g), 1);
		assert.strictEqual(count(xml, /<skipped/g), 1);
		assert.ok(!xml.includes('\u001b'), 'control characters are not valid XML');
		// A real XML parser, where the machine has one.
		const lint = spawnSync('xmllint', ['--noout', path.join(dir, 'out.xml')], { encoding: 'utf8' });
		if (!lint.error) assert.strictEqual(lint.status, 0, lint.stderr);
	});
}

test('json report', async (t) => {
	const { dir, code } = await finishedRun(t, {
		args: ['-r', 'json'],
		routes: { 'GET /v1/cypress/7/report': { success: true, report } },
	});
	assert.strictEqual(code, 0);
	assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(dir, 'results.json'), 'utf8')), report);
});

test('without test-level results the junit report lists the runs', async (t) => {
	const { dir, code, output } = await finishedRun(t, {
		args: JUNIT,
		runs: [run(), run({ success: false, test: { sessionId: 'broken-1' } })],
		routes: { 'GET /v1/cypress/7/report': { success: true, report: { stats: {}, results: [] } } },
	});
	assert.strictEqual(code, 1);
	assert.match(output, /no test-level results/);
	const xml = fs.readFileSync(path.join(dir, 'out.xml'), 'utf8');
	assert.match(xml, /tests="2" failures="1"/);
	assert.match(xml, /broken-1/);
});

test('a report that cannot be fetched does not fail a passing run', async (t) => {
	const { code, output } = await finishedRun(t, {
		args: JUNIT,
		routes: { 'GET /v1/cypress/7/report': { status: 500, raw: '{"error":"oops"}' } },
	});
	assert.strictEqual(code, 0, output);
	assert.match(output, /Could not save the junit report: HTTP 500: oops/);
	assert.doesNotMatch(output, /fatal error/);
});
