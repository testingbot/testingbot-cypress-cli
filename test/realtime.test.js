'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { Server } = require('socket.io');
const { cli, fakeApi, project, run } = require('../test-support/fake-api');

/** A realtime server that sends one line to whoever joins with `key`. */
async function realtimeServer(t, key, { dropFirst = false } = {}) {
	const joins = [];
	const server = http.createServer();
	const io = new Server(server);
	io.on('connection', (socket) => {
		socket.on('join', (room) => {
			joins.push(room);
			if (dropFirst && joins.length === 1) return socket.conn.close();
			if (room === key) socket.emit('cypress_data', JSON.stringify({ id: 1, payload: 'live output' }));
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => io.close());
	return { joins, url: `http://127.0.0.1:${server.address().port}` };
}

// The run stays busy until the server has been joined often enough.
async function runWith(t, realtime, key, joinsNeeded = 1) {
	const api = await fakeApi(t, {
		'POST /v1/cypress': { id: 7, update_server: realtime.url, update_key: key },
		'GET /v1/cypress/7': (_, n) => ({
			runs: [run(realtime.joins.length >= joinsNeeded && n > 1 ? {} : { status: 'READY', success: false })],
			build_id: 12,
		}),
		'POST /v1/cypress/7/stop_project': { success: true },
	});
	const p = project(t, { run_settings: { realTimeLogs: true } });
	return cli(['run', '--cf', p.configFile, '--timeout', '0.4'], {
		cwd: p.dir,
		env: { TESTINGBOT_API_URL: api.url },
	});
}

test('joins the live output with the key from the API', async (t) => {
	const realtime = await realtimeServer(t, 'cypress_7.signature');
	const { code, output } = await runWith(t, realtime, 'cypress_7.signature');
	assert.strictEqual(code, 0, output);
	assert.deepStrictEqual(realtime.joins, ['cypress_7.signature']);
	assert.match(output, /live output/);
});

test('joins again after the connection drops', async (t) => {
	const realtime = await realtimeServer(t, 'cypress_7.signature', { dropFirst: true });
	const { code, output } = await runWith(t, realtime, 'cypress_7.signature', 2);
	assert.strictEqual(code, 0, output);
	assert.deepStrictEqual(realtime.joins, ['cypress_7.signature', 'cypress_7.signature']);
	assert.match(output, /live output/);
});

test('still joins by project id when the API sends no key', async (t) => {
	const realtime = await realtimeServer(t, 'cypress_7');
	const { code, output } = await runWith(t, realtime, undefined);
	assert.strictEqual(code, 0, output);
	assert.deepStrictEqual(realtime.joins, ['cypress_7']);
});
