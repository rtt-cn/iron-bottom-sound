"use strict"
const assert = require("node:assert/strict")
const { mkdirSync } = require("node:fs")
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright-core")
const url = process.env.RTT_URL || "http://127.0.0.1:8214"
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname)) throw Error("Use the local RTT smoke server.")

async function seat(context, endpoint, data) {
	const response = await context.request.post(url + endpoint, { form: data || {} })
	assert.equal((await response.text()).trim(), "SUCCESS")
}
async function waitFor(page, state) {
	await page.waitForFunction((expected) => window.view?.state === expected, state, { timeout: 10000 })
}
async function clickBoth(a, b, label, next) {
	await a.getByRole("button", { name: label, exact: true }).click()
	await a.getByRole("button", { name: "收回本阶段命令", exact: true }).waitFor()
	if (label === "封存炮击命令") assert.equal(await a.locator("#turn_report").isVisible(), false)
	await b.getByRole("button", { name: label, exact: true }).click()
	await Promise.all([waitFor(a, next), waitFor(b, next)])
	if (label === "封存炮击命令") await Promise.all([checkTurnReport(a), checkTurnReport(b)])
}

async function checkTurnReport(page) {
	const { turn, side, hiddenDamage } = await page.evaluate(() => window.view.turnReport)
	const outcomes = page.getByRole("dialog", { name: "第 " + turn + " 回合 · 炮击与鱼雷战果", exact: true })
	await outcomes.getByRole("heading", { name: "我方炮击" }).waitFor()
	await outcomes.getByRole("heading", { name: "敌方炮击" }).waitFor()
	await outcomes.getByRole("heading", { name: "鱼雷效果" }).waitFor()
	if (turn === 1 && side === "axis") await page.screenshot({ path: "test-results/turn-report-gunnery.png" })
	await outcomes.getByRole("button", { name: "查看回合损伤" }).press("Enter")
	const damage = page.getByRole("dialog", { name: "第 " + turn + " 回合 · 回合损伤", exact: true })
	await damage.getByRole("heading", { name: "我方损伤" }).waitFor()
	if (hiddenDamage) {
		await damage.getByText("按隐藏损伤规则保密。").waitFor()
	}
	if (turn === 1 && side === "allies") {
		const viewport = page.viewportSize()
		await page.setViewportSize({ width: 390, height: 844 })
		const bounds = await damage.boundingBox()
		assert(bounds.x >= 0 && bounds.x + bounds.width <= 390)
		await page.screenshot({ path: "test-results/turn-report-damage-mobile.png" })
		await page.setViewportSize(viewport)
	}
	await damage.getByRole("button", { name: "确认损伤" }).press("Enter")
	assert.equal(await damage.isVisible(), false)
}

async function skipMovement(page) {
	await page.getByRole("button", { name: "跳过动画", exact: true }).click()
}

async function openRoom(a, b, axis, allies, initial) {
	await Promise.all([
		a.waitForURL(/\/join\/\d+$/),
		a.getByRole("button", { name: "Create", exact: true }).click(),
	])
	const id = new URL(a.url()).pathname.split("/").at(-1)
	await seat(axis, "/api/join/" + id + "/Axis")
	await seat(allies, "/api/join/" + id + "/Allies")
	await seat(axis, "/api/start/" + id)
	for (const [page, role] of [[a, "Axis"], [b, "Allies"]]) {
		await page.goto(url + "/iron-bottom-sound/play.html?game=" + id + "&role=" + role)
		await waitFor(page, initial)
	}
	return id
}

async function checkReinforcement(a, b, axis, allies) {
	await a.goto(url + "/create/iron-bottom-sound")
	await a.locator('select[name="scenario"]').selectOption({ label: "圣乔治角海战 · IBS-S-05" })
	await a.locator('input[name="mode"][value="formation"]').check()
	for (const key of ["smoke", "star_shells", "blind_torpedoes", "squalls"]) await a.locator('input[name="' + key + '"]').check()
	await a.getByLabel("敌方鱼雷发现距离").selectOption("3")
	await a.getByLabel("雨飑中心格").fill("A2")
	const id = await openRoom(a, b, axis, allies, "formation_setup")
	assert.deepEqual(await a.evaluate(() => {
		const { torpedoDetection, smoke, starShells, blindTorpedoes, squalls, squallHexes } = view.options
		return [torpedoDetection, smoke, starShells, blindTorpedoes, squalls, squallHexes]
	}), [3, true, true, true, true, ["A2"]])
	await clickBoth(a, b, "封存编队初设", "reinforcement")
	await clickBoth(a, b, "确认阶段", "movement")
	await Promise.all([a.locator(".draft-notice").waitFor(), b.locator(".draft-notice").waitFor()])
	await clickBoth(a, b, "封存移动计划", "torpedo")
	await clickBoth(a, b, "封存鱼雷命令", "gunnery")
	await Promise.all([skipMovement(a), skipMovement(b)])
	await clickBoth(a, b, "封存炮击命令", "reinforcement")
	assert.equal(await a.evaluate(() => view.turn), 2)
	assert.deepEqual(await a.evaluate(() => view.reinforcementOptions.entries),
		["HH9", "HH10", "HH11", "HH12", "HH13", "HH14", "HH15", "HH16"])
	assert.equal(await a.locator(".entry-hex").count(), 8)
	assert.equal(await b.locator(".entry-hex").count(), 0)
	await a.locator(".draft-notice").waitFor()
	const entries = [
		["天雾", "HH14", "4", "2"], ["夕雾", "HH15", "5", "3"], ["卯月(II)", "HH16", "6", "4"],
	]
	for (const [name, cell, heading, speed] of entries) {
		const group = a.getByRole("group", { name, exact: true })
		await group.getByLabel("入场格").selectOption(cell)
		await group.getByLabel("朝向").selectOption(heading)
		await group.getByLabel("航速").selectOption(speed)
	}
	await a.screenshot({ path: "test-results/formation-reinforcement.png" })
	await a.getByRole("button", { name: "封存增援命令" }).click()
	await a.getByRole("button", { name: "收回本阶段命令" }).waitFor()
	assert(await a.evaluate(() => view.ships.filter((ship) => ["天雾", "夕雾", "卯月(II)"].includes(ship.name)).every((ship) => !ship.position)))
	await b.getByRole("button", { name: "确认阶段" }).click()
	await Promise.all([waitFor(a, "movement"), waitFor(b, "movement")])
	assert.deepEqual(await a.evaluate((names) => names.map((name) => {
		const ship = view.ships.find((item) => item.name === name)
		return [name, ship.position, String(ship.heading), String(ship.speed)]
	}), entries.map(([name]) => name)), entries)
	await a.getByRole("button", { name: "天雾 HH14", exact: true }).press("Enter")
	assert.match(await a.locator("#ship-inspector").innerText(), /天雾[\s\S]*HH14[\s\S]*鱼雷发射器/)
	console.log("formation S05 room #" + id + " · 8 entries / 3 ships placed at the chosen cells")
}
async function checkPve(page, mode, role, difficulty) {
	await page.goto(url + "/create/iron-bottom-sound?opponent=pve")
	assert.equal(await page.getByLabel("单人 PvE", { exact: true }).isChecked(), true)
	await page.locator('select[name="scenario"]').selectOption({ label: "通道行动 · IBS-S-03" })
	await page.locator('input[name="mode"][value="' + mode + '"]').check()
	await page.getByLabel("我的阵营").selectOption(role)
	await page.getByLabel("AI 难度").selectOption(difficulty)
	await page.getByLabel("AI 风格").selectOption("rc_t_hunter")
	assert.match(await page.locator("#ibs-ai-reference").innerText(), /AI 参考胜率 .*%.*12 局/)
	assert.equal(await page.locator('select[name="ai_profile"] option').count(), 9)
	const scenarioBounds = await page.locator('select[name="scenario"]').boundingBox()
	const coverBounds = await page.locator("article .logo").boundingBox()
	assert(scenarioBounds.x + scenarioBounds.width <= coverBounds.x)
	await page.screenshot({ path: "test-results/" + mode + "-pve-create.png" })
	await Promise.all([
		page.waitForURL(/\/join\/\d+$/),
		page.getByRole("button", { name: "Create", exact: true }).click(),
	])
	const id = new URL(page.url()).pathname.split("/").at(-1)
	assert.equal(await page.locator("#game_players table").count(), 1)
	assert.equal(await page.locator("#game_players thead td").first().innerText(), role)
	await page.locator("#game_players").getByText("Join", { exact: true }).click()
	await page.getByRole("button", { name: "Start", exact: true }).click()
	await page.locator('#game_players a[href*="/play.html"]').first().click()
	await waitFor(page, mode === "formation" ? "formation_setup" : "reinforcement")
	assert.deepEqual(await page.evaluate(() => [window.view.opponent.player, window.view.opponent.difficulty,
		window.view.opponent.profile, window.view.active]), [role, difficulty, "rc_t_hunter", role])
	if (mode === "formation") {
		await page.getByRole("button", { name: "封存编队初设" }).click()
		await waitFor(page, "reinforcement")
	}
	for (let turn = 1; turn <= 4; turn++) {
		await page.getByRole("button", { name: "确认阶段", exact: true }).click()
		await waitFor(page, "movement")
		if (turn === 1 && role === "Axis") {
			await page.locator("#shiplayer").getByRole("button", { name: /^卡尔加尔斯特 / }).press("Enter")
			const card = page.locator("#ship-inspector")
			assert.match(await card.locator("figcaption").innerText(), /舰船俯视/)
			assert.equal(await card.locator('.deck-weapon[data-kind="gun"]').count(), 5)
			assert.equal(await card.locator('.deck-weapon[data-kind="torpedo"]').count(), 2)
			await card.getByRole("button", { name: /TT1.*舰中/ }).press("Enter")
			assert.match(await card.locator(".deck-readout").innerText(), /TT1.*已装填/)
			assert.equal(await card.locator('[data-arc="port"]').count(), 1)
			assert.equal(await card.locator('[data-arc="starboard"]').count(), 1)
			await card.getByRole("button", { name: /^P1 · 主炮/ }).press("Enter")
			assert(await card.locator('.deck-arc[data-state="gun"]').count())
			const image = page.locator("#ship_portrait_image")
			const panel = page.locator("#command_panel")
			await image.evaluate((portrait) => portrait.decode())
			assert.deepEqual(await image.boundingBox(), await panel.boundingBox())
			assert.equal(await image.evaluate((portrait) => getComputedStyle(portrait).objectFit), "cover")
			assert.match(await card.getByRole("link", { name: "查看立绘大图" }).getAttribute("href"), /karl-galster\.webp$/)
			await page.screenshot({ path: "test-results/pve-live-ship-details.png" })
			await page.setViewportSize({ width: 390, height: 844 })
			const deck = await card.locator(".deck-plot").boundingBox()
			assert.deepEqual(await image.boundingBox(), await panel.boundingBox())
			assert(deck.x + deck.width <= 390)
			await page.setViewportSize({ width: 1440, height: 900 })
		}
		await page.getByRole("button", { name: "封存移动计划" }).click()
		await waitFor(page, "torpedo")
		await page.getByRole("button", { name: "封存鱼雷命令" }).click()
		await waitFor(page, "gunnery")
		await skipMovement(page)
		await page.getByRole("button", { name: "封存炮击命令" }).click()
		await waitFor(page, turn === 4 ? "game_over" : "reinforcement")
		await checkTurnReport(page)
	}
	await page.getByLabel("移动回看", { exact: true }).selectOption("1")
	await page.getByRole("button", { name: "回看", exact: true }).click()
	await page.locator("#shiplayer").getByRole("button", { name: /^卡尔加尔斯特 / }).press("Enter")
	assert.equal(await page.locator("#ship-inspector .deck-weapon").count(), 7)
	await page.getByRole("slider", { name: "移动区间" }).fill("8")
	assert.equal(await page.locator("#ship-inspector .deck-weapon").count(), 7)
	console.log(mode + " PvE room #" + id + " · one " + role + " seat / " + difficulty + " / ship plan & portrait / terminal replay")
}

async function main() {
	const browser = await chromium.launch({
		headless: true, ...(process.env.EDGE_PATH ? { executablePath: process.env.EDGE_PATH } : {}),
	})
	const errors = []
	const invalidAssets = []
	try {
		const [axis, allies] = await Promise.all([browser.newContext({ viewport: {width: 1440, height: 900} }), browser.newContext({ viewport: {width: 1440, height: 900} })])
		const suffix = Date.now().toString(36)
		for (const [context, role] of [[axis,"Axis"], [allies,"Allies"]]) {
			const res = await context.request.post(url + "/signup", { maxRedirects: 0, form: {
				username: "QA" + role + suffix, mail: role + suffix + "@local.test", password: "localhostOnlyTest1",
			} })
			assert.equal(res.headers().location, "/account", (await res.text()).match(/<p class="error">(.*?)<\/p>/)?.[1])
		}
		const [a, b] = await Promise.all([axis.newPage(), allies.newPage()])
		const trace = []
		let gunScreens = 0
		let beamScreens = 0
		for (const page of [a, b]) {
			page.on("pageerror", (error) => errors.push(error.message))
			page.on("response", (response) => {
				if (response.status() >= 400 && response.url().includes("/iron-bottom-sound/")) invalidAssets.push(response.status()+" "+response.url())
			})
			page.on("websocket", (socket) => socket.on("framesent", (frame) => trace.push(String(frame.payload))))
		}
		mkdirSync("test-results", { recursive: true })
		for (const mode of ["classic", "formation"]) {
			await a.goto(url + "/create/iron-bottom-sound")
			const scenario = a.locator('select[name="scenario"]')
			assert.equal(await scenario.locator("option").count(), 16)
			assert(await scenario.getByText(/萨沃岛.*开放海域练习/).count())
			await scenario.selectOption({ label: "通道行动 · IBS-S-03" })
			await a.locator('input[name="mode"][value="' + mode + '"]').check()
			await a.locator('input[name="radar"]').check()
			await a.locator('input[name="malfunction_66"]').check()
			await a.locator('input[name="hidden_damage"]').check()
			await a.locator('input[name="searchlights"]').check()
			if (mode === "formation") await a.locator('input[name="map_style"][value="night"]').check()
			if (mode === "formation") await a.screenshot({ path: "test-results/create.png" })
			const id = await openRoom(a, b, axis, allies, mode === "classic" ? "reinforcement" : "formation_setup")
			for (const page of [a, b]) {
				assert.equal(await page.evaluate(() => window.view.mode), mode)
				assert.equal(await page.evaluate(() => window.view.options.malfunction_66), true)
				assert.equal(await page.evaluate(() => window.view.options.searchlights), true)
			}
			if (mode === "formation") {
				await a.screenshot({ path: "test-results/formation.png" })
				await clickBoth(a, b, "封存编队初设", "reinforcement")
			}
			await clickBoth(a, b, "确认阶段", "movement")
			assert.equal(await a.locator("#map").getAttribute("data-theme"), mode === "classic" ? "day" : "night")
			await a.getByRole("button", { name: "白天海图" }).click()
			assert.equal(await a.locator("#map").getAttribute("data-theme"), "day")
			await a.getByRole("button", { name: "火力密度" }).click()
			await a.locator("#heat-layer .heat-cell").first().waitFor()
			await a.screenshot({ path: "test-results/" + mode + "-heat.png" })
			await a.getByRole("button", { name: "火力密度" }).click()
			await a.getByRole("textbox", { name: /航路/ }).fill("4")
			assert.equal(await a.getByLabel("辅助 AI").locator("option").count(), 9)
			await a.getByLabel("辅助 AI").selectOption("rc_coordinated")
			await a.locator(".draft-notice").waitFor()
			await a.locator("#ghost-layer .ghost-piece").first().waitFor()
			assert.equal(await a.getByRole("textbox", { name: /航路/ }).inputValue(), "4")
			assert.equal(await a.evaluate(() => window.view.submitted.me), false)
			await a.screenshot({ path: "test-results/" + mode + "-movement.png" })
			await clickBoth(a, b, "封存移动计划", "torpedo")
			const launcher = a.getByRole("group", { name: /TT1/ }).first()
			await launcher.getByLabel("发射点").selectOption("2")
			await launcher.getByLabel("数量").selectOption("2")
			await launcher.getByRole("button", { name: "左舷 A", exact: true }).click()
			await a.screenshot({ path: "test-results/" + mode + "-torpedo.png" })
			await clickBoth(a, b, "封存鱼雷命令", "gunnery")
			await a.locator("#movement_replay").getByText("同步移动动画", { exact: true }).waitFor()
			assert.equal(await a.getByRole("button", { name: "封存炮击命令" }).count(), 0)
			await a.locator(".torpedo-wake").first().waitFor({ state: "attached" })
			assert((await a.locator(".torpedo-count").allTextContents()).includes("2"))
			assert(await a.evaluate(() => {
				const track = displayBoard().torpedoTracks.find((entry) => entry.trail.length > 1)
				const [x0, y0] = pixel(track.trail.at(-2))
				const [x1, y1] = pixel(track.position)
				const { a, b } = trackEls.get(track.id).querySelector(".torpedo-salvo").transform.baseVal.getItem(0).matrix
				return (a * (x1 - x0) + b * (y1 - y0)) / Math.hypot(x1 - x0, y1 - y0) > .9999
			}))
			await a.screenshot({ path: "test-results/" + mode + "-live-movement.png" })
			await a.getByRole("button", { name: "封存炮击命令" }).waitFor()
			await b.getByRole("button", { name: "封存炮击命令" }).waitFor()
			assert(await a.locator("#tracklayer image").count() > 0)
			assert(await a.locator("#shiplayer image").count() > 0)
			assert(await a.evaluate(() => window.view.movementTiming === "greg-courter-8-v1"))
			await a.getByRole("button", { name: "回看", exact: true }).click()
			await a.getByRole("button", { name: "返回实时局面" }).waitFor()
			assert.equal(await a.getByLabel("回看视角").count(), 0)
			const slider = a.getByRole("slider", { name: "移动区间" })
			await slider.fill("5")
			assert.match(await a.locator("#movement_replay b").textContent(), /区间 5/)
			assert(await a.locator("#tracklayer image").count())
			await a.screenshot({ path: "test-results/" + mode + "-replay.png" })
			await a.getByRole("button", { name: "返回实时局面" }).click()
			assert.equal(await a.locator("#movement_replay").isVisible(), false)
			for (const page of [a, b]) {
				await page.getByRole("button", { name: "AI 填入空白命令", exact: true }).click()
				await page.locator(".draft-notice").waitFor()
				if (await page.locator("#line-layer .gun-line").count()) {
					gunScreens++
					await page.screenshot({ path: "test-results/" + mode + "-gunnery.png" })
				}
				if (await page.locator("#line-layer .beam").count()) beamScreens++
			}
			await clickBoth(a, b, "封存炮击命令", "reinforcement")
			assert.equal(await a.evaluate(() => window.view.turn), 2)
			assert.equal(await b.evaluate(() => window.view.launchOptions["IBS-U-KM-KARL-GALSTER"]), undefined)
			for (let turn = 2; turn <= 4; turn++) {
				await clickBoth(a, b, "确认阶段", "movement")
				if (turn === 2) {
					const auto = a.getByRole("checkbox", { name: "每阶段自动填草稿" })
					await auto.check()
					await a.locator(".draft-notice").waitFor()
					await auto.uncheck()
				}
				await clickBoth(a, b, "封存移动计划", "torpedo")
				await clickBoth(a, b, "封存鱼雷命令", "gunnery")
				await Promise.all([skipMovement(a), skipMovement(b)])
				await clickBoth(a, b, "封存炮击命令", turn === 4 ? "game_over" : "reinforcement")
			}
			await a.getByText("查看完整裁决记录", { exact: true }).waitFor()
			await a.getByRole("button", { name: "连续动画", exact: true }).click()
			await a.getByRole("button", { name: "暂停", exact: true }).click()
			const camera = a.getByLabel("回看视角")
			assert.equal(await camera.inputValue(), "god")
			await camera.selectOption("allies")
			await a.locator("#shiplayer .allies").first().press("Enter")
			assert.match(await a.locator("#ship-inspector").innerText(), /舰体[\s\S]*炮位与射界/)
			await a.screenshot({ path: "test-results/" + mode + "-continuous.png" })
			await a.getByRole("slider", { name: "移动区间" }).fill("8")
			await a.getByRole("button", { name: "播放", exact: true }).click()
			await a.locator("#movement_replay b").filter({ hasText: "第 2 回合" }).waitFor()
			await a.getByRole("button", { name: "返回实时局面" }).click()
			if (mode === "formation") {
				await a.getByLabel("移动回看", { exact: true }).selectOption("1")
				await a.getByRole("button", { name: "回看", exact: true }).click()
				await a.getByLabel("回看视角").selectOption("god")
				await a.setViewportSize({ width: 390, height: 844 })
				const viewport = await a.locator("#board_workspace").boundingBox()
				assert(viewport.width <= 390)
				await a.getByRole("button", { name: "夜晚海图" }).click()
				await a.locator("#shiplayer .axis").first().press("Enter")
				await a.getByRole("button", { name: "定位舰队" }).click()
				await a.waitForFunction(() => Array.from(document.querySelectorAll("#shiplayer .axis")).some((token) => {
					const tokenBox = token.getBoundingClientRect()
					const mapBox = document.querySelector("main").getBoundingClientRect()
					return tokenBox.left >= mapBox.left && tokenBox.right <= mapBox.right &&
						tokenBox.top >= mapBox.top && tokenBox.bottom <= mapBox.bottom
				}), undefined, { timeout: 5000 })
				await a.screenshot({ path: "test-results/mobile-night.png" })
			}
			console.log(mode + " room #" + id + " · two seats / draft / heat / replay / turn 4 end")
		}
		await a.setViewportSize({ width: 1440, height: 900 })
		await checkReinforcement(a, b, axis, allies)
		await checkPve(a, "classic", "Axis", "hard")
		await checkPve(a, "formation", "Allies", "easy")
		assert(gunScreens > 0, "no drafted firing line rendered")
		assert(beamScreens > 0, "no drafted searchlight beam rendered")
		assert.deepEqual(errors, [])
		assert.deepEqual(invalidAssets, [])
		assert(trace.some((frame) => frame.includes('"mf":2')))
	} finally {
		await browser.close()
	}
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
