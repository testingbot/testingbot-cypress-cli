'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { ciRepoMetadata } = require('../lib/utils/ci-env');
const { azureAnnotations, githubAnnotations, renderMarkdown } = require('../lib/utils/ci-summary');
const proxy = require('../lib/utils/proxy');
const Tunnel = require('../lib/utils/tunnel').default;
const { cli, fakeApi, project, run, tempDir } = require('../test-support/fake-api');

const SHA = 'a'.repeat(40);
const failedRun = run({ success: false, test: { sessionId: 'broken-1' } });
const readyRun = run({ status: 'READY', success: false, test: { sessionId: 'busy-1' } });

async function runCli(t, { args = [], env = {}, runs = [run()], routes = {}, ...options } = {}) {
	const api = await fakeApi(t, {
		'POST /v1/cypress': { id: 7 },
		'GET /v1/cypress/7': { runs, build_id: 12 },
		'POST /v1/cypress/7/stop_project': { success: true },
		...routes,
	});
	const p = project(t, options);
	const result = await cli(['run', '--cf', p.configFile, ...args], {
		cwd: p.dir,
		env: { TESTINGBOT_API_URL: api.url, ...env },
	});
	return { ...result, ...p, api, stops: api.count('POST /v1/cypress/7/stop_project') };
}

// --- --timeout and --fail-fast ---------------------------------------------

test('--timeout stops the project and exits 1', async (t) => {
	const { code, output, stops } = await runCli(t, { runs: [readyRun], args: ['--timeout', '0.05'] });
	assert.strictEqual(code, 1);
	assert.match(output, /did not finish within --timeout/);
	assert.strictEqual(stops, 1);
});

test('--timeout only takes a positive number', async (t) => {
	for (const value of ['0', '-1', 'soon']) {
		const { code, output, api } = await runCli(t, { args: [`--timeout=${value}`] });
		assert.strictEqual(code, 1);
		assert.match(output, /number of minutes above 0/);
		assert.strictEqual(api.requests.length, 0);
	}
});

test('--fail-fast stops the other runs at the first failure', async (t) => {
	const { code, output, stops } = await runCli(t, { runs: [failedRun, readyRun], args: ['--fail-fast'] });
	assert.strictEqual(code, 1);
	assert.match(output, /chrome latest WIN10 failed, stopping the other runs/);
	assert.strictEqual(stops, 1);
});

test('without --fail-fast the other runs finish', async (t) => {
	const { code, stops, api } = await runCli(t, {
		routes: { 'GET /v1/cypress/7': (_, n) => ({ runs: [failedRun, n < 2 ? readyRun : run()] }) },
	});
	assert.strictEqual(code, 1);
	assert.strictEqual(stops, 0);
	assert.strictEqual(api.count('GET /v1/cypress/7'), 2);
});

// --- --json ----------------------------------------------------------------

test('--json writes only the document to stdout', async (t) => {
	const { code, stdout, stderr } = await runCli(t, {
		args: ['--json'],
		runs: [run(), failedRun],
		env: { TESTINGBOT_CI: '1', GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: SHA },
	});
	assert.strictEqual(code, 1);
	const result = JSON.parse(stdout);
	assert.strictEqual(result.outcome, 'failed');
	assert.strictEqual(result.success, false);
	assert.strictEqual(result.projectId, 7);
	assert.strictEqual(result.url, 'https://testingbot.com/members/builds/12');
	assert.strictEqual(result.ci.commitSha, SHA);
	assert.deepStrictEqual(result.runs.map((r) => [r.sessionId, r.success]), [['session-1', true], ['broken-1', false]]);
	assert.match(stderr, /TestingBotSessionId=session-1/);
});

test('--json-file is written for passed runs and for errors before the upload', async (t) => {
	const ok = await runCli(t, { args: ['--json-file', 'out/result.json'] });
	assert.strictEqual(ok.code, 0, ok.output);
	assert.strictEqual(JSON.parse(fs.readFileSync(path.join(ok.dir, 'out/result.json'), 'utf8')).outcome, 'passed');

	const bad = await runCli(t, { args: ['--json-file', 'result.json'], browsers: [] });
	assert.strictEqual(bad.code, 1);
	const result = JSON.parse(fs.readFileSync(path.join(bad.dir, 'result.json'), 'utf8'));
	assert.strictEqual(result.outcome, 'error');
	assert.match(result.error, /at least one browser/);
});

test('--timeout is an error in the JSON, --fail-fast a failure', async (t) => {
	const [late, fast] = await Promise.all([
		runCli(t, { runs: [readyRun], args: ['--json', '--timeout', '0.05'] }),
		runCli(t, { runs: [failedRun, readyRun], args: ['--json', '--fail-fast'] }),
	]);
	assert.strictEqual(JSON.parse(late.stdout).outcome, 'error');
	assert.strictEqual(JSON.parse(late.stdout).runs[0].status, 'READY');
	assert.strictEqual(JSON.parse(fast.stdout).outcome, 'failed');
});

// --- CI --------------------------------------------------------------------

test('reads repository, branch, commit and pull request from the CI environment', (t) => {
	const event = path.join(tempDir(t), 'event.json');
	fs.writeFileSync(event, JSON.stringify({ pull_request: { number: 5, head: { sha: SHA } } }));
	const expected = { branch: 'feat', commitSha: SHA, pullRequestId: '5' };
	const cases = {
		// GITHUB_SHA is the merge commit on a pull request; the event has the real one.
		github: [
			{ GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: 'merge', GITHUB_HEAD_REF: 'feat', GITHUB_EVENT_PATH: event },
			{ ...expected, repoUrl: 'https://github.com/o/r', repoOwner: 'o', repoName: 'r' },
		],
		gitlab: [
			{ GITLAB_CI: 'true', CI_PROJECT_URL: 'https://gitlab.com/g/r', CI_COMMIT_SHA: SHA, CI_COMMIT_BRANCH: 'feat', CI_MERGE_REQUEST_IID: '5' },
			{ ...expected, repoUrl: 'https://gitlab.com/g/r' },
		],
		bitbucket: [
			{ BITBUCKET_BUILD_NUMBER: '1', BITBUCKET_GIT_HTTP_ORIGIN: 'http://bitbucket.org/o/r', BITBUCKET_COMMIT: SHA, BITBUCKET_BRANCH: 'feat', BITBUCKET_PR_ID: '5' },
			{ ...expected, repoUrl: 'https://bitbucket.org/o/r' },
		],
		circleci: [
			{ CIRCLECI: 'true', CIRCLE_REPOSITORY_URL: 'git@github.com:o/r.git', CIRCLE_SHA1: SHA, CIRCLE_BRANCH: 'feat', CIRCLE_PULL_REQUEST: 'https://github.com/o/r/pull/5' },
			{ ...expected, repoUrl: 'https://github.com/o/r', repoOwner: 'o', repoName: 'r', pullRequestUrl: 'https://github.com/o/r/pull/5' },
		],
		azure: [
			{
				TF_BUILD: 'True', BUILD_REPOSITORY_URI: 'https://user:token@github.com/o/r.git', BUILD_REPOSITORY_PROVIDER: 'GitHub',
				SYSTEM_PULLREQUEST_PULLREQUESTID: '99', SYSTEM_PULLREQUEST_PULLREQUESTNUMBER: '5',
				SYSTEM_PULLREQUEST_SOURCECOMMITID: SHA, SYSTEM_PULLREQUEST_SOURCEBRANCH: 'refs/heads/feat',
			},
			{ ...expected, repoUrl: 'https://github.com/o/r', repoOwner: 'o', repoName: 'r' },
		],
		none: [{}, {}],
	};
	for (const [name, [env, result]] of Object.entries(cases)) {
		assert.deepStrictEqual(ciRepoMetadata(env), result, name);
	}
});

test('GitHub Actions: job summary and an annotation per failed run', async (t) => {
	const summary = path.join(tempDir(t), 'summary.md');
	const env = { GITHUB_ACTIONS: 'true', GITHUB_STEP_SUMMARY: summary };
	const { code, stdout } = await runCli(t, { env, runs: [run(), failedRun] });
	assert.strictEqual(code, 1);
	const markdown = fs.readFileSync(summary, 'utf8');
	assert.match(markdown, /1 of 2 run\(s\) did not pass/);
	assert.match(markdown, /\| ✅ \| chrome latest WIN10 \|/);
	assert.match(markdown, /members\/tests\/broken-1/);
	assert.strictEqual(stdout.match(/^::error /gm).length, 1);
	assert.match(stdout, /^::error title=TestingBot%3A chrome latest WIN10::Cypress run failed%0Ahttps/m);

	fs.rmSync(summary);
	const off = await runCli(t, { env: { ...env, TESTINGBOT_CI_SUMMARY: '0' }, runs: [failedRun] });
	assert.ok(!fs.existsSync(summary));
	assert.doesNotMatch(off.stdout, /::error/);
});

test('summary text cannot break the table or add a workflow command', () => {
	const result = {
		outcome: 'error',
		success: false,
		error: 'a\n::warning::x',
		runs: [{ status: 'DONE', success: false, browserName: 'a|b', specs: ['x\ny|<img>.cy.js'] }],
	};
	const row = renderMarkdown(result).split('\n').find((line) => line.startsWith('| ❌'));
	assert.strictEqual(row, '| ❌ | a\\|b | x y\\|&lt;img>.cy.js | failed |');
	for (const line of [...githubAnnotations(result), ...azureAnnotations(result)]) {
		assert.doesNotMatch(line, /[\r\n]/);
	}
});

test('Azure Pipelines: the summary is attached to the build', async (t) => {
	const dir = tempDir(t);
	const { stdout } = await runCli(t, { env: { TF_BUILD: 'True', AGENT_TEMPDIRECTORY: dir }, runs: [failedRun] });
	const file = /##vso\[task\.uploadsummary\](.+)/.exec(stdout)[1].trim();
	assert.match(fs.readFileSync(file, 'utf8'), /1 of 1 run\(s\) did not pass/);
	assert.match(stdout, /##vso\[task\.logissue type=error\]TestingBot: chrome/);
});

const GITHUB_ENV = { GITHUB_ACTIONS: 'true', GITHUB_REPOSITORY: 'o/r', GITHUB_SHA: SHA, GITHUB_REF_NAME: 'feat/x' };
const CHECK_PATH = `/v1/builds/${encodeURIComponent('feat/x aaaaaaa')}/ci`;

test('--github-check links the build to the commit, and finishes it', async (t) => {
	const { code, output, api } = await runCli(t, {
		args: ['--github-check'],
		env: GITHUB_ENV,
		routes: { [`POST ${CHECK_PATH}`]: { success: true }, [`PUT ${CHECK_PATH}`]: { success: true } },
	});
	assert.strictEqual(code, 0, output);
	assert.deepStrictEqual(api.requests.map((r) => r.key), [
		`POST ${CHECK_PATH}`,
		'POST /v1/cypress',
		'GET /v1/cypress/7',
		`PUT ${CHECK_PATH}`,
	]);
	assert.deepStrictEqual(JSON.parse(api.requests[0].body), { repo: 'o/r', commit_sha: SHA, branch: 'feat/x' });
	assert.match(api.requests[1].body, /"build":"feat\/x aaaaaaa"/);
});

test('--github-check never fails the run, and is off by default', async (t) => {
	const refused = await runCli(t, { args: ['--github-check'], env: GITHUB_ENV });
	assert.strictEqual(refused.code, 0, refused.output);
	assert.match(refused.output, /Could not create the GitHub check: HTTP 404/);
	const outside = await runCli(t, { args: ['--github-check'] });
	assert.strictEqual(outside.code, 0);
	assert.match(outside.output, /no GitHub repository and commit found/);
	const off = await runCli(t, { env: GITHUB_ENV });
	assert.ok(off.api.requests.every((r) => !r.key.includes('/builds/')));
});

// --- proxy -----------------------------------------------------------------

/** An HTTP proxy that sends every plain request to `target`. */
async function proxyServer(t, target) {
	const seen = [];
	const server = http.createServer((req, res) => {
		seen.push({ url: req.url, auth: req.headers['proxy-authorization'] });
		const { pathname } = new URL(req.url);
		const upstream = http.request(target + pathname, { method: req.method, headers: req.headers }, (answer) => {
			res.writeHead(answer.statusCode, answer.headers);
			answer.pipe(res);
		});
		req.pipe(upstream);
	});
	server.on('connect', (req, socket) => {
		seen.push({ connect: req.url });
		socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => {
		server.closeAllConnections();
		server.close();
	});
	return { host: `127.0.0.1:${server.address().port}`, seen };
}

test('requests go through --proxy, or the proxy from the environment', async (t) => {
	const api = await fakeApi(t, { 'POST /v1/cypress': { id: 7 }, 'GET /v1/cypress/7': { runs: [run()] } });
	const server = await proxyServer(t, api.url);
	const { configFile } = project(t);
	const url = `http://user:p%40ss@${server.host}`;
	for (const [args, env] of [[['--proxy', url], {}], [[], { HTTP_PROXY: url }]]) {
		server.seen.length = 0;
		// A name that does not exist: only the proxy can reach it.
		const result = await cli(['run', '--cf', configFile, ...args], {
			env: { TESTINGBOT_API_URL: 'http://api.testingbot.invalid', ...env },
		});
		assert.strictEqual(result.code, 0, result.output);
		assert.deepStrictEqual(server.seen.map((r) => new URL(r.url).pathname), ['/v1/cypress', '/v1/cypress/7']);
		assert.strictEqual(server.seen[0].auth, `Basic ${Buffer.from('user:p@ss').toString('base64')}`);
	}
});

test('https goes through the proxy with CONNECT, unless NO_PROXY excludes it', async (t) => {
	const server = await proxyServer(t);
	const { configFile } = project(t);
	const env = { TESTINGBOT_API_URL: 'https://api.testingbot.invalid', HTTPS_PROXY: `http://${server.host}` };
	await cli(['doctor', '--cf', configFile], { env });
	assert.deepStrictEqual(server.seen, [{ connect: 'api.testingbot.invalid:443' }]);
	await cli(['doctor', '--cf', configFile], { env: { ...env, NO_PROXY: '.testingbot.invalid' } });
	assert.strictEqual(server.seen.length, 1);
});

test('a proxy that is not http(s) is refused', async (t) => {
	const { code, output } = await runCli(t, { args: ['--proxy', 'socks5://localhost:1'] });
	assert.strictEqual(code, 1);
	assert.match(output, /only http:\/\/ and https:\/\/ proxies/);
});

test('the tunnel gets the proxy too', (t) => {
	proxy.installProxy({ proxy: 'http://user:p%40ss@corp:3128', env: {} });
	t.after(() => proxy.uninstallProxy());
	assert.deepStrictEqual(new Tunnel({ auth: {} }).proxyOptions(), {
		proxy: 'corp:3128',
		'proxy-userpwd': 'user:p@ss',
	});
	proxy.uninstallProxy();
	assert.deepStrictEqual(new Tunnel({ auth: {} }).proxyOptions(), {});
});

// --- doctor ----------------------------------------------------------------

test('doctor passes a working setup and starts nothing', async (t) => {
	const api = await fakeApi(t, { 'GET /v1/user': { plan: 'Team', max_concurrent: 5 } });
	const { configFile } = project(t, { files: { 'cypress.config.js': '' } });
	const { code, stdout } = await cli(['doctor', '--cf', configFile], { env: { TESTINGBOT_API_URL: api.url } });
	assert.strictEqual(code, 0, stdout);
	assert.match(stdout, /logged in, plan Team, 5 parallel tests/);
	assert.deepStrictEqual(api.requests.map((r) => r.key), ['GET /v1/user']);
	assert.doesNotMatch(stdout, /the-secret|the-key/);
});

test('doctor names each problem and exits 1', async (t) => {
	const api = await fakeApi(t, { 'GET /v1/user': { status: 401, raw: '{"error":"no"}' } });
	const { configFile } = project(t, { run_settings: { start_tunnel: true } });
	const { code, stdout } = await cli(['doctor', '--cf', configFile], {
		env: { TESTINGBOT_API_URL: api.url, PATH: '', Path: '' },
	});
	assert.strictEqual(code, 1);
	assert.match(stdout, /no cypress\.config/);
	assert.match(stdout, /Java: not found/);
	assert.match(stdout, /key or secret is not correct/);

	const missing = await cli(['doctor'], { cwd: tempDir(t) });
	assert.strictEqual(missing.code, 1);
	assert.match(missing.stdout, /testingbot-cypress init/);
});
