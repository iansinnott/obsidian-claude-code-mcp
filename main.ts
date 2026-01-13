/***********************************************************************
 * Claude MCP for Obsidian – main.ts
 *
 * 1. `npm i ws node-pty @types/ws @types/node --save`
 * 2. Compile with the normal Obsidian plugin build pipeline
 **********************************************************************/
import { Plugin, Notice, WorkspaceLeaf, addIcon } from "obsidian";
import { McpDualServer } from "./src/mcp/dual-server";
import { WorkspaceManager } from "./src/obsidian/workspace-manager";
import {
	ClaudeCodeSettings,
	DEFAULT_SETTINGS,
	ClaudeCodeSettingTab,
} from "./src/settings";
import claudeLogo from "./assets/claude-logo.png";

export default class ClaudeMcpPlugin extends Plugin {
	public mcpServer!: McpDualServer;
	private workspaceManager!: WorkspaceManager;
	public settings!: ClaudeCodeSettings;
	private terminalRibbonIcon: HTMLElement | null = null;

	/* ---------------- core lifecycle ---------------- */

	async onload() {
		// Load settings
		await this.loadSettings();

		// Register custom Claude icon
		addIcon(
			"claude-logo",
			`<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg">
				<image href="${claudeLogo}" width="16" height="16" />
			</svg>`
		);

		// Conditionally initialize terminal features (lazy-loaded to save resources)
		if (this.settings.enableEmbeddedTerminal) {
			await this.initializeTerminalFeatures();
		}

		// Add settings tab
		this.addSettingTab(new ClaudeCodeSettingTab(this.app, this));

		// Initialize workspace manager first
		this.workspaceManager = new WorkspaceManager(this.app, this, {
			onSelectionChange: (notification) => {
				this.mcpServer?.broadcast(notification);
			},
		});

		// Initialize dual server (WebSocket + HTTP/SSE)
		await this.initializeMcpServer();

		this.workspaceManager.setupListeners();
	}

	onunload() {
		this.mcpServer?.stop();
		this.removeTerminalRibbonIcon();
	}

	async initializeMcpServer(): Promise<void> {
		try {
			// Initialize dual server (WebSocket + HTTP/SSE)
			this.mcpServer = new McpDualServer({
				app: this.app,
				workspaceManager: this.workspaceManager,
				wsPort: undefined, // Use random port for WebSocket
				httpPort: this.settings.mcpHttpPort,
				enableWebSocket: this.settings.enableWebSocketServer,
				enableHttp: this.settings.enableHttpServer,
			});

			// Start services
			const serverInfo = await this.mcpServer.start();
			console.debug(`[MCP] Dual server started:`, serverInfo);

			// Update lock file with workspace path
			const basePath =
				(this.app.vault.adapter as any).getBasePath?.() ||
				process.cwd();
			console.debug(`[MCP] Vault base path: ${basePath}`);
			this.mcpServer.updateWorkspaceFolders(basePath);
			
			// Validate tool registration
			this.mcpServer.validateToolRegistration();

			// Show success notification
			const wsStatus = serverInfo.wsPort
				? `WebSocket: ${serverInfo.wsPort}`
				: "WebSocket: disabled";
			const httpStatus = serverInfo.httpPort
				? `HTTP: ${serverInfo.httpPort}`
				: "HTTP: disabled";
			new Notice(`Claude MCP running - ${wsStatus}, ${httpStatus}`);
		} catch (error) {
			console.error("[MCP] Failed to start server:", error);

			// Handle specific error types
			if (
				error.message?.includes("EADDRINUSE") ||
				error.name === "PortInUseError"
			) {
				// Enhanced message for port conflicts, especially multiple vaults
				new Notice(
					`Port ${this.settings.mcpHttpPort} is already in use. This might be because:\n` +
						`• Another Obsidian vault is running this plugin\n` +
						`• Another application is using this port\n\n` +
						`Please configure a different port in Settings → Community Plugins → Claude Code.`,
					10000
				);
			} else if (
				error.message?.includes("EACCES") ||
				error.name === "PermissionError"
			) {
				new Notice(
					`Permission denied for port ${this.settings.mcpHttpPort}. ` +
						`Try using a port above 1024 in Settings → Community Plugins → Claude Code.`,
					8000
				);
			} else {
				new Notice(
					`Failed to start MCP server: ${error.message}`,
					8000
				);
			}
		}
	}

	async restartMcpServer(): Promise<void> {
		try {
			// Stop existing server
			if (this.mcpServer) {
				console.debug("[MCP] Stopping server for restart...");
				this.mcpServer.stop();
			}

			// Small delay to ensure clean shutdown
			await new Promise((resolve) => setTimeout(resolve, 500));

			// Restart server with new settings
			await this.initializeMcpServer();
		} catch (error) {
			console.error("[MCP] Failed to restart server:", error);

			// Handle specific error types
			if (
				error.message?.includes("EADDRINUSE") ||
				error.name === "PortInUseError"
			) {
				new Notice(
					`Port ${this.settings.mcpHttpPort} is already in use. This might be because:\n` +
						`• Another Obsidian vault is running this plugin\n` +
						`• Another application is using this port\n\n` +
						`Please configure a different port in Settings → Community Plugins → Claude Code.`,
					10000
				);
			} else if (
				error.message?.includes("EACCES") ||
				error.name === "PermissionError"
			) {
				new Notice(
					`Permission denied for port ${this.settings.mcpHttpPort}. ` +
						`Try using a port above 1024 in Settings → Community Plugins → Claude Code.`,
					8000
				);
			} else {
				new Notice(
					`Failed to restart MCP server: ${error.message}`,
					8000
				);
			}
		}
	}

	/* ---------------- terminal management ---------------- */

	private terminalCounter = 0;

	public addTerminalRibbonIcon(): void {
		if (!this.terminalRibbonIcon) {
			this.terminalRibbonIcon = this.addRibbonIcon(
				"claude-logo",
				"New Claude Terminal",
				() => {
					this.newClaudeTerminal();
				}
			);
		}
	}

	public removeTerminalRibbonIcon(): void {
		if (this.terminalRibbonIcon) {
			this.terminalRibbonIcon.remove();
			this.terminalRibbonIcon = null;
		}
	}

	private async initializeTerminalFeatures(): Promise<void> {
		try {
			const { ClaudeTerminalView, TERMINAL_VIEW_TYPE } = await import(
				"./src/terminal/terminal-view"
			);

			this.registerView(
				TERMINAL_VIEW_TYPE,
				(leaf) => new ClaudeTerminalView(leaf, this, ++this.terminalCounter)
			);

			this.addTerminalRibbonIcon();

			this.addCommand({
				id: "new-claude-terminal",
				name: "New Claude Terminal",
				callback: () => this.newClaudeTerminal(),
				hotkeys: [{ modifiers: ["Ctrl", "Shift"], key: "`" }],
			});

			this.addCommand({
				id: "toggle-claude-terminal",
				name: "Toggle Claude Terminal (focus/create)",
				callback: () => this.toggleClaudeTerminal(),
				hotkeys: [{ modifiers: ["Ctrl"], key: "`" }],
			});

			this.addCommand({
				id: "close-all-terminals",
				name: "Close All Claude Terminals",
				callback: () => this.closeAllTerminals(),
			});
		} catch (error) {
			console.error(
				"[Terminal] Failed to initialize terminal features:",
				error
			);
			new Notice("Failed to initialize terminal features");
		}
	}

	public async newClaudeTerminal(): Promise<void> {
		try {
			if (!this.settings.enableEmbeddedTerminal) {
				new Notice(
					"Embedded terminal is disabled. Enable it in settings to use this feature."
				);
				return;
			}

			const { TERMINAL_VIEW_TYPE } = await import(
				"./src/terminal/terminal-view"
			);

			const leaf = this.app.workspace.getLeaf("split");
			await leaf.setViewState({ type: TERMINAL_VIEW_TYPE });
			this.app.workspace.revealLeaf(leaf);

			setTimeout(() => {
				const terminalView = leaf.view;
				if (
					terminalView &&
					typeof (terminalView as any).focusTerminal === "function"
				) {
					(terminalView as any).focusTerminal();
				}
			}, 150);
		} catch (error) {
			console.error("[Terminal] Failed to create terminal:", error);
			new Notice("Failed to create Claude Terminal");
		}
	}

	private async toggleClaudeTerminal(): Promise<void> {
		try {
			if (!this.settings.enableEmbeddedTerminal) {
				new Notice(
					"Embedded terminal is disabled. Enable it in settings to use this feature."
				);
				return;
			}

			const { TERMINAL_VIEW_TYPE } = await import(
				"./src/terminal/terminal-view"
			);

			const allTerminals = this.app.workspace.getLeavesOfType(TERMINAL_VIEW_TYPE);

			if (allTerminals.length === 0) {
				await this.newClaudeTerminal();
				return;
			}

			const activeLeaf = this.app.workspace.activeLeaf;
			const isTerminalActive = allTerminals.some(leaf => leaf === activeLeaf);

			if (isTerminalActive) {
				activeLeaf?.detach();
			} else {
				const lastTerminal = allTerminals[allTerminals.length - 1];
				this.app.workspace.revealLeaf(lastTerminal);
				setTimeout(() => {
					const terminalView = lastTerminal.view;
					if (
						terminalView &&
						typeof (terminalView as any).focusTerminal === "function"
					) {
						(terminalView as any).focusTerminal();
					}
				}, 50);
			}
		} catch (error) {
			console.error("[Terminal] Failed to toggle terminal:", error);
			new Notice("Failed to toggle Claude Terminal");
		}
	}

	private async closeAllTerminals(): Promise<void> {
		try {
			const { TERMINAL_VIEW_TYPE } = await import(
				"./src/terminal/terminal-view"
			);

			const allTerminals = this.app.workspace.getLeavesOfType(TERMINAL_VIEW_TYPE);
			for (const leaf of allTerminals) {
				leaf.detach();
			}

			if (allTerminals.length > 0) {
				new Notice(`Closed ${allTerminals.length} terminal(s)`);
			}
		} catch (error) {
			console.error("[Terminal] Failed to close terminals:", error);
		}
	}

	async loadSettings() {
		this.settings = Object.assign(
			{},
			DEFAULT_SETTINGS,
			await this.loadData()
		);
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}
}
