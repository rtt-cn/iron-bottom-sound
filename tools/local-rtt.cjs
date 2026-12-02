"use strict"
const { spawn } = require("node:child_process")
const { createRequire } = require("node:module")
const { existsSync, readFileSync, realpathSync, symlinkSync } = require("node:fs")
const path = require("node:path")

const runtime = process.argv[2]
if (!runtime) throw Error("Usage: node tools/local-rtt.cjs <RTT server checkout> [port]")
const host = "127.0.0.1"
const port = Number(process.argv[3] || 8214)
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid local test port")

const root = realpathSync(runtime)
const source = realpathSync(path.join(__dirname, "..", "iron-bottom-sound"))
const modulePath = path.join(root, "public", "iron-bottom-sound")
if (!existsSync(modulePath)) symlinkSync(source, modulePath, process.platform === "win32" ? "junction" : "dir")
if (realpathSync(modulePath) !== source) throw Error("This RTT checkout already has an iron-bottom-sound module. Use a clean test checkout.")

const databasePath = path.join(root, "iron-bottom-test.sqlite")
const requireRTT = createRequire(path.join(root, "server.js"))
const Database = requireRTT("better-sqlite3")
const database = new Database(databasePath)
try {
	if (!database.prepare("select 1 from sqlite_master where type='table' and name='titles'").get()) {
		database.exec(readFileSync(path.join(root, "schema.sql"), "utf8"))
	}
	database.exec(readFileSync(path.join(source, "title.sql"), "utf8"))
} finally {
	database.close()
}
console.log("铁底湾局域测试 http://" + host + ":" + port + "/iron-bottom-sound")
const server = spawn(process.execPath, ["server.js"], {
	cwd: root,
	stdio: "inherit",
	env: { ...process.env, HTTP_HOST: host, HTTP_PORT: String(port), SITE_URL: "http://" + host + ":" + port,
		DATABASE: databasePath, ALTCHA: "0", SITE_NAME: "RTT 本地测试" },
})
server.on("exit", (status) => { process.exitCode = status ?? 1 })
server.on("error", (error) => { console.error(error.message); process.exitCode = 1 })
