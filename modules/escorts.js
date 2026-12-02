"use strict"

const core = require("./core.js")
const clock = require("./impulses.js")
const hex = require("./hex.js")
const { scenarios } = require("../data.js")

function groups(game, side) {
	// The formation mode uses its own column and withdrawal orders.
	if (game.columns) return []
	const rules = core.kinds(scenarios[game.scenario], "movement_constraint").filter((rule) => rule.constraint === "stay_adjacent")
	if (!rules.length) return []
	const fleet = Object.values(game.ships).filter((ship) => ship.position && !ship.sunk && (!side || ship.side === side))
	return rules
		.map((rule) => ({
			id: rule.id, limit: rule.max_distance,
			escorts: fleet.filter((ship) => rule.subjects.sides.includes(ship.side) && rule.subjects.ship_types.includes(ship.type)),
			anchors: fleet.filter((ship) => rule.anchors.sides.includes(ship.side) && rule.anchors.ship_types.includes(ship.type)),
		}))
		.filter((group) => group.escorts.length && group.anchors.length)
}

function distance(position, anchors) {
	return Math.min(...anchors.map((anchor) => hex.distance(position, anchor)))
}

function firstViolation(path, anchors, limit) {
	// Positions already separated by an interrupted manoeuvre or an older save can rejoin.
	// The permissible distance tightens as soon as a closer position is reached.
	let allowed = Math.max(limit, distance(path[0], anchors.map((track) => track[0])))
	for (let pulse = 1; pulse < path.length; pulse++) {
		const current = distance(path[pulse], anchors.map((track) => track[pulse]))
		if (current > allowed) return pulse
		allowed = Math.max(limit, current)
	}
	return null
}

function timedPositions(ship, path, land) {
	const due = clock.intervals(path?.length || 0)
	const positions = [ship.position]
	let halted = false
	let step = 0
	for (let pulse = 1; pulse <= clock.chart.intervals; pulse++) {
		let position = positions.at(-1)
		if (due[step] === pulse) {
			const next = path[step++]
			halted ||= next.edge || land.has(hex.toLabel(next.position))
			if (!halted) position = next.position
		}
		positions.push(position)
	}
	return positions
}

function validate(game, side, routes, land) {
	for (const group of groups(game, side)) {
		const track = (ship) => timedPositions(ship, routes[ship.id]?.path, land)
		const anchors = group.anchors.map(track)
		for (const ship of group.escorts) {
			const pulse = firstViolation(track(ship), anchors, group.limit)
			if (pulse !== null) return ship.name + "：区间 " + pulse + " 须与友方 CL 保持 " + group.limit + " 格内邻接（" + group.id + "）。"
		}
	}
	return null
}

function holdSeparatingMoves(groups, planned, stop) {
	for (const group of groups) {
		const previousAnchors = group.anchors.map((anchor) => anchor.position)
		for (const ship of group.escorts) {
			const allowed = Math.max(group.limit, distance(ship.position, previousAnchors))
			const destinations = group.anchors.map((anchor) => planned(anchor)?.position || anchor.position)
			if (distance(planned(ship)?.position || ship.position, destinations) <= allowed) continue
			if (planned(ship)) stop(ship.id, group.id)
			for (const anchor of group.anchors) {
				if (planned(anchor) && hex.distance(ship.position, anchor.position) <= allowed) stop(anchor.id, group.id)
			}
		}
	}
}

module.exports = { groups, validate, timedPositions, firstViolation, holdSeparatingMoves }
