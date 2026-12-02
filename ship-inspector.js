"use strict"

const mountLabels = { bow: "舰艏", stern: "舰艉", port: "左舷", starboard: "右舷", midships: "舰中" }
const arcLabels = { bow: "艏向", stern: "艉向", port: "左舷", starboard: "右舷" }
const gunLabels = { primary: "主炮", secondary: "副炮", tertiary: "三级炮" }
const deckBands = {
	bow: [50, 16, 32], stern: [50, 70, 86], midships: [50, 39, 62],
	port: [22, 27, 75], starboard: [78, 27, 75],
}
const deckArcs = { bow: [-30, 30], starboard: [30, 150], stern: [150, 210], port: [210, 330] }

// 兼容不支持 Map.groupBy 的浏览器。
function groupBy(items, keyOf) {
	const groups = new Map()
	for (const item of items) {
		const key = keyOf(item)
		const bucket = groups.get(key)
		if (bucket) bucket.push(item)
		else groups.set(key, [item])
	}
	return groups
}

function paintDeckArcs(overlay, arcs, state) {
	const point = (degree) => {
		const radians = degree * Math.PI / 180
		return [60 + 54 * Math.sin(radians), 91 - 54 * Math.cos(radians)].join(" ")
	}
	const shapes = [...new Set(arcs)].filter((arc) => Object.hasOwn(deckArcs, arc)).map((arc) => {
		const [start, end] = deckArcs[arc]
		const sector = svg("path", { d: "M 60 91 L " + point(start) + " A 54 54 0 0 1 " + point(end) + " Z",
			class: "deck-arc", "data-arc": arc, "data-state": state })
		return sector
	})
	overlay.replaceChildren(...shapes)
}

function weaponStatus(mount, torpedo) {
	if (mount.destroyed) return "摧毁"
	if (!torpedo) return mount.fired ? "已射击" : "可用"
	if (mount.reloadTurns) return "装填中 · " + mount.reloadTurns + " 回合"
	return "已装填 " + mount.loaded + " / " + mount.torpedoes
}

function drawShipVisuals(parent, ship) {
	const deck = add(parent, "figure", null, "deck-card")
	add(deck, "figcaption", "舰船俯视 · 艏朝上")
	const plot = add(deck, "div", null, "deck-plot")
	plot.dataset.hull = ["BB", "CB", "BC", "AV", "CV"].includes(ship.type) ? "wide" : "slim"
	const shape = add(plot, "div", null, "deck-hull")
	shape.setAttribute("aria-hidden", "true")
	const sectors = svg("svg", { class: "deck-arcs", viewBox: "0 0 120 182", "aria-hidden": "true" })
	plot.append(sectors)
	add(plot, "span", "艏", "deck-end bow")
	add(plot, "span", "艉", "deck-end stern")

	const record = ship.record
	const readout = add(deck, "div", record ? "金色火炮 · 蓝色鱼雷 · 划线摧毁" : "武器记录未公开", "deck-readout")
	readout.setAttribute("role", "status")
	if (record) {
		const available = record.guns.filter((mount) => !mount.destroyed).flatMap((mount) => mount.arcs)
		const reset = () => {
			paintDeckArcs(sectors, available, "gun")
			readout.textContent = "全舰炮向 · " + ([...new Set(available)].map((arc) => arcLabels[arc]).join("／") || "无可用火炮")
		}
		const sections = groupBy([
			...record.guns.map((mount) => ({ mount, torpedo: false })),
			...record.launchers.map((mount) => ({ mount, torpedo: true })),
		], ({ mount }) => deckBands[mount.position] ? mount.position : "midships")
		for (const [location, items] of sections) {
			const [x, start, end] = deckBands[location]
			items.forEach(({ mount, torpedo }, index) => {
				const status = weaponStatus(mount, torpedo)
				const name = mount.id + " · " + (torpedo ? "鱼雷发射器" : (gunLabels[mount.kind] || "火炮")) +
					" · " + mountLabels[location] + " · " + status + " · 射界 " + mount.arcs.map((arc) => arcLabels[arc]).join("／")
				const selectMount = () => {
					paintDeckArcs(sectors, mount.arcs, mount.destroyed ? "destroyed" : torpedo ? "torpedo" : "gun")
					readout.textContent = name
				}
				const marker = button(plot, mount.id, selectMount, "deck-weapon")
				marker.dataset.kind = torpedo ? "torpedo" : "gun"
				marker.dataset.state = mount.destroyed ? "destroyed" : (mount.fired || (torpedo && !mount.loaded)) ? "spent" : "ready"
				marker.dataset.position = location
				marker.style.left = x + "%"
				marker.style.top = (items.length === 1 ? (start + end) / 2 : start + (end - start) * index / (items.length - 1)) + "%"
				marker.title = name
				marker.setAttribute("aria-label", name)
				marker.addEventListener("focus", selectMount)
				marker.addEventListener("keydown", (event) => { if (event.key === "Enter") event.stopPropagation() })
			})
		}
		button(deck, "全部炮向", reset, "reset-deck-arcs")
			.addEventListener("keydown", (event) => { if (event.key === "Enter") event.stopPropagation() })
		reset()
	}
	if (shipArt[ship.id]) {
		const full = add(deck, "a", "查看立绘大图", "ship-portrait-link")
		full.href = art + "portraits/" + ship.id.toLowerCase() + ".webp"
		full.target = "_blank"
		full.rel = "noopener"
		full.title = "查看 " + ship.name + " 立绘"
		full.addEventListener("keydown", (event) => { if (event.key === "Enter") event.stopPropagation() })
	}
}

function drawShipCombat(parent, ship, report) {
	if (!report) return
	const section = add(parent, "section", null, "ship-combat")
	add(section, "h4", "第 " + report.turn + " 回合 · 战果与损伤来源")
	const attacks = [
		...report.salvos.map((attack) => ({ attack, torpedo: false })),
		...(report.torpedoes || []).map((attack) => ({ attack, torpedo: true })),
	]
	const showAttacks = (list, entries, incoming) => {
		for (const { attack, torpedo } of entries) {
			const name = incoming ? (attack.source || "未识别攻击舰") : (attack.target || "未识别目标")
			const item = add(list, "li", null)
			add(item, "b", (torpedo ? "鱼雷" : "炮击") + " · " + name + " · " + hitCountLabel(attack, torpedo))
			showAttackEffects(item, attack, torpedo)
		}
	}
	const outgoing = attacks.filter(({ attack }) => attack.sourceId === ship.id)
	add(section, "h5", "取得战果")
	if (outgoing.length) showAttacks(add(section, "ul", null), outgoing, false)
	else add(section, "p", "没有可见攻击记录。", "muted")
	add(section, "h5", "损伤来源")
	if (report.hiddenDamage && ship.side !== report.side) {
		add(section, "p", "该舰损伤按规则保密。", "muted")
		return
	}
	const incoming = attacks.filter(({ attack }) => attack.targetId === ship.id && attack.hits)
	const incidents = (report.incidents || []).filter(({ id }) => id === ship.id)
	if (!incoming.length && !incidents.length) {
		add(section, "p", report.damage.some(({ id }) => id === ship.id) ? "旧战报仅保存损伤汇总。" : "没有可见损伤记录。", "muted")
		return
	}
	const list = add(section, "ul", null)
	showAttacks(list, incoming, true)
	for (const { kind, change } of incidents) {
		const item = add(list, "li", null)
		add(item, "b", kind === "malfunction" ? "本舰火炮故障（掷 66）" : "本舰火灾结算")
		damageChips(item, change)
	}
}

function updateShipInspector() {
	const pane = document.getElementById("ship-inspector")
	if (!pane) return
	const ship = displayBoard().ships.find((entry) => entry.id === selected)
	const portrait = document.getElementById("ship_portrait_image")
	const portraitId = ship && shipArt[ship.id] ? ship.id : ""
	if (portrait.dataset.ship !== portraitId) {
		portrait.dataset.ship = portraitId
		portrait.hidden = !portraitId
		if (portraitId) portrait.src = art + "portraits/" + portraitId.toLowerCase() + ".webp"
		else portrait.removeAttribute("src")
	}
	const motion = (value) => "舰首 " + value.heading + (value.speed == null ? "" : " · " + value.speed + " MF")
	const position = (value) => (value.side === "axis" ? "轴心" : "同盟") + " · " + (value.position || "场外")
	const previous = pane.inspected
	const report = playback ? playback.turnReport : view.turnReport
	if (ship && previous?.id === ship.id && previous.record === ship.record && previous.hull === ship.hull &&
		previous.fire === ship.fire && previous.sunk === ship.sunk && pane.inspectedReport === report) {
		pane.querySelector(".ship-record-heading b").textContent = position(ship)
		pane.querySelector(".ship-record-heading p").textContent = motion(ship)
		return
	}
	pane.inspected = ship
	pane.inspectedReport = report
	const wasOpen = pane.querySelector("details")?.open
	pane.replaceChildren()
	pane.hidden = !ship
	if (!ship) return
	const card = add(pane, "details", null, "ship-card")
	card.open = wasOpen ?? true
	const title = add(card, "summary", ship.name + " · " + ship.type)
	title.setAttribute("aria-label", "舰船详情 " + ship.name)
	const body = add(card, "div", null, "ship-card-body")
	const row = add(body, "div", null, "ship-record-heading")
	const stats = add(row, "div", null)
	add(stats, "b", position(ship))
	add(stats, "p", motion(ship))
	if (ship.hull != null) {
		add(body, "b", "舰体 " + ship.hull + " / " + ship.maxHull)
		const bar = add(body, "progress", null)
		bar.max = Math.max(1, ship.maxHull)
		bar.value = ship.hull
		bar.setAttribute("aria-label", "舰体")
	}
	if (ship.fire != null) add(body, "p", "火灾 " + ship.fire + (ship.sunk ? " · 沉没" : ""), "muted")
	drawShipCombat(body, ship, report)
	drawShipVisuals(body, ship)
	const record = ship.record
	if (!record) {
		add(body, "p", "此视角或此回合未记录更多舰况。", "muted")
		return
	}
	add(body, "p", "合法航速 " + record.minSpeed + "–" + record.maxSpeed + " MF" +
		(record.withdrawing ? " · 撤退中" : "") + (record.withdrawn ? " · 已撤出" : "") + (record.flagship ? " · 旗舰" : ""))
	add(body, "p", "火控 " + (record.mfcDestroyed ? "损坏" : record.fireControl ? "可用" : "无") +
		" · 雷达 " + (record.radarDestroyed ? "损坏" : record.radar ? "可用" : "无") +
		(record.captainKilled ? " · 舰长阵亡" : ""), "muted")
	const speed = add(body, "div", null, "speed-cycles")
	for (const [index, cycle] of record.speedDamageTrack.entries()) {
		const line = add(speed, "div", null)
		add(line, "small", "速度周期 " + (index + 1))
		cycle.forEach((value, step) => add(line, "span", String(value), step < record.speedCrossed[index] ? "broken" : ""))
	}
	const armour = [["主炮", "primary"], ["副炮", "secondary"], ["舷侧", "belt"], ["舰桥", "bridge"]]
	add(body, "p", "装甲 " + armour.map(([label, key]) => label + " " + (record.armour[key] ?? "无")).join(" · "), "muted")
	if (record.guns.length) {
		add(body, "h4", "炮位与射界")
		for (const mount of record.guns) {
			const status = weaponStatus(mount, false)
			add(body, "div", mount.id + " · " + (gunLabels[mount.kind] || mount.kind) +
				" " + (mountLabels[mount.position] || "") + " · " + mount.firepower + " GF · " +
				mount.arcs.map((arc) => arcLabels[arc] || arc).join("/") + " · " + status,
				"ship-equipment" + (mount.destroyed ? " destroyed" : ""))
		}
	}
	if (record.launchers.length) {
		add(body, "h4", "鱼雷发射器 · " + record.torpedoAmmo + " 枚已装填")
		for (const launcher of record.launchers) {
			add(body, "div", launcher.id + " · " + launcher.loaded + "/" + launcher.torpedoes + " · 备雷 " +
				(launcher.reloadsRemaining || 0) + (launcher.reloadTurns ? " · 装填还需 " + launcher.reloadTurns + " 回合" : "") +
				(launcher.destroyed ? " · 摧毁" : ""), "ship-equipment" + (launcher.destroyed ? " destroyed" : ""))
		}
	}
}
