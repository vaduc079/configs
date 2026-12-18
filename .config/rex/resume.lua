-- Resume rules: programs Rex may restart after a server restart. Each program reports its own
-- resume command with OSC 7577; a rule here decides whether Rex trusts it.

-- Neovim: reported by lua/config/osc7577.lua in the nvim config.
rex.set("resume.trust.nvim", {
	command = { "nvim", "-S", rex.match.under("~/.local/state/nvim/osc7577-sessions") },
})

-- Antigravity CLI (agy): reported by ~/.gemini/config/hooks/rex-program-resume.sh.
rex.set("resume.trust.agy", {
	command = { "agy", "--resume", rex.match.uuid },
	except = {
		"acp", "agent", "agents", "agentview", "changelog", "conversations",
		"help", "install", "login", "logout", "mcp", "mic-serve", "models",
		"plugin", "plugins", "remote-control", "server", "update", "usage",
	},
	flags = {
		["--project"] = { "keep", values = 1 },
		["--add-dir"] = { "keep", values = 1 },
		["--agent"] = { "keep", values = 1 },
		["--model"] = { "keep", values = 1 },
		["--effort"] = { "keep", values = 1 },
		["--mode"] = { "keep", values = 1 },
		["--sandbox"] = "keep",
		["--no-server"] = "keep",
		["--server"] = "keep",
		["--remote-agent"] = "keep",
		["--remote-control"] = "keep",
		["--dangerously-skip-permissions"] = "keep",
		["--log-file"] = { "keep", values = 1 },
		["--settings"] = { "keep", values = 1 },
		["-c"] = "drop",
		["--continue"] = "drop",
		["-r"] = { "drop", values = 1 },
		["--resume"] = { "drop", values = 1 },
		["--conversation"] = { "drop", values = 1 },
		["-i"] = { "drop", values = 1 },
		["--prompt-interactive"] = { "drop", values = 1 },
		["--new-project"] = "drop",
	},
})
