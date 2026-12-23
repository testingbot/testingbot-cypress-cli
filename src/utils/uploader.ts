import fs from 'fs';
const fsPromises = fs.promises;
import FormData from 'form-data';
import { apiRequest } from './api';
import { IConfig, ICapability } from './config';

// Projects can be large and the connection slow.
const UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

export interface IResponse {
	id: number;
	/** Where to follow the live output, and the channel to join there. */
	update_server?: string;
	update_key?: string;
}

export default class Uploader {
	private config: IConfig;

	constructor(config: IConfig) {
		this.config = config;
	}

	public async start(zipFile: string): Promise<IResponse> {
		const capabilities = this.config.browsers;
		if (this.config.run_settings.local_ports.length > 0) {
			capabilities.map((capability: ICapability) => {
				capability.localHttpPorts = this.config.run_settings.local_ports;
			});
		}

		if (
			this.config.run_settings.build_name &&
			this.config.run_settings.build_name.length > 0 &&
			this.config.run_settings.build_name !== 'build-name'
		) {
			capabilities.map((capability: ICapability) => {
				capability.build = this.config.run_settings.build_name;
			});
		}

		if (this.config.run_settings.headless) {
			capabilities.map((capability: ICapability) => {
				capability.headless = this.config.run_settings.headless;
			});
		}

		if (this.config.run_settings.cypressEnv) {
			capabilities.map((capability: ICapability) => {
				capability.cypressEnv = this.config.run_settings.cypressEnv;
			});
		}

		if (this.config.run_settings.cypressSpecs) {
			capabilities.map((capability: ICapability) => {
				capability.cypressSpecs =
					this.config.run_settings.cypressSpecs.split(',');
			});
		}

		if (this.config.run_settings.cypressVersion) {
			capabilities.map((capability: ICapability) => {
				capability.cypressVersion = this.config.run_settings.cypressVersion;
			});
		}

		const runSettings = {
			parallel: 1,
		};

		if (this.config.run_settings.parallel) {
			runSettings.parallel = this.config.run_settings.parallel;
		}

		const form = new FormData();
		form.append('file', fs.createReadStream(zipFile), {
			filename: 'upload.zip',
			knownLength: (await fsPromises.stat(zipFile)).size,
		});
		form.append('capabilities', JSON.stringify(capabilities));
		form.append('settings', JSON.stringify(runSettings));

		try {
			return await apiRequest<IResponse>(this.config, {
				method: 'POST',
				path: '/cypress',
				data: form,
				headers: form.getHeaders(),
				timeoutMs: UPLOAD_TIMEOUT_MS,
			});
		} finally {
			await fsPromises.unlink(zipFile);
		}
	}
}
