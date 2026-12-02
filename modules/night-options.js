"use strict"

const data = require("./night-options.json")
const { scenarios } = require("../data.js")
const hex = require("./hex.js")
const core = require("./core.js")

function position(game, label) {
	if (typeof label !== "string" || !/^[a-z]{1,5}[1-9][0-9]{0,2}$/i.test(label)) return null
	try {
		const p = hex.fromLabel(label)
		const row = p.r + (p.q >> 1)
		if (p.q >= 0 && p.q < game.mapColumns && row >= 0 && row < game.mapRows) return p
	} catch {}
	return null
}

function initialize(game) {
	if (!game.options.squalls) return
	for (const label of game.options.squallHexes || []) {
		const center = position(game, label)
		if (center) game.markers.push({ kind: "squall", position: center })
	}
}
function weatherBlocked(game, point) {
	return !!point && game.markers.some((marker) => marker.position &&
		(marker.kind === "storm" || marker.kind === "squall") && hex.distance(marker.position, point) <= data.squalls.radius)
}
function starLit(game, point) {
	return game.markers.some((marker) => marker.kind === "star_shell" && marker.turn === game.turn &&
		hex.distance(marker.position, point) <= data.illumination.radius)
}
function smokeModifier(game, from, to) {
	if (!game.options.smoke) return 0
	const smoke = new Set(game.markers.filter((marker) => marker.kind === "smoke" && marker.turn === game.turn)
		.map((marker) => hex.toLabel(marker.position)))
	return smoke.size && hex.line(from, to).some((point) => smoke.has(hex.toLabel(point))) ? data.smoke.modifier : 0
}
function illuminationGroups(ship) {
	if (ship.mfcDestroyed) return []
	const mounts = ship.guns.filter((mount) => !mount.destroyed && !mount.fired)
	const secondaries = []
	for (const kind of ["secondary", "tertiary"]) {
		for (const broadside of ["port", "starboard"]) {
			const group = mounts.filter((mount) => mount.kind === kind && mount.arcs.includes(broadside))
			if (group.length) secondaries.push({ mount: group[0].id, broadside, guns: group.map((gun) => gun.id) })
		}
	}
	return secondaries.length ? secondaries : mounts.filter((mount) => mount.kind === "primary")
		.map((mount) => ({ mount: mount.id, broadside: null, guns: [mount.id] }))
}
function actions(game, own) {
	const smoke = []
	const illumination = {}
	for (const ship of own) {
		if (game.options.smoke && data.smoke.ship_types.includes(ship.type)) smoke.push(ship.id)
		if (game.options.starShells && !weatherBlocked(game, ship.position) && !(ship.gunsDisabledUntil >= game.turn) &&
			!core.turnRestrictionReason(scenarios[game.scenario], ship.side, game.turn, "gunnery")) {
			const groups = illuminationGroups(ship)
			if (groups.length) illumination[ship.id] = groups.map(({ mount, broadside }) => ({ mount, broadside }))
		}
	}
	return { smoke, illumination }
}
function clean(game, own, payload) {
	const allowed = actions(game, [...own.values()])
	const smoke = [...new Set(Array.isArray(payload.smoke) ? payload.smoke.slice(0, 208).filter((id) => allowed.smoke.includes(id)) : [])]
	const seen = new Set()
	const illumination = []
	for (const row of Array.isArray(payload.illumination) ? payload.illumination.slice(0, 208) : []) {
		if (!row || !own.has(row.ship_id) || seen.has(row.ship_id)) continue
		const aim = position(game, row.hex)
		const group = illuminationGroups(own.get(row.ship_id)).find((item) => item.mount === row.mount && item.broadside === (row.broadside ?? null))
		if (!aim || !group || !allowed.illumination[row.ship_id]) return { error: "照明弹命令无效。请检查可用炮位和海图目标格。" }
		illumination.push({ ship_id: row.ship_id, position: aim, guns: group.guns })
		seen.add(row.ship_id)
	}
	return { smoke, illumination }
}
function applyGunnery(game, orders) {
	for (const id of orders.smoke || []) {
		const ship = game.ships[id]
		const positions = new Set([hex.toLabel(ship.position)])
		for (const event of game.movementReplays?.[game.turn] || []) {
			const frame = event.ships.find(([shipId]) => shipId === id)
			if (frame) positions.add(frame[1])
		}
		for (const label of positions) game.markers.push({ kind: "smoke", turn: game.turn, position: hex.fromLabel(label) })
		game.log.push(data.smoke.rule_id + " · " + ship.name + "施放烟幕")
	}
	for (const order of orders.illumination || []) {
		const ship = game.ships[order.ship_id]
		for (const gun of ship.guns) if (order.guns.includes(gun.id)) gun.fired = true
		const pending = game.pendingIllumination ||= []
		pending.push({ ...order, turn: game.turn + data.illumination.delay_turns })
		game.log.push(data.illumination.rule_id + " · " + ship.name + "预定下回合照明弹")
	}
}
function afterMovement(game, scenario) {
	const squalls = game.markers.filter((marker) => marker.kind === "squall" && marker.position)
	if (squalls.length) {
		const roll = core.rollDie(game)
		const distance = data.squalls.movement[roll]
		for (const marker of squalls) {
			for (let step = 0; step < distance; step++) {
				try { marker.position = hex.neighbor(marker.position, data.squalls.heading, game.mapColumns, game.mapRows) }
				catch { marker.position = null; break }
			}
		}
		game.markers = game.markers.filter((marker) => marker.position || marker.kind !== "squall")
		game.log.push(data.squalls.rule_id + " · 雨飑统一移动 " + distance + " 格")
	}
	const remaining = []
	for (const order of game.pendingIllumination || []) {
		if (order.turn !== game.turn) { remaining.push(order); continue }
		const chart = data.illumination
		const roll = core.rollDie(game)
		const modifier = order.ship_id.startsWith("IBS-U-IJN-") || order.ship_id.startsWith("IBS-U-KM-") ? chart.japanese_german_modifier
			: order.ship_id.startsWith("IBS-U-USN-") && scenario.date < chart.early_us_before ? chart.early_us_modifier : chart.other_modifier
		if (roll + modifier >= chart.successful_modified_roll) game.markers.push({ kind: "star_shell", turn: game.turn, position: order.position })
		game.log.push(chart.rule_id + " · 照明弹检定 " + roll + "（修正 " + modifier + "）")
	}
	game.pendingIllumination = remaining
}
function clearRound(game) {
	game.markers = game.markers.filter((marker) => marker.kind !== "smoke" && marker.kind !== "star_shell")
}

module.exports = { initialize, weatherBlocked, starLit, smokeModifier, actions, clean, applyGunnery, afterMovement, clearRound }
