"use strict"

// RTT draft-only port of the tabletop candidate ranking and shared-clock
// reservation used by the upstream TacticalCommander.
const { rules } = require("../data.js")
const gameRules = require("./game.js")
const formations = require("./formation.js")
const fireControl = require("./fire-control.js")
const clock = require("./impulses.js")
const escorts = require("./escorts.js")
const core = require("./core.js")
const night = require("./night-options.js")
const records = require("./ship-records.js")
const hex = require("./hex.js")
const opponents = require("./opponent-options.js")

// Original TacticalCommander profiles, mapped to the RTT route scorer.
const styles = {
	balanced: { standOff: 8, cohesion: 0, line: 0, fire: .19, risk: 80 },
	fleet: { standOff: 9, cohesion: .9, line: 0, fire: .19, risk: 95 },
	line: { standOff: 9, cohesion: .55, line: 1.3, fire: .19, risk: 95 },
	cautious: { standOff: 11, cohesion: .2, line: 0, fire: .10, risk: 120 },
	rc_coordinated: { standOff: 8, cohesion: .65, line: .7, fire: .28, risk: 120, crossing: 1.25 },
	rc_t_hunter: { standOff: 8, cohesion: .2, line: .35, fire: .38, risk: 120, crossing: 2.5 },
	rc_torpedo_wings: { standOff: 5, cohesion: .3, line: 0, fire: .18, risk: 120, crossing: .8, flank: .8 },
	rc_screen: { standOff: 9, cohesion: 1.3, line: 0, fire: .12, risk: 135, screen: 1.25 },
	rc_pincer: { standOff: 6, cohesion: .18, line: 0, fire: .28, risk: 120, crossing: 1.2, flank: 1.65 },
}
const profiles = Object.entries(opponents.profiles).map(([id, label]) => ({ id, label }))

function timedPath(ship, path) {
	const due = clock.intervals(path?.length || 0)
	let position = ship.position
	const result = [position]
	for (let interval = 1, step = 0; interval <= clock.chart.intervals; interval++) {
		if (due[step] === interval) position = path[step++].position
		result.push(position)
	}
	return result
}

function projectedTrack(game, start, heading, speed, range, launchAt, land) {
	const path = Array(clock.chart.intervals + 1).fill(null)
	const due = clock.intervals(speed)
	let position = start
	for (let interval = launchAt; interval < path.length && range > 0; interval++) {
		if (interval > launchAt && due.includes(interval)) {
			try { position = hex.neighbor(position, heading, game.mapColumns, game.mapRows) } catch { break }
			if (land.has(hex.toLabel(position))) break
			range--
		}
		path[interval] = position
	}
	return path
}

function conflicts(left, right, from = 1) {
	for (let i = from; i < left.length; i++) {
		if (clock.same(left[i], right[i])) return true
		if (i && clock.same(left[i], right[i - 1]) && clock.same(left[i - 1], right[i])) return true
	}
	return false
}

function routeScore(game, ship, route, enemies, terrain, style, friendly) {
	const end = route.path.at(-1)?.position || ship.position
	const enemy = enemies.reduce((best, item) => !best || hex.distance(item.position, end) <
		hex.distance(best.position, end) ? item : best, null)
	const desiredRange = Math.max(2, Math.min(style.standOff, game.visibility[gameRules.ROLE_VALUES[ship.side]] + Math.max(0, style.standOff - 8)))
	let score = Math.abs(route.cost - ship.speed) * .45
	if (style.cohesion || style.line) {
		const nearby = friendly.filter((other) => other.id !== ship.id)
		const gaps = nearby.map((other) => hex.distance(other.position, end))
		if (gaps.length) score += style.cohesion * Math.abs(Math.min(...gaps) - 2)
		if (style.line && nearby.some((other) => other.heading === route.heading &&
			hex.distance(other.position, end) <= 4 && hex.bearingBetween(end, other.position) === route.heading)) score -= style.line
	}
	if (!enemy) return score + Number(route.cost === 0) * .5
	const distance = hex.distance(end, enemy.position)
	const facing = hex.relativeAspect(end, route.heading, enemy.position)
	const fire = ship.guns.reduce((gf, gun) => gf + (!gun.destroyed && gun.arcs.includes(facing) ? gun.firepower : 0), 0)
	score += Math.abs(distance - desiredRange) - Math.min(12, fire) * style.fire
	if (style.crossing && fire && (facing === "port" || facing === "starboard")) {
		const aspect = hex.relativeAspect(enemy.position, enemy.heading, end)
		if (aspect === "bow" || aspect === "stern") score -= style.crossing
	}
	if (style.flank && friendly.some((ally) => ally.id !== ship.id &&
		hex.bearingBetween(enemy.position, ally.position) === hex.bearingBetween(enemy.position, end))) score += style.flank
	if (style.screen) {
		const flagship = friendly.find((ally) => ally.id !== ship.id && ally.flagship)
		if (flagship) score += style.screen * Math.abs(hex.distance(flagship.position, end) - 2)
	}
	if (!gameRules.lineClear(game, end, enemy.position, terrain)) score += 1
	return score
}

function movement(game, side, drafts, requestedDetaches, style, level) {
	const own = gameRules.liveShips(game, side)
	const terrain = new Set(game.land || [])
	const enemies = gameRules.visibleEnemies(game, side, terrain)
	const tracks = game.torpedoTracks.filter((track) => records.canSeeTorpedo(game, side, track, own))
		.flatMap((track) => {
			if (track.side !== side) return [Array(9).fill(track.position)]
			if (track.contacts?.length) return []
			return [projectedTrack(game, track.position, track.heading,
				track.speedCycle[(game.turn - track.launchTurn) % track.speedCycle.length], track.remaining, 0, terrain)]
		})
	const groups = game.columns ? game.columns[side].map((column) => [column, own.filter((ship) => column.members.includes(ship.id))])
		: own.map((ship) => [null, [ship]])
	const choices = []
	const escortGroups = escorts.groups(game, side)
	const anchors = new Set(escortGroups.flatMap((group) => group.anchors.map((ship) => ship.id)))
	const escortByShip = new Map(escortGroups.flatMap((group) => group.escorts.map((ship) => [ship.id, group])))
	const detachments = new Set(requestedDetaches)
	for (const [column, ships] of groups) {
		if (!ships.length) continue
		if (column) ships.sort((a, b) => column.members.indexOf(a.id) - column.members.indexOf(b.id))
		const leader = ships[0]
		const allowed = ships.map((ship) => [ship.id, core.legalSpeedRange(ship, game.turn)])
		const ownRange = allowed[0][1]
		const fixed = typeof drafts?.[leader.id] === "string"
		let crew = allowed.filter(([id]) => !detachments.has(id))
		let minimum = Math.max(...crew.map(([, range]) => range[0]))
		let maximum = Math.min(8, ...crew.map(([, range]) => range[1]))
		if (column && minimum > maximum && !fixed) {
			const candidates = Array.from({ length: ownRange[1] - ownRange[0] + 1 }, (_, i) => i + ownRange[0])
			const allowedAt = (speed) => crew.filter(([, [min, max]]) => speed >= min && speed <= max)
			candidates.sort((a, b) => allowedAt(b).length - allowedAt(a).length || Math.abs(a - leader.speed) - Math.abs(b - leader.speed))
			const keep = new Set(allowedAt(candidates[0]).map(([id]) => id))
			crew = crew.filter(([id]) => {
				if (keep.has(id)) return true
				detachments.add(id)
				return false
			})
			minimum = Math.max(...crew.map(([, range]) => range[0]))
			maximum = Math.min(8, ...crew.map(([, range]) => range[1]))
		}
		const plans = fixed ? [drafts[leader.id].slice(0, 64)] : core.candidatePlans(minimum, maximum)
		const options = []
		for (const plan of plans) {
			let resolved
			if (column) resolved = formations.routes(game, side, { [leader.id]: plan }, [column], [...detachments], false)
			else {
				const errors = gameRules.validateMovement(game, side, { [leader.id]: plan }, leader.id)
				if (errors.length) continue
				resolved = { paths: gameRules.compileRoutes(game, { [leader.id]: plan }) }
			}
			const route = resolved.paths?.[leader.id]
			if (!route || route.error || route.path.some((step) => terrain.has(hex.toLabel(step.position)))) continue
			const paths = ships.filter((ship) => !detachments.has(ship.id)).map((ship) => timedPath(ship, resolved.paths[ship.id]?.path))
			let score = routeScore(game, leader, route, enemies, terrain, style, own) * level.tactics
			if (level === opponents.levels.easy && route.heading !== leader.heading) score += 1.6
			score += route.path.some((step) => step.edge) ? 35 : 0
			score += paths.filter((path) => tracks.some((fish) => conflicts(path, fish))).length * style.risk
			options.push({ plan, score, paths })
		}
		options.sort((a, b) => a.score - b.score)
		const ranked = new Set(options.slice(0, level.candidates))
		if (escortGroups.length) {
			for (const option of options) if (/^\d+$/.test(option.plan)) ranked.add(option)
		}
		choices.push({ id: leader.id, options: [...ranked], fixed, fallback: fixed ? drafts[leader.id] : String(minimum) })
	}
	choices.sort((a, b) => Number(anchors.has(b.id)) - Number(anchors.has(a.id)) ||
		Number(b.fixed) - Number(a.fixed) || a.options.length - b.options.length)
	const indexes = new Map(choices.map((choice, index) => [choice.id, index]))
	const chosen = []
	let visits = 0
	function reserve(index) {
		if (index === choices.length) return true
		if (++visits > (escortGroups.length ? Math.max(15000, level.visits) : level.visits)) return false
		const choice = choices[index]
		const escort = escortByShip.get(choice.id)
		const anchorTracks = escort?.anchors.map((ship) => chosen[indexes.get(ship.id)].paths[0])
		for (const option of choice.options) {
			if (escort && escorts.firstViolation(option.paths[0], anchorTracks, escort.limit) !== null) continue
			if (option.paths.some((path) => chosen.some((other) => other.paths.some((p) => conflicts(path, p))))) continue
			chosen.push(option)
			if (reserve(index + 1)) return true
			chosen.pop()
		}
		return false
	}
	const aligned = reserve(0)
	if (!aligned && escortGroups.length) {
		for (let speed = 0; speed <= 8; speed++) {
			const standing = choices.map((choice) => choice.options.find((option) => option.plan === String(speed)))
			if (standing.some((option) => !option)) continue
			const plans = Object.fromEntries(choices.map((choice) => [choice.id, String(speed)]))
			if (!escorts.validate(game, side, gameRules.compileRoutes(game, plans), terrain)) {
				return { plans, detachments: [] }
			}
		}
	}
	const plans = Object.fromEntries(choices.map((choice, index) =>
		[choice.id, chosen[index]?.plan || choice.options[0]?.plan || choice.fallback]))
	return { plans, detachments: [...detachments], notice: !aligned ? "部分航路需要复核，建议检查交会格或强制航速。"
		: detachments.size ? "部分舰船无法维持共同航速，草稿含永久脱队，请确认后封存。" : null }
}

function gunnery(game, side, stored, style, level) {
	const hints = fireControl.targets(game, side)
	const gunnery = []
	const searchlights = []
	const targets = new Map()
	const spread = style.flank ? 2.2 : style.crossing ? .7 : 1.5
	const plannedLights = new Set((Array.isArray(stored?.searchlights) ? stored.searchlights : []).map((beam) => beam.target_id))
	for (const order of Array.isArray(stored?.gunnery) ? stored.gunnery : []) {
		if (hints.gunnery[order.ship_id]?.some((option) => option.target_id === order.target_id)) {
			targets.set(order.target_id, (targets.get(order.target_id) || 0) + 1)
			gunnery.push(order)
		}
	}
	for (const [shipId, options] of Object.entries(hints.gunnery)) {
		if (gunnery.some((order) => order.ship_id === shipId)) continue
		const penalty = (option) => option.modifier + (targets.get(option.target_id) || 0) * spread
		const quality = (option) => Math.log2(1 + option.firepower) * 3 - penalty(option)
		const best = options.filter((option) => !option.requiresLight || plannedLights.has(option.target_id))
			.sort(level === opponents.levels.hard ? (a, b) => quality(b) - quality(a)
				: (a, b) => b.mount_ids.length - a.mount_ids.length || penalty(a) - penalty(b) || b.firepower - a.firepower)[0]
		if (!best) continue
		targets.set(best.target_id, (targets.get(best.target_id) || 0) + 1)
		gunnery.push({ ship_id: shipId, target_id: best.target_id, mount_ids: best.mount_ids })
	}
	const illuminated = new Set(plannedLights)
	for (const order of gunnery) {
		if ((stored?.searchlights || []).some((beam) => beam.ship_id === order.ship_id)) continue
		if (!illuminated.has(order.target_id) && (hints.searchlights[order.ship_id] || []).includes(order.target_id)) {
			searchlights.push({ ship_id: order.ship_id, target_id: order.target_id })
			illuminated.add(order.target_id)
		}
	}
	return { gunnery, searchlights }
}

function torpedoes(game, side, existing, style, level) {
	const own = gameRules.liveShips(game, side)
	const terrain = new Set(game.land || [])
	const enemies = gameRules.visibleEnemies(game, side, terrain)
	if (!enemies.length || core.turnRestrictionReason(gameRules.scenarioOf(game), side, game.turn, "torpedo")) return []
	const friendlyPaths = new Map(own.map((ship) => [ship.id, timedPath(ship, game.pendingRoutes[ship.id]?.path)]))
	const targetPaths = enemies.map((ship) => Array(9).fill(ship.position))
	const directions = rules.torpedoLaunchDirections
	const result = []
	for (const ship of own) {
		const def = rules.torpedoes[ship.torpedoType]
		const route = game.pendingRoutes[ship.id]
		if (!def || !route || ship.withdrawing || night.weatherBlocked(game, ship.position) ||
			(["BB", "BC"].includes(ship.type) && route.cost >= 4)) continue
		const options = []
		for (const launcher of ship.launchers) {
			if (!launcher.loaded || launcher.destroyed || launcher.reloadTurns ||
				existing.some((order) => order.ship_id === ship.id && order.launcher_id === launcher.id)) continue
			for (const launch of clock.launchPoints(ship, route)) {
				for (const broadside of launcher.arcs.filter((arc) => directions.relative_heading[arc])) {
					for (const [angle, relative] of Object.entries(directions.relative_heading[broadside])) {
						const heading = (launch.heading + relative + 5) % 6 + 1
						let position = hex.fromLabel(launch.hex)
						const offset = directions.launch_anchor[angle]
						if (offset) {
							const bow = offset === 1 ? launch.heading : (launch.heading + 2) % 6 + 1
							try { position = hex.neighbor(position, bow, game.mapColumns, game.mapRows) } catch {}
						}
						for (const [setting, model] of def.settings.entries()) {
							const path = projectedTrack(game, position, heading, model.speed[0], model.range, launch.interval, terrain)
							if ([...friendlyPaths].some(([id, other]) => id !== ship.id && conflicts(path, other, launch.interval))) continue
							const hit = targetPaths.findIndex((target) => conflicts(path, target, launch.interval + 1))
							if (hit < 0) continue
							const earliest = path.findIndex((step, i) => i > launch.interval && clock.same(step, targetPaths[hit][i]))
							const maxWait = style === styles.cautious ? Math.min(4, level.torpedoPulses) : level.torpedoPulses
							if (earliest - launch.interval > maxWait) continue
							options.push({ score: earliest, order: { ship_id: ship.id, launcher_id: launcher.id, launch_side: broadside,
								launch_angle: angle, count: launcher.loaded, mf: launch.mf, setting } })
						}
					}
				}
			}
		}
		options.sort((a, b) => a.score - b.score)
		if (options.length) result.push(options[0].order)
	}
	return result
}

function draft(game, side, existing = {}, preferred, difficulty = "standard") {
	const style = typeof preferred === "string" && Object.hasOwn(styles, preferred) ? styles[preferred] : styles.balanced
	const level = opponents.levels[difficulty]
	if (game.phase === "movement") return movement(game, side, existing.plans, existing.detachments, style, level)
	if (game.phase === "gunnery") return gunnery(game, side, existing, style, level)
	if (game.phase === "torpedo") return { torpedoes: torpedoes(game, side, Array.isArray(existing.torpedoes) ? existing.torpedoes : [], style, level) }
	return {}
}

module.exports = { draft, timedPath, profiles }
