import { ArchiverError, ZipArchive } from 'archiver';
import { randomBytes } from 'crypto';
import fs from 'fs';
import path from 'path';
import os from 'os';
import log from './../log';
import { IConfig } from './config';

export default class Archiver {
	private config: IConfig;

	constructor(config: IConfig) {
		this.config = config;
	}

	public async start(): Promise<string> {
		return new Promise((resolve, reject) => {
			try {
				// A name of its own per run: with a shared one, two runs on the same
				// machine overwrite, upload or delete each other's project.
				const tempZipFile = path.join(
					os.tmpdir(),
					`testingbot-cypress-${randomBytes(16).toString('hex')}.zip`,
				);
				// 'wx': never write to a file (or symlink) that is already there.
				const output = fs.createWriteStream(tempZipFile, {
					flags: 'wx',
					mode: 0o600,
				});
				output.on('error', reject);
				// The uploader deletes the archive; this covers runs that stop earlier.
				output.on('open', () => {
					process.once('exit', () => {
						try {
							fs.unlinkSync(tempZipFile);
						} catch {
							// already deleted
						}
					});
				});
				const archive = new ZipArchive({
					zlib: { level: 9 },
				});

				archive.on('warning', (err: ArchiverError) => {
					if (err.code === 'ENOENT') {
						log.warn(err);
					} else {
						reject(err);
					}
				});

				// listen for all archive data to be written
				// 'close' event is fired only when a file descriptor is involved
				output.on('close', () => {
					resolve(tempZipFile);
				});

				archive.on('error', (err: ArchiverError) => {
					reject(err);
				});

				archive.pipe(output);

				const allowedFileTypes = [
					'js',
					'json',
					'txt',
					'ts',
					'feature',
					'features',
					'pdf',
					'jpg',
					'jpeg',
					'png',
					'zip',
					'npmrc',
					'xml',
					'doc',
					'docx',
					'ppt',
					'pptx',
					'xls',
					'xlsx',
					'jsx',
					'coffee',
					'cjsx',
					'csv',
					'tsv',
					'yml',
					'yaml',
					'env',
					'mov',
					'mp4',
					'mp3',
					'wav',
					'gz',
					'tgz',
					'tiff',
					'bmp',
					'msg',
					'gif',
					'sql',
					'pmc',
					'pmp',
					'max',
					'mjpeg',
					'y4m',
					'cjs',
					'mjs',
					'tsx',
					'pfx',
					'cfr',
					'ico',
					'html',
				];

				let ignoredPaths = [
					'**/node_modules/**',
					'./node_modules/**',
					'package-lock.json',
					'package.json',
					'testingbot-package.json',
					'.idea/**',
					'.vscode/**',
					'.npm/**',
					'.yarn/**',
				];

				if (
					this.config.run_settings.exclude &&
					this.config.run_settings.exclude.length > 0
				) {
					ignoredPaths = ignoredPaths.concat(this.config.run_settings.exclude);
				}

				allowedFileTypes.forEach((fileType) => {
					archive.glob(`**/*.${fileType}`, {
						cwd: this.config.run_settings.cypress_project_dir,
						matchBase: true,
						ignore: ignoredPaths,
						dot: true,
						nocase: true,
					});
				});

				const packageJSON = {};

				if (
					typeof this.config.run_settings.package_config_options === 'object'
				) {
					Object.assign(
						packageJSON,
						this.config.run_settings.package_config_options,
					);
				}

				if (typeof this.config.run_settings.npm_dependencies === 'object') {
					Object.assign(packageJSON, {
						devDependencies: this.config.run_settings.npm_dependencies,
					});
				}

				if (Object.keys(packageJSON).length > 0) {
					const packageJSONString = JSON.stringify(packageJSON, null, 4);
					archive.append(packageJSONString, {
						name: 'testingbot-package.json',
					});
				}

				archive.finalize();
			} catch (e) {
				reject(e);
			}
		});
	}
}
