import { IConfig } from './config';
import { activeProxyFor } from './proxy';
import testingbotTunnel from 'testingbot-tunnel-launcher';

export default class Tunnel {
	private tunnel: any = null;

	private config: IConfig;

	constructor(config: IConfig) {
		this.config = config;
	}

	public async start(): Promise<void> {
		return new Promise((resolve, reject) => {
			const tunnelOpts = Object.assign(
				{
					apiKey: this.config.auth.key,
					apiSecret: this.config.auth.secret,
				},
				this.proxyOptions(),
				this.config.tunnel_settings,
			);

			testingbotTunnel(tunnelOpts, (err: any, tunnel: any) => {
				if (err) {
					reject(err);
					return;
				}

				this.tunnel = tunnel;
				resolve(tunnel);
			});
		});
	}

	/** The tunnel is a separate (Java) process: hand it the CLI's proxy. */
	private proxyOptions(): { proxy?: string; 'proxy-userpwd'?: string } {
		const proxy = activeProxyFor('https://api.testingbot.com');
		if (!proxy) {
			return {};
		}
		const url = new URL(proxy);
		const port = url.port || (url.protocol === 'https:' ? '443' : '80');
		return {
			proxy: `${url.hostname}:${port}`,
			...(url.username && {
				'proxy-userpwd': `${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`,
			}),
		};
	}

	public isActive(): boolean {
		return !!this.tunnel;
	}

	/**
	 * Closes the tunnel if one is open. Safe to call more than once, and when
	 * start() failed or never ran: the CLI calls this from its signal and error
	 * handlers, and `this.tunnel` used to be undefined there, which crashed with
	 * "Cannot read properties of undefined (reading 'close')" and left the
	 * tunnel open on TestingBot's side.
	 */
	public async stop(): Promise<void> {
		const tunnel = this.tunnel;
		this.tunnel = null;
		if (!tunnel || typeof tunnel.close !== 'function') {
			return;
		}

		return new Promise((resolve) => {
			tunnel.close(() => resolve());
		});
	}
}
