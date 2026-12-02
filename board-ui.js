"use strict"

let mapStyle = null
let showDensity = false
let density = null
let densityPending = null
let showLines = true
let playback = null
let replayInterval = 0
let replayPending = null
let replayPerspective = null
let replayMode = "round"
let replayTimer = null
let liveAnimationTimeout = null
let liveAnimationStage = null
let chosenReplayTurn = null
let draftPending = null
let draftNotice = ""
let autoFill = true
let aiProfile = "balanced"
let aiDraftKeys = new Set()
const aiLightKeys = new Set()
const aiDetachKeys = new Set()
let previewSignature = ""
let previewTimer = null
let previewRequest = 0
let plannedGhosts = []
let autoFilledStage = null
let densityDrawn = null

function maybeAutoFill() {
	if (!autoFill || autoFilledStage === stage || draftPending || playback || !view.actions?.submit ||
		!["reinforcement", "movement", "torpedo", "gunnery"].includes(view.state)) return
	if (view.state === "reinforcement" && !view.reinforcementOptions) return
	autoFilledStage = stage
	askDraft()
}

function queryDensity() {
	if (player === "Observer" || view.state === "game_over" || !showDensity || playback ||
		density?.stage === stage || densityPending === stage) return
	densityPending = stage
	send_query("fire_density", { stage })
}

function queryReplay(turn, { play = false, frame = 0 } = {}) {
	if (!view.replayTurns.includes(turn)) return
	chosenReplayTurn = turn
	const perspective = view.state === "game_over"
		? (replayPerspective || "god") : player === "Axis" ? "axis" : "allies"
	replayPending = { turn, perspective, play, frame }
	stopPlayback()
	send_query("movement_replay", { turn, perspective })
}

function startLiveMovement(previousStage) {
	if (playback || player === "Observer" || view.state !== "gunnery" ||
		previousStage !== view.turn + ":torpedo" || !view.replayTurns.includes(view.turn)) return false
	replayMode = "live"
	liveAnimationStage = stage
	document.getElementById("prompt").textContent = "第 " + view.turn + " 回合 · 同步移动动画"
	queryReplay(view.turn, { play: true })
	liveAnimationTimeout = setTimeout(endPlayback, 4000)
	return true
}

function queueMovementPreview() {
	if (playback || !["movement", "torpedo"].includes(view.state) || player === "Observer") {
		clearTimeout(previewTimer)
		previewSignature = ""
		plannedGhosts = []
		return
	}
	const plans = view.state === "movement" ? { ...drafts } : {}
	const detachments = [...detachDrafts]
	const signature = JSON.stringify([stage, plans, detachments])
	if (signature === previewSignature) return
	previewSignature = signature
	const request = ++previewRequest
	clearTimeout(previewTimer)
	if (view.state === "movement" && !Object.keys(plans).length) {
		plannedGhosts = []
		updateOverlays()
		return
	}
	previewTimer = setTimeout(() => send_query("movement_preview", { stage, request, plans, detachments }), 130)
}

function cleanAssistantDraft() {
	for (const key of aiDraftKeys) delete drafts[key]
	for (const key of aiLightKeys) delete lightDrafts[key]
	for (const key of aiDetachKeys) detachDrafts.delete(key)
	resetAssistantKeys()
	draftNotice = ""
	autoFilledStage = null
}

function resetAssistantKeys() {
	aiDraftKeys.clear()
	aiLightKeys.clear()
	aiDetachKeys.clear()
}

function askDraft() {
	if (!view.actions?.submit || draftPending || playback) return
	let existing = {}
	if (view.state === "movement") existing = { plans: drafts, detachments: [...detachDrafts] }
	if (view.state === "torpedo") existing = { torpedoes: Object.values(drafts) }
	if (view.state === "gunnery") existing = { gunnery: Object.values(drafts), searchlights: Object.values(lightDrafts) }
	if (view.state === "reinforcement") existing = { reinforcements: Object.values(drafts) }
	draftPending = { stage, profile: aiProfile }
	draftNotice = ""
	send_query("order_draft", { stage, existing, profile: aiProfile })
	updatePanel()
}

function on_reply(name, response) {
	if (name === "fire_density") {
		densityPending = null
		if (response?.stage !== stage) return
		density = response
		updateOverlays()
		updateBoardTools()
	} else if (name === "movement_preview") {
		if (response?.stage !== stage || response.request !== previewRequest || playback) return
		plannedGhosts = response.ships
		updateOverlays()
	} else if (name === "movement_replay") {
		if (!replayPending || !response || response.turn !== replayPending.turn ||
			response.perspective !== replayPending.perspective) return
		const { frame, play } = replayPending
		replayPending = null
		clearTimeout(liveAnimationTimeout)
		playback = response
		replayInterval = Math.min(frame, playback.frames.length - 1)
		renderReplayFrame()
		updatePanel()
		if (play) togglePlayback()
	} else if (name === "order_draft") {
		const pending = draftPending
		draftPending = null
		if (response?.stage !== stage || pending?.stage !== stage || !view.actions?.submit || playback) {
			updatePanel()
			return
		}
		if (pending.profile !== aiProfile) {
			updatePanel()
			maybeAutoFill()
			return
		}
		const draft = response.draft
		const enter = (key, order) => {
			if (drafts[key] !== undefined) return
			drafts[key] = order
			aiDraftKeys.add(key)
		}
		for (const [id, plan] of Object.entries(draft.plans || {})) enter(id, plan)
		for (const id of draft.detachments || []) {
			if (detachDrafts.has(id)) continue
			detachDrafts.add(id)
			aiDetachKeys.add(id)
		}
		for (const order of draft.torpedoes || []) enter(order.ship_id + "/" + order.launcher_id, order)
		for (const order of (draft.gunnery || []).concat(draft.reinforcements || [])) enter(order.ship_id, order)
		for (const order of draft.searchlights || []) {
			if (lightDrafts[order.ship_id]) continue
			lightDrafts[order.ship_id] = order
			aiLightKeys.add(order.ship_id)
		}
		draftNotice = draft.notice || "草稿已填充，可以修改后封存。"
		updatePanel()
		queueMovementPreview()
		updateOverlays()
	}
}

function changeMapStyle(style) {
	mapStyle = style
	document.getElementById("map").dataset.theme = style
	updateBoardTools()
}

function stopPlayback() {
	clearInterval(replayTimer)
	replayTimer = null
}
function renderReplayFrame() {
	updateMap()
	updateOverlays()
	updateBoardTools()
	updateShipInspector()
}
function setReplayInterval(value) {
	replayInterval = Math.max(0, Math.min(playback.frames.length - 1, Number(value)))
	renderReplayFrame()
}
function nextReplayTurn() {
	return view.replayTurns[view.replayTurns.indexOf(playback.turn) + 1]
}
function togglePlayback() {
	if (replayTimer) {
		stopPlayback()
		updateBoardTools()
		return
	}
	if (replayInterval >= playback.frames.length - 1 && replayMode === "round") setReplayInterval(0)
	replayTimer = setInterval(() => {
		if (replayInterval + 1 < playback.frames.length) {
			setReplayInterval(replayInterval + 1)
			return
		}
		const next = replayMode === "continuous" ? nextReplayTurn() : null
		if (next !== undefined && next !== null) queryReplay(next, { play: true })
		else if (replayMode === "live") endPlayback()
		else { stopPlayback(); updateBoardTools() }
	}, 510)
	updateBoardTools()
}
function endPlayback() {
	stopPlayback()
	clearTimeout(liveAnimationTimeout)
	if (liveAnimationStage) document.getElementById("prompt").textContent = view.prompt
	liveAnimationStage = null
	playback = null
	replayPending = null
	renderReplayFrame()
	updatePanel()
	queryDensity()
	queueMovementPreview()
	maybeAutoFill()
}

function focusFleet() {
	const board = displayBoard()
	const side = player === "Axis" ? "axis" : player === "Allies" ? "allies" : null
	const ships = board.ships.filter((ship) => ship.position && (!side || ship.side === side))
	const fleet = ships.length ? ships : board.ships.filter((ship) => ship.position)
	if (!fleet.length) return
	const targeted = board.ships.find((ship) => ship.position && ship.id === selected)
	const viewport = document.querySelector("#board_workspace main")
	const frame = viewport.getBoundingClientRect()
	const centres = (targeted ? [targeted] : fleet).map((ship) => {
		const rect = shipEls.get(ship.id).getBoundingClientRect()
		return [rect.left + rect.width / 2, rect.top + rect.height / 2]
	})
	const [meanX, meanY] = centres.reduce(([x, y], [px, py]) => [x + px / centres.length, y + py / centres.length], [0, 0])
	const centreDistance = ([x, y]) => Math.hypot(x - meanX, y - meanY)
	const [x, y] = centres.reduce((best, point) => centreDistance(point) < centreDistance(best) ? point : best)
	viewport.scrollBy({
		left: x - frame.left - viewport.clientWidth / 2,
		top: y - frame.top - viewport.clientHeight / 2,
		behavior: "auto",
	})
}

function updateBoardTools() {
	const parent = document.getElementById("board_tools")
	const controls = document.getElementById("movement_replay")
	parent.replaceChildren()
	controls.replaceChildren()
	controls.hidden = !playback
	const style = mapStyle || view.options.mapStyle || "day"
	document.getElementById("map").dataset.theme = style
	for (const [value, label] of [["day", "白天"], ["night", "夜晚"]]) {
		const item = button(parent, label + "海图", () => changeMapStyle(value), style === value ? "current" : "")
		item.setAttribute("aria-pressed", String(style === value))
	}
	if (displayBoard().ships.some((ship) => ship.position)) button(parent, "定位舰队", focusFleet)
	if (player !== "Observer" && view.state !== "game_over") {
		const heat = button(parent, "火力密度", () => {
			showDensity = !showDensity
			queryDensity()
			updateOverlays()
			updateBoardTools()
		}, showDensity && !playback ? "current" : "")
		heat.setAttribute("aria-pressed", String(showDensity))
		heat.disabled = !!playback
	}
	if (showDensity && !playback && density?.stage === stage) {
		const counts = density.cells.map((cell) => cell[1])
		add(parent, "span", counts.length ? "己方光学射界 GF · 峰值 " + Math.max(...counts) : "当前无可覆盖格", "map-legend")
	}
	const lines = button(parent, "炮击 / 探照灯", () => {
		showLines = !showLines
		updateOverlays()
		updateBoardTools()
	}, showLines && !playback ? "current" : "")
	lines.setAttribute("aria-pressed", String(showLines))
	lines.disabled = !!playback
	if (view.replayTurns?.length && !playback) {
		const latest = view.replayTurns.at(-1)
		const turn = view.replayTurns.includes(chosenReplayTurn) ? chosenReplayTurn : latest
		const choices = pick(parent, "移动回看", view.replayTurns.map((n) => [n, "第 " + n + " 回合"]), turn,
			(value) => { chosenReplayTurn = Number(value) })
		button(parent, "回看", () => { replayMode = "round"; queryReplay(Number(choices.value)) })
		button(parent, "连续动画", () => {
			replayMode = "continuous"
			queryReplay(view.replayTurns[0], { play: true })
		})
	}
	if (!playback) return
	const frame = playback.frames[replayInterval]
	add(controls, "b", "第 " + playback.turn + " 回合 · 区间 " + frame.interval + " / 8")
	if (view.state === "game_over") {
		pick(controls, "回看视角", [["god", "上帝视角"], ["axis", "轴心视角"], ["allies", "同盟视角"]], playback.perspective, (value) => {
			replayPerspective = value
			queryReplay(playback.turn, { play: !!replayTimer, frame: replayInterval })
		})
	} else add(controls, "span", player === "Axis" ? "轴心视角" : "同盟视角", "muted")
	add(controls, "span", replayMode === "live" ? "同步移动动画" : replayMode === "continuous" ? "连续回合" : "单回合", "muted")
	button(controls, replayTimer ? "暂停" : "播放", togglePlayback)
	button(controls, "上一区间", () => { stopPlayback(); setReplayInterval(replayInterval - 1) }).disabled = replayInterval === 0
	button(controls, "下一区间", () => { stopPlayback(); setReplayInterval(replayInterval + 1) }).disabled = replayInterval === playback.frames.length - 1
	const slider = add(controls, "input", null)
	slider.type = "range"
	slider.min = 0
	slider.max = playback.frames.length - 1
	slider.value = replayInterval
	slider.setAttribute("aria-label", "移动区间")
	slider.addEventListener("input", () => {
		stopPlayback()
		replayInterval = Number(slider.value)
		updateMap()
		updateOverlays()
		updateShipInspector()
		updateTorpedoCue(controls)
		controls.querySelector("b").textContent = "第 " + playback.turn + " 回合 · 区间 " + playback.frames[replayInterval].interval + " / 8"
		controls.querySelectorAll("button")[0].textContent = "播放"
		controls.querySelectorAll("button")[1].disabled = replayInterval === 0
		controls.querySelectorAll("button")[2].disabled = replayInterval === playback.frames.length - 1
	})
	button(controls, replayMode === "live" ? "跳过动画" : "返回实时局面", endPlayback)
	const cue = add(controls, "span", "", "torpedo-cue")
	cue.setAttribute("role", "status")
	updateTorpedoCue(controls)
}

function updateTorpedoCue(controls) {
	const label = controls.querySelector(".torpedo-cue")
	const contacts = playback.frames[replayInterval].contacts || []
	label.hidden = !contacts.length
	label.textContent = contacts.map((contact) => contactDescription(contact)).join("；")
}

function displayBoard() {
	if (!playback) return view
	const frame = playback.frames[replayInterval]
	return {
		ships: frame.ships.map(([id, position, heading, speed]) => ({ ...playback.ships[id], position, heading, speed })),
		torpedoTracks: frame.torpedoes.map(([id, position, side, count, heading, trail, site]) => ({ id, position, side, count, heading, trail, site })),
		torpedoContacts: frame.contacts,
		markers: [],
	}
}

function outline(from, to, kind, label) {
	const [x1, y1] = pixel(from)
	const [x2, y2] = pixel(to)
	const length = Math.hypot(x2 - x1, y2 - y1)
	if (length < 1) return null
	const offset = Math.min(17, length / 4)
	const ux = (x2 - x1) / length
	const uy = (y2 - y1) / length
	const a = [x1 + ux * offset, y1 + uy * offset]
	const b = [x2 - ux * offset, y2 - uy * offset]
	const group = svg("g", { class: kind, "aria-label": label })
	const title = svg("title", {})
	title.textContent = label
	group.append(title)
	if (kind.includes("beam")) {
		const size = 8
		group.append(svg("polygon", { class: "beam-wash", points: [
			a, [b[0] - uy * size, b[1] + ux * size], [b[0] + uy * size, b[1] - ux * size],
		].map((point) => point.join(",")).join(" ") }))
		group.append(svg("circle", { class: "beam-target", cx: x2, cy: y2, r: 15 }))
	}
	group.append(svg("line", { x1: a[0], y1: a[1], x2: b[0], y2: b[1],
		"marker-end": kind.includes("beam") ? "" : "url(#shot-arrow)" }))
	const text = svg("text", { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2 - 5 })
	text.textContent = label
	group.append(text)
	return group
}

function updateOverlays() {
	const heatLayer = document.getElementById("heat-layer")
	const lineLayer = document.getElementById("line-layer")
	const ghosts = document.getElementById("ghost-layer")
	if (!heatLayer || !lineLayer) return
	const heatNodes = []
	const lines = []
	const heatKey = !playback && showDensity && density?.stage === stage ? stage : null
	if (heatKey !== null && (heatKey !== densityDrawn || !heatLayer.childElementCount)) {
		const maximum = Math.max(1, ...density.cells.map((cell) => cell[1]))
		for (const [label, gf, count] of density.cells) {
			const cell = document.getElementById("grid-" + label)
			if (!cell) continue
			const fill = svg("polygon", { points: cell.getAttribute("points"), class: "heat-cell", opacity: .12 + Math.sqrt(gf / maximum) * .56 })
			const hint = svg("title", {})
			hint.textContent = label + " · " + gf + " GF · " + count + " 艘"
			fill.append(hint)
			heatNodes.push(fill)
		}
	}
	if (!playback && showLines) {
		const byId = new Map(view.ships.map((ship) => [ship.id, ship]))
		const append = (line, kind, label) => {
			const from = line.from || byId.get(line.ship_id)?.position
			const to = line.to || byId.get(line.target_id)?.position
			if (!from || !to) return
			const marker = outline(from, to, kind, label)
			if (marker) lines.push(marker)
		}
		if (view.state === "gunnery" && view.actions?.submit) {
			for (const beam of Object.values(lightDrafts)) append(beam, "beam draft-line", "探照灯 · 草稿")
			const firepower = new Map()
			for (const order of Object.values(drafts)) {
				const solution = view.weaponOptions?.gunnery[order.ship_id]?.find((row) => row.target_id === order.target_id)
				if (solution) firepower.set(order.target_id, (firepower.get(order.target_id) || 0) + solution.firepower)
				append(order, "gun-line draft-line", solution ? solution.firepower + " GF" : "炮击")
			}
			for (const [id, gf] of firepower) {
				const target = byId.get(id)
				if (!target?.position) continue
				const [x, y] = pixel(target.position)
				const total = svg("text", { x, y: y - 25, class: "target-total" })
				total.textContent = "合计 " + gf + " GF"
				lines.push(total)
			}
		} else if (view.resolvedLines) {
			for (const beam of view.resolvedLines.beams) append(beam, "beam", "探照灯")
			for (const fire of view.resolvedLines.guns) append(fire, "gun-line", fire.firepower + " GF")
		}
	}
	if (!heatKey || heatKey !== densityDrawn || !heatLayer.childElementCount) heatLayer.replaceChildren(...heatNodes)
	densityDrawn = heatKey
	lineLayer.replaceChildren(...lines)
	if (ghosts) renderGhosts(ghosts)
}

function renderGhosts(layer) {
	layer.replaceChildren()
	if (playback) return
	if (view.state === "reinforcement" && view.reinforcementOptions) {
		for (const entry of view.reinforcementOptions.entries) {
			const [x, y] = pixel(entry)
			const point = svg("circle", { cx: x, cy: y, r: 12, class: "entry-hex" })
			const label = svg("title", {})
			label.textContent = "增援入口 " + entry
			point.append(label)
			layer.append(point)
		}
	}
	if (!["movement", "torpedo"].includes(view.state)) return
	for (const route of plannedGhosts) {
		const [x, y] = pixel(route.position)
		const start = route.trail[0]
		if (route.position === start) continue
		const points = route.trail.map((label) => pixel(label).join(",")).join(" ")
		layer.append(svg("polyline", { points, class: "ghost-route" }))
		const piece = svg("g", { class: "ghost-piece", transform: "translate(" + x + " " + y + ")" })
		piece.append(svg("circle", { r: 14 }))
		if (shipArt[route.id]) piece.append(svg("image", { href: art + "ships/" + shipArt[route.id], x: -15, y: -23, width: 30, height: 31 }))
		piece.append(svg("path", { d: "M 15 -3 L 20 0 L 15 3 Z", transform: "rotate(" + (330 + (route.heading - 1) * 60) + ")" }))
		const title = svg("title", {})
		title.textContent = "计划终点 " + route.position
		piece.append(title)
		layer.append(piece)
	}
}
