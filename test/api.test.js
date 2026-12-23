'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { apiRequest } = require('../lib/utils/api');
const { HANG, cli, fakeApi, project, run } = require('../test-support/fake-api');

const config = { auth: { key: 'the-key', secret: 'the-secret' } };
const get = (path = '/x', extra = {}) => apiRequest(config, { method: 'GET', path, ...extra });

const pointAt = (t, url) => {
	process.env.TESTINGBOT_API_URL = url;
	t.after(() => delete process.env.TESTINGBOT_API_URL);
};

test('sends the credentials and returns the parsed body', async (t) => {
	const api = await fakeApi(t, { 'GET /v1/x': { id: 7 } });
	pointAt(t, api.url);
	assert.deepStrictEqual(await get(), { id: 7 });
	const { authorization, 'user-agent': agent } = api.requests[0].headers;
	assert.strictEqual(authorization, `Basic ${Buffer.from('the-key:the-secret').toString('base64')}`);
	assert.match(agent, /^TB-Cypress-CLI/);
});

test('HTTP errors carry the status and the message of the API', async (t) => {
	const api = await fakeApi(t, {
		'GET /v1/x': { status: 401, raw: '{"error":"401 Unauthorized"}' },
		'GET /v1/html': { status: 502, raw: '<html>Bad Gateway</html>' },
	});
	pointAt(t, api.url);
	await assert.rejects(get(), { name: 'ApiError', status: 401, message: 'HTTP 401: 401 Unauthorized' });
	await assert.rejects(get('/html'), { name: 'ApiError', status: 502, message: 'HTTP 502' });
});

test('a 200 that is not JSON rejects', async (t) => {
	const api = await fakeApi(t, { 'GET /v1/x': { status: 200, raw: '<html>maintenance</html>' } });
	pointAt(t, api.url);
	await assert.rejects(get(), /not valid JSON/);
});

test('an API that never answers times out', async (t) => {
	const api = await fakeApi(t, { 'GET /v1/x': () => HANG });
	pointAt(t, api.url);
	await assert.rejects(get('/x', { timeoutMs: 200 }), /no response within/);
});

test('a refused connection rejects with a readable message', async (t) => {
	pointAt(t, 'http://127.0.0.1:1');
	await assert.rejects(get(), (err) => err.name === 'ApiError' && err.status === undefined && err.message.length > 0);
});

test('the CLI uploads a project, waits for it and exits 0', async (t) => {
	const api = await fakeApi(t, {
		'POST /v1/cypress': { id: 7 },
		'GET /v1/cypress/7': { runs: [run()] },
	});
	const { configFile } = project(t);
	const result = await cli(['run', '--cf', configFile], { env: { TESTINGBOT_API_URL: api.url, TESTINGBOT_CI: '1' } });
	assert.strictEqual(result.code, 0, result.output);
	assert.match(result.stdout, /TestingBotSessionId=session-1/);
	const upload = api.requests[0];
	assert.match(upload.headers['content-type'], /^multipart\/form-data/);
	assert.ok(Number(upload.headers['content-length']) > 0);
	assert.match(upload.body, /name="file"; filename="upload\.zip"/);
	assert.match(upload.body, /name="capabilities"\r\n\r\n\[\{"browserName":"chrome"/);
	assert.match(upload.body, /cypress\/e2e\/a\.cy\.js/);
});

test('one HTML error page while polling does not end the run', async (t) => {
	const api = await fakeApi(t, {
		'POST /v1/cypress': { id: 7 },
		'GET /v1/cypress/7': (_, n) => (n === 1 ? { status: 502, raw: '<html>Bad Gateway</html>' } : { runs: [run()] }),
	});
	const { configFile } = project(t);
	const result = await cli(['run', '--cf', configFile], { env: { TESTINGBOT_API_URL: api.url } });
	assert.strictEqual(result.code, 0, result.output);
	assert.strictEqual(api.count('GET /v1/cypress/7'), 2);
});

test('a refused upload shows the reason and exits 1', async (t) => {
	const api = await fakeApi(t, { 'POST /v1/cypress': { status: 401, raw: '{"error":"401 Unauthorized"}' } });
	const { configFile } = project(t);
	const result = await cli(['run', '--cf', configFile], { env: { TESTINGBOT_API_URL: api.url } });
	assert.strictEqual(result.code, 1);
	assert.match(result.output, /HTTP 401: 401 Unauthorized/);
});
