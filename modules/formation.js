"use strict"
const core = require("./core.js")
const hex = require("./hex.js")
const { scenarios } = require("../data.js")

const heavy = new Set(["BB", "BC", "CB", "CA", "CL", "AV"])
const same = (a, b) => a.q === b.q && a.r === b.r
const opposite = (heading) => ((heading + 2) % 6) + 1

function provisionalGroups(game, side) {
	const buckets = new Map()
	const assigned = new Set()
	const groups = []
	for (const entry of scenarios[game.scenario].setup?.engine_default_formations?.[side] || []) {
		const members = entry.ships.filter((id) => game.ships[id]?.side === side && !assigned.has(id))
		if (!members.length) continue
		members.forEach((id) => assigned.add(id))
		groups.push(members)
	}
	for (const ship of Object.values(game.ships)) {
		if (ship.side !== side || assigned.has(ship.id)) continue
		const bucket = (ship.position ? "positioned" : "reserve") + (heavy.has(ship.type) ? "-heavy" : "-light")
		if (!buckets.has(bucket)) buckets.set(bucket, [])
		buckets.get(bucket).push(ship.id)
	}
	groups.push(...buckets.values())
	for (let i = groups.length - 1; i >= 0; i--) {
		if (groups[i].length === 1 && groups.length > 1) {
			const singleton = groups.splice(i, 1)[0][0]
			groups[Math.max(0, i - 1)].push(singleton)
		}
	}
	while (groups.length > 8) {
		const excess = groups.pop()
		groups.at(-1).push(...excess)
	}
	return groups
}

function layout(game, column, occupied) {
	const positioned = column.members.filter((id) => game.ships[id].position)
	if (!positioned.length) return []
	if (positioned[0] !== column.members[0]) return null
	const anchor = game.ships[positioned[0]].position
	const offset = (positioned.length - 1) * column.spacing
	const trail = [anchor]
	try {
		for (let step = 0; step < offset; step++) {
			trail.push(hex.neighbor(trail.at(-1), opposite(column.heading), game.mapColumns, game.mapRows))
		}
	} catch {
		return null
	}
	if (trail.some((position) => occupied.has(hex.toLabel(position)) || game.land?.includes(hex.toLabel(position)))) return null
	return trail.reverse()
}

function initialColumns(game) {
	const occupied = new Set()
	const columns = { axis: [], allies: [] }
	for (const side of Object.keys(columns)) {
		for (const [index, members] of provisionalGroups(game, side).entries()) {
			const flagship = members.find((id) => game.ships[id].flagship) || members[0]
			const template = {
				id: side + "-" + (index + 1), members, spacing: 1,
				flagship, reserve: members.find((id) => id !== flagship) || null,
			}
			let column
			for (const lead of members.filter((id) => game.ships[id].position)) {
				const original = game.ships[lead].heading
				for (const step of [0, 1, -1, 2, -2, 3]) {
					const heading = (original + step + 5) % 6 + 1
					const candidate = { ...template, members: [lead, ...members.filter((id) => id !== lead)], heading }
					const trail = layout(game, candidate, occupied)
					if (trail === null) continue
					column = candidate
					trail.forEach((p) => occupied.add(hex.toLabel(p)))
					break
				}
				if (column) break
			}
			if (!column) column = { ...template, heading: game.ships[members[0]].heading }
			columns[side].push(column)
		}
	}
	return columns
}

function validateSetup(game, side, edits) {
	const defaults = game.columns[side]
	const standing = new Set()
	for (const other of game.columns[side === "axis" ? "allies" : "axis"]) {
		for (const p of layout(game, other, new Set()) || []) standing.add(hex.toLabel(p))
	}
	const columns = []
	for (const base of defaults) {
		const edit = edits?.[base.id]
		const lead = base.members.includes(edit?.leader) && game.ships[edit.leader].position ? edit.leader : base.members[0]
		const flagship = base.members.includes(edit?.flagship) ? edit.flagship : base.flagship
		const reserve = base.members.includes(edit?.reserve) && edit.reserve !== flagship
			? edit.reserve : base.members.find((id) => id !== flagship) || null
		const column = {
			...base, members: [lead, ...base.members.filter((id) => id !== lead)], flagship, reserve,
			spacing: edit?.spacing === 2 ? 2 : 1,
			heading: Number.isInteger(edit?.heading) && edit.heading >= 1 && edit.heading <= 6 ? edit.heading : base.heading,
		}
		const trail = layout(game, column, standing)
		if (!trail) return { error: "编队初设超出地图或与部署区内其它纵队重叠。请调整领舰、朝向或间距。" }
		trail.forEach((p) => standing.add(hex.toLabel(p)))
		columns.push(column)
	}
	return { columns }
}

function deploy(game, options) {
	const occupied = new Set()
	const layouts = []
	for (const side of ["axis", "allies"]) {
		for (const column of options[side]) {
			const trail = layout(game, column, occupied)
			if (!trail) return false
			trail.forEach((p) => occupied.add(hex.toLabel(p)))
			layouts.push([column, trail])
		}
	}
	game.columns = options
	for (const [column, trail] of layouts) {
		column.trail = trail
		const positioned = column.members.filter((id) => game.ships[id].position)
		for (const [index, id] of positioned.entries()) {
			const ship = game.ships[id]
			ship.position = trail[trail.length - 1 - index * column.spacing]
			ship.positionLabel = hex.toLabel(ship.position)
			ship.heading = column.heading
			ship.flagship = id === column.flagship
		}
	}
	return true
}

function liveMembers(game, column) {
	return column.members.filter((id) => {
		const ship = game.ships[id]
		return ship.position && !ship.sunk
	})
}

function refreshFlagships(game) {
	for (const column of Object.values(game.columns).flat()) {
		const live = liveMembers(game, column)
		const eligible = live.filter((id) => !game.ships[id].captainKilled)
		if (!live.includes(column.flagship) && !game.ships[column.flagship]?.sunk && !game.ships[column.flagship]?.withdrawing) continue
		if (eligible.includes(column.flagship)) continue
		if (game.ships[column.flagship]) game.ships[column.flagship].flagship = false
		column.flagship = eligible.includes(column.reserve) ? column.reserve : eligible[0] || null
		if (column.flagship) {
			game.ships[column.flagship].flagship = true
			column.interruptedTurn = game.turn + 1
		}
	}
}

function routes(game, side, plans, selected = game.columns[side], detachments = [], includeWithdrawal = true) {
	const leaving = new Set(detachments)
	const pending = new Set()
	const paths = {}
	const groups = {}
	for (const column of selected) {
		const live = liveMembers(game, column)
		if (!live.length) continue
		const ids = live.filter((id) => !leaving.has(id))
		if (!ids.length || ids[0] !== live[0]) return { error: "脱队须保留当前领舰。" }
		for (const id of live) if (leaving.has(id)) pending.add(id)
		const leader = game.ships[ids[0]]
		const plan = String(plans?.[leader.id] ?? "0")
		let cost, route
		try {
			const commands = core.movementCommands(plan)
			core.validateCommands(commands)
			cost = core.movementCost(plan)
			if (column.interruptedTurn === game.turn && commands.some((command) => command !== "advance")) {
				return { error: leader.name + "所在编队本回合指挥中断，只能直航。" }
			}
			route = core.trajectory(leader, plan, game.mapColumns, game.mapRows)
		} catch (error) {
			return { error: leader.name + "：" + error.message }
		}
		if (route.error) return { error: leader.name + "：" + route.error }
		for (const id of ids) {
			const ship = game.ships[id]
			const [min, max] = core.legalSpeedRange(ship, game.turn)
			if (cost < min || cost > max) return { error: ship.name + "允许的航速为 " + min + " 至 " + max + " MF" }
			groups[id] = column.id
		}
		const end = column.trail.findLastIndex((p) => same(p, leader.position))
		if (end < 0) return { error: leader.name + "无法接续纵队航迹。" }
		const trail = column.trail.slice(0, end + 1)
		let last = end
		const followers = ids.slice(1).map((id) => {
			const ship = game.ships[id]
			const index = trail.slice(0, last).findLastIndex((p) => same(p, ship.position))
			last = index
			return { ship, index, position: ship.position, heading: ship.heading }
		})
		if (followers.some((item) => item.index < 0)) return { error: "纵队成员无法接续先前航迹。" }
		paths[leader.id] = { ...route, cost, group: column.id }
		for (const { ship } of followers) paths[ship.id] = { path: [], heading: ship.heading, cost, group: column.id }
		for (const [index, step] of route.path.entries()) {
			const advances = !same(step.position, trail.at(-1))
			if (advances) trail.push(step.position)
			for (const follower of followers) {
				if (advances) {
					const next = trail[++follower.index]
					follower.heading = hex.bearingBetween(follower.position, next)
					follower.position = next
				}
				paths[follower.ship.id].path.push({ position: follower.position, heading: follower.heading, edge: step.edge })
				paths[follower.ship.id].heading = follower.heading
			}
			paths[leader.id].path[index] = { ...step, record: advances }
		}
	}
	if (includeWithdrawal) {
		for (const ship of Object.values(game.ships)) {
			if (ship.side === side && ship.position && !ship.sunk && (pending.has(ship.id) || ship.withdrawing)) {
				paths[ship.id] = withdrawalRoute(game, ship)
			}
		}
	}
	return { paths, groups, detachments: [...pending] }
}

function nearestEdge(game, position) {
	const row = position.r + (position.q >> 1)
	const distances = [position.q, game.mapColumns - 1 - position.q, row, game.mapRows - 1 - row]
	return distances.indexOf(Math.min(...distances))
}
function edgeDistance(game, position, direction) {
	const row = position.r + (position.q >> 1)
	return [position.q, game.mapColumns - 1 - position.q, row, game.mapRows - 1 - row][direction]
}
function withdrawalRoute(game, ship) {
	const edge = ship.withdrawalEdge ?? nearestEdge(game, ship.position)
	const [minimum, maximum] = core.legalSpeedRange(ship, game.turn)
	const land = new Set(game.land || [])
	const options = []
	for (const plan of core.candidatePlans(minimum, Math.min(8, maximum))) {
		const route = core.trajectory(ship, plan, game.mapColumns, game.mapRows)
		if (route.error || route.path.some((step) => step.edge || land.has(hex.toLabel(step.position)))) continue
		const end = route.path.at(-1)?.position || ship.position
		options.push({ ...route, cost: core.movementCost(plan), retreatEdge: edge,
			distance: edgeDistance(game, end, edge) })
	}
	options.sort((a, b) => a.distance - b.distance || b.cost - a.cost)
	return options[0] || { path: [], heading: ship.heading, cost: 0, retreatEdge: edge }
}
function sealDetachments(game, ids, routes) {
	for (const id of ids) {
		const ship = game.ships[id]
		ship.withdrawing = true
		ship.withdrawalEdge = routes[id].retreatEdge
		for (const column of game.columns[ship.side]) column.members = column.members.filter((member) => member !== id)
		game.log.push("IBS-R-RC-04 · " + ship.name + "永久脱离编队，进入撤退状态。")
	}
}
function exitWithdrawals(game) {
	for (const ship of Object.values(game.ships)) {
		if (!ship.position || !ship.withdrawing || edgeDistance(game, ship.position, ship.withdrawalEdge) !== 0) continue
		game.log.push("IBS-R-RC-06 · " + ship.name + "撤出战场。")
		ship.position = null
		ship.positionLabel = null
		ship.withdrawn = true
	}
}

function viewColumns(game, side) {
	if (!game.columns || !side) return []
	return game.columns[side].map((column) => ({
		id: column.id, members: column.members,
		leader: game.state === "formation_setup" ? column.members[0] : liveMembers(game, column)[0] || null,
		flagship: column.flagship, reserve: column.reserve, spacing: column.spacing, heading: column.heading,
		interrupted: column.interruptedTurn === game.turn,
	}))
}

module.exports = { initialColumns, validateSetup, deploy, routes, viewColumns, refreshFlagships, sealDetachments, exitWithdrawals }
