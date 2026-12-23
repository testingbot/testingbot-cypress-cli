'use strict';
// Runs against the compiled lib/ (npm test builds first).
const test = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

// Send the uploader's requests to a local server instead of the API.
let apiUrl;
const requestPath = require.resolve('request');
const realRequest = require(requestPath);
require.cache[requestPath].exports = (options, cb) => realRequest({ ...options, uri: apiUrl }, cb);

const Archiver = require('../lib/utils/archiver').default;
const Uploader = require('../lib/utils/uploader').default;

const tempDir = (t) => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tb-cypress-test-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	return dir;
};

const project = (t, name) => {
	const dir = tempDir(t);
	fs.writeFileSync(path.join(dir, `${name}.cy.js`), `// ${name}`);
	return {
		auth: { key: 'k', secret: 's' },
		browsers: [],
		run_settings: { cypress_project_dir: dir, local_ports: [] },
	};
};

test('concurrent runs each archive and upload their own project', async (t) => {
	const bodies = [];
	const server = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (c) => chunks.push(c));
		req.on('end', () => {
			bodies.push(Buffer.concat(chunks).toString('latin1'));
			res.end(JSON.stringify({ id: bodies.length }));
		});
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(() => server.close());
	apiUrl = `http://127.0.0.1:${server.address().port}/`;

	const configs = [project(t, 'first'), project(t, 'second')];
	const zips = await Promise.all(configs.map((c) => new Archiver(c).start()));
	assert.notStrictEqual(zips[0], zips[1]);

	await Promise.all(configs.map((c, i) => new Uploader(c).start(zips[i])));

	assert.strictEqual(bodies.length, 2);
	for (const body of bodies) {
		assert.match(body, /filename="upload\.zip"/);
		assert.notStrictEqual(body.includes('first.cy.js'), body.includes('second.cy.js'));
	}
	assert.ok(bodies.some((b) => b.includes('first.cy.js')));
	assert.ok(bodies.some((b) => b.includes('second.cy.js')));
	for (const zip of zips) assert.strictEqual(fs.existsSync(zip), false);
});

test('a run that exits before the upload leaves no archive behind', (t) => {
	const tmp = tempDir(t);
	const script = `
		const Archiver = require(${JSON.stringify(require.resolve('../lib/utils/archiver'))}).default;
		new Archiver(${JSON.stringify(project(t, 'interrupted'))}).start().then((zip) => {
			console.log(require('fs').existsSync(zip) ? zip : 'missing');
			process.exit(1);
		});`;
	const run = spawnSync(process.execPath, ['-e', script], {
		encoding: 'utf8',
		env: { ...process.env, TMPDIR: tmp, TEMP: tmp, TMP: tmp },
	});
	assert.strictEqual(run.status, 1, run.stderr);
	assert.strictEqual(path.dirname(run.stdout.trim()), tmp);
	assert.deepStrictEqual(fs.readdirSync(tmp), []);
});

test('an archive that cannot be written rejects', async (t) => {
	const config = project(t, 'unwritable');
	t.mock.method(os, 'tmpdir', () => path.join(config.run_settings.cypress_project_dir, 'missing'));
	await assert.rejects(new Archiver(config).start(), /ENOENT/);
});
