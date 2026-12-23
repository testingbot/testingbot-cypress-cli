import fs from 'fs';
import log from './../log';
import path from 'path';
import config from './../templates/config';

const fsPromises = fs.promises;

interface Arguments {
	[x: string]: unknown;
	p: string | boolean;
	force?: boolean;
}

export default class InitProject {
	private path = '.';
	private force: boolean;

	constructor(argv: Arguments) {
		if (argv.p) {
			this.path = argv.p as string;
		}
		this.force = !!argv.force;
	}

	public async start(): Promise<void> {
		let dirExists = false;

		try {
			const dirStat = await fsPromises.stat(this.path);
			dirExists = dirStat.isDirectory();
		} catch {
			// reported below
		}

		if (!dirExists) {
			log.error(`Directory ${this.path} does not exist`);
			process.exitCode = 1;
			return;
		}

		const file = path.join(this.path, `testingbot.json`);
		try {
			// 'wx' fails when the file exists: it holds the user's credentials.
			await fsPromises.writeFile(file, config(), {
				flag: this.force ? 'w' : 'wx',
			});
		} catch (err: any) {
			log.error(
				err.code === 'EEXIST'
					? `${file} already exists. Use --force to overwrite it.`
					: `Could not write ${file}: ${err.message}`,
			);
			process.exitCode = 1;
			return;
		}
		log.info(`Created ${file}`);
	}
}
