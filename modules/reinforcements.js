"use strict"

const hex = require("./hex.js")
const core = require("./core.js")
const { scenarios } = require("../data.js")

function prepare(game) {
	game.reinforcementNotices = {}
	const reinforcement = game.reinforcement
	if (!reinforcement || reinforcement.rolled || reinforcement.triggerTurn !== game.turn) return
	const scenario = scenarios[game.scenario]
	const guaranteed = core.kinds(scenario, "guaranteed_reinforcement").some((rule) => rule.turn === game.turn)
	const roll = guaranteed ? null : core.rollDie(game)
	reinforcement.rolled = true
	reinforcement.available = guaranteed || reinforcement.succeedsOn.includes(roll)
	game.log.push("增援检定 " + (guaranteed ? "剧本规定到达" : roll + (reinforcement.available ? " · 成功" : " · 失败")))
}

function candidates(game, side) {
	const reinforcement = game.reinforcement
	if (!reinforcement?.available || reinforcement.arrivalTurn !== game.turn || game.phase !== "reinforcement") return null
	const scenario = scenarios[game.scenario]
	const range = scenario.reinforcements.arrival.entry_hex_range
	if (!range) return null
	const [start, end] = range.map(hex.fromLabel)
	const length = hex.distance(start, end)
	const occupied = new Set(Object.values(game.ships).filter((ship) => ship.side === side && ship.position && !ship.sunk)
		.map((ship) => hex.toLabel(ship.position)))
	const land = new Set(game.land || [])
	const entries = []
	for (let q = Math.max(0, start.q - length); q < Math.min(game.mapColumns, start.q + length + 1); q++) {
		for (let r = start.r - length; r <= start.r + length; r++) {
			const row = r + (q >> 1)
			if (row < 0 || row >= game.mapRows) continue
			const point = { q, r }
			if (hex.distance(start, point) + hex.distance(point, end) !== length) continue
			const label = hex.toLabel(point)
			if (!land.has(label) && !occupied.has(label)) entries.push(label)
		}
	}
	const ships = Object.values(game.ships).filter((ship) => ship.side === side && ship.reinforcementTurn === game.turn && !ship.position && !ship.sunk)
		.map((ship) => ({ id: ship.id, name: ship.name, maxSpeed: core.maxSpeedForTurn(ship, game.turn) }))
	return ships.length ? { entries, ships } : null
}

function clean(game, side, requested) {
	const legal = candidates(game, side)
	if (!legal || !Array.isArray(requested)) return { reinforcements: [] }
	const byId = new Map(legal.ships.map((ship) => [ship.id, ship]))
	const occupied = new Set()
	const orders = []
	for (const order of requested.slice(0, legal.ships.length)) {
		const ship = byId.get(order?.ship_id)
		if (!ship || !legal.entries.includes(order.position) || occupied.has(order.position) ||
			!Number.isInteger(order.heading) || order.heading < 1 || order.heading > 6 ||
			!Number.isInteger(order.speed) || order.speed < 0 || order.speed > ship.maxSpeed) {
			return { error: "增援入场命令无效。请使用本方可用舰、未占用入场格和合法航速。" }
		}
		byId.delete(ship.id)
		occupied.add(order.position)
		orders.push({ ship_id: ship.id, position: order.position, heading: order.heading, speed: order.speed })
	}
	return { reinforcements: orders }
}

function deploy(game, orders) {
	const occupied = new Set(Object.values(game.ships).filter((ship) => ship.position && !ship.sunk)
		.map((ship) => hex.toLabel(ship.position)))
	for (const order of orders) {
		const ship = game.ships[order.ship_id]
		const notices = (game.reinforcementNotices ||= {})
		const own = (notices[ship.side] ||= [])
		if (occupied.has(order.position)) {
			own.push(ship.name + "未能入场，" + order.position + " 已被占用。")
			continue
		}
		ship.position = hex.fromLabel(order.position)
		ship.positionLabel = order.position
		ship.heading = order.heading
		ship.speed = ship.previousSpeed = order.speed
		occupied.add(order.position)
		own.push(ship.name + "已从 " + order.position + " 入场。")
		game.log.push(ship.name + " 从 " + order.position + " 增援入场")
		if (!game.columns) continue
		const columns = game.columns[ship.side]
		for (const column of columns) column.members = column.members.filter((id) => id !== ship.id)
		game.columns[ship.side] = columns.filter((column) => column.members.length)
		game.columns[ship.side].push({
			id: "reserve-" + ship.id, members: [ship.id], heading: ship.heading, spacing: 1,
			flagship: ship.id, reserve: null, trail: [ship.position],
		})
	}
}

function suggest(game, side, existing = []) {
	const options = candidates(game, side)
	if (!options) return []
	const positions = options.entries.filter((entry) => !existing.some((order) => order.position === entry))
	return options.ships.filter((ship) => !existing.some((order) => order.ship_id === ship.id))
		.slice(0, positions.length).map((ship, index) => ({
			ship_id: ship.id, position: positions[index],
			heading: hex.bearingBetween(hex.fromLabel(positions[index]), { q: game.mapColumns >> 1, r: (game.mapRows >> 1) - (game.mapColumns >> 2) }), speed: 0,
		}))
}

module.exports = { prepare, candidates, clean, deploy, suggest }
