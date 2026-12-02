"use strict"

/* RTT supplies view, player, send_action and add_main_menu_item. */
const hex = IBS.hex
const ns = "http://www.w3.org/2000/svg"
const phases = {
	formation_setup: "编队初设", reinforcement: "增援确认", movement: "移动计划",
	torpedo: "鱼雷命令", gunnery: "炮击命令",
}
const art = "assets/"
const shipEls = new Map()
const trackEls = new Map()
let selected = null
let drafts = Object.create(null)
let lightDrafts = Object.create(null)
let detachDrafts = new Set()
let smokeDrafts = new Set()
let flareDrafts = Object.create(null)
let revealDrafts = new Set()
let boardKey = null
let stage = null
let shownReportTurn = 0

function on_init() {
	document.getElementById("turn_report").addEventListener("keydown", (event) => {
		if (event.key === "Enter" || event.key === "Escape") event.stopPropagation()
	})
	add_main_menu_item("清空本阶段草稿", () => {
		drafts = Object.create(null)
		lightDrafts = Object.create(null)
		detachDrafts = new Set()
		smokeDrafts.clear()
		flareDrafts = Object.create(null)
		revealDrafts.clear()
		resetAssistantKeys()
		draftNotice = ""
		on_update()
	})
}

function on_update() {
	if (!view) return
	const previousStage = stage
	const newStage = view.turn + ":" + view.state
	if (stage !== newStage) {
		drafts = Object.create(null)
		lightDrafts = Object.create(null)
		detachDrafts = new Set()
		smokeDrafts.clear()
		flareDrafts = Object.create(null)
		revealDrafts.clear()
		resetAssistantKeys()
		plannedGhosts = []
		draftPending = null
		draftNotice = ""
		stage = newStage
	}
	buildMap()
	const report = view.turnReport
	if (report && report.turn > shownReportTurn) {
		shownReportTurn = report.turn
		if (previousStage && player !== "Observer") {
			showTurnReport(report, "gunnery")
		}
	}
	if (liveAnimationStage === stage && !playback) { updatePanel(); return }
	if (liveAnimationStage && liveAnimationStage !== stage) { endPlayback(); return }
	if (startLiveMovement(previousStage)) { updatePanel(); return }
	updateMap()
	updateOverlays()
	updateBoardTools()
	updatePanel()
	queryDensity()
	queueMovementPreview()
	maybeAutoFill()
}

function center(q, row) {
	return [22 + q * 31.5, 22 + row * 36 + (q & 1) * 18]
}
function pixel(label) {
	const p = hex.fromLabel(label)
	return center(p.q, p.r + (p.q >> 1))
}

function torpedoRotation(track, x, y) {
	const previous = track.trail?.at(-2) || track.site?.water
	if (previous && previous !== track.position) {
		const [fromX, fromY] = pixel(previous)
		return Math.atan2(y - fromY, x - fromX) * 180 / Math.PI
	}
	const delta = data.hex.direction_delta[track.heading]
	if (!delta) return null
	const { q, r } = hex.fromLabel(track.position)
	const nextQ = q + delta[0]
	const [nextX, nextY] = center(nextQ, r + delta[1] + (nextQ >> 1))
	return Math.atan2(nextY - y, nextX - x) * 180 / Math.PI
}
function buildMap() {
	const { id, columns, rows } = view.scenario
	if (boardKey === id) return
	boardKey = id
	shipEls.clear()
	trackEls.clear()
	const board = document.getElementById("map")
	const width = columns * 31.5 + 14
	const height = rows * 36 + 24
	board.style.width = width + "px"
	board.style.height = height + "px"
	const cells = []
	const land = new Set(view.terrain?.land || [])
	const coast = new Set(view.terrain?.coast || [])
	for (let q = 0; q < columns; q++) {
		for (let row = 0; row < rows; row++) {
			const [x, y] = center(q, row)
			const label = hex.indexToColumn(q) + (row + 1)
			const points = [[x+21,y],[x+10.5,y+18],[x-10.5,y+18],[x-21,y],[x-10.5,y-18],[x+10.5,y-18]]
			const kind = land.has(label) ? ' class="land"' : coast.has(label) ? ' class="coast"' : ''
			cells.push('<polygon id="grid-' + label + '"' + kind + ' points="' + points.map((p) => p.join(",")).join(" ") + '"><title>' + label + '</title></polygon>')
		}
	}
	board.innerHTML = '<svg width="' + width + '" height="' + height + '"><defs>'
		+ '<marker id="shot-arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7Z"/></marker>'
		+ '</defs><g class="hexgrid">' + cells.join("") + '</g><g id="heat-layer"></g><g id="torpedo-wakes"></g><g id="tracklayer"></g>'
		+ '<g id="ghost-layer"></g><g id="line-layer"></g><g id="shiplayer"></g></svg>'
}
function svg(tag, attrs) {
	const element = document.createElementNS(ns, tag)
	for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value)
	return element
}
function tokenImage(name, x, y, size) {
	return svg("image", { href: art + "status/" + name + ".png", x, y, width: size, height: size })
}
function buildShip(ship) {
	const group = svg("g", { tabindex: 0, role: "button" })
	group.append(svg("circle", { class: "base", cy: 3, r: 13 }))
	group.append(svg("image", { href: art + "ships/" + shipArt[ship.id], x: -15, y: -23, width: 30, height: 31 }))
	group.append(svg("path", { class: "heading", d: "M 15 -3 L 20 0 L 15 3 Z" }))
	group.append(svg("text", { class: "ship-label", y: 18 }))
	group.append(svg("text", { class: "hull", y: 25 }))
	group.append(svg("g", { class: "status" }))
	group.querySelector(".ship-label").textContent = ship.name
	const select = () => {
		selected = ship.id
		on_update()
		document.getElementById("ship-inspector").scrollIntoView({ block: "nearest" })
	}
	group.addEventListener("click", select)
	group.addEventListener("keydown", (event) => {
		if (event.key !== "Enter" && event.key !== " ") return
		event.preventDefault()
		event.stopPropagation()
		select()
	})
	document.getElementById("shiplayer").append(group)
	return group
}
function updateMap() {
	const model = displayBoard()
	document.getElementById("map").classList.toggle("playing-replay", !!playback)
	const positioned = model.ships.filter((ship) => ship.position)
	const visible = new Set(positioned.map((ship) => ship.id))
	for (const ship of positioned) {
		if (!shipEls.has(ship.id)) shipEls.set(ship.id, buildShip(ship))
		const group = shipEls.get(ship.id)
		const [x, y] = pixel(ship.position)
		group.style.transform = "translate(" + x + "px," + y + "px)"
		group.setAttribute("class", "ship " + ship.side + (selected === ship.id ? " selected" : "") + (ship.sunk ? " sunk" : ""))
		group.setAttribute("aria-label", ship.name + " " + ship.position)
		group.querySelector(".heading").setAttribute("transform", "rotate(" + (330 + (ship.heading - 1) * 60) + ")")
		const health = ship.hull !== null ? Math.round(4 * ship.hull / Math.max(1, ship.maxHull)) : 0
		group.querySelector(".hull").textContent = ship.sunk ? "×" : "▮".repeat(health)
		const statuses = [ship.fire && "fire", ship.radar && "radar", ship.flagship && "flagship"].filter(Boolean)
		group.querySelector(".status").replaceChildren(...statuses.map((name, i) => tokenImage(name, 9, -22 + i * 9, 10)))
	}
	for (const [id, element] of shipEls) {
		if (!visible.has(id)) { element.remove(); shipEls.delete(id) }
	}
	const trackLayer = document.getElementById("tracklayer")
	const activeTracks = new Set()
	const wakes = []
	for (const [index, track] of model.torpedoTracks.entries()) {
		const id = track.id || "live-" + index
		activeTracks.add(id)
		const trail = track.trail || []
		if (trail.length > 1) {
			const points = trail.map((cell) => pixel(cell).join(",")).join(" ")
			wakes.push(svg("polyline", { class: "torpedo-wake-outline", points }),
				svg("polyline", { class: "torpedo-wake " + track.side, points }))
		}
		const display = track.count ?? "?"
		if (trackEls.has(id) && trackEls.get(id).dataset.display !== String(display)) {
			trackEls.get(id).remove()
			trackEls.delete(id)
		}
		if (!trackEls.has(id)) {
			const item = svg("g", { class: "torpedo-track " + track.side })
			item.dataset.display = display
			const body = svg("g", { class: "torpedo-salvo" })
			const pip = svg("g", { class: "torpedo-pips" })
			const count = Number.isInteger(track.count) && track.count > 0 ? track.count : null
			body.append(svg("rect", { x: -13, y: -12, width: 26, height: 24, rx: 5 }), pip)
			for (let n = 0; n < (count || 1); n++) {
				const height = Math.min(5.2, 20 / (count || 1))
				const y = (n - (count || 1) / 2) * height
				pip.append(svg("image", { href: art + "status/torpedo-marker.png", x: -10, y, width: 20, height, preserveAspectRatio: "none" }))
			}
			body.append(svg("path", { class: "torpedo-nose", d: "M 12 -4 L 20 0 L 12 4 Z" }))
			const badge = svg("text", { x: 13, y: 14, class: "torpedo-count" })
			badge.textContent = count ?? "?"
			const label = svg("title", {})
			item.append(label, body, badge)
			trackLayer.append(item)
			trackEls.set(id, item)
		}
		const [x, y] = pixel(track.position)
		const item = trackEls.get(id)
		const angle = torpedoRotation(track, x, y)
		item.toggleAttribute("data-oriented", angle !== null)
		item.querySelector(".torpedo-salvo").setAttribute("transform", angle === null ? "" : "rotate(" + angle + ")")
		item.style.transform = "translate(" + x + "px," + y + "px)"
		const origin = track.site?.firing ? " · 发射格 " + track.site.firing : ""
		const water = track.site?.water && track.site.water !== track.site.firing ? " · 入水格 " + track.site.water : ""
		item.querySelector("title").textContent = (track.count ? "鱼雷 " + track.count + " 枚" : "鱼雷 · 数量未记录") + origin + water
	}
	for (const [id, item] of trackEls) {
		if (!activeTracks.has(id)) { item.remove(); trackEls.delete(id) }
	}
	const contacts = playback ? model.torpedoContacts
		: view.state === "gunnery" ? view.torpedoCombat?.contacts : []
	for (const cell of new Set((contacts || []).map((contact) => contact.position))) {
		const [cx, cy] = pixel(cell)
		wakes.push(svg("circle", { cx, cy, r: 20, class: "torpedo-contact-ring" }))
	}
	document.getElementById("torpedo-wakes").replaceChildren(...wakes)
	trackLayer.querySelectorAll(".weather-marker").forEach((item) => item.remove())
	for (const marker of model.markers) {
		const [x, y] = pixel(marker.position)
		const icon = { storm: ["暴风雨", 24], squall: ["雨飑", 44], star_shell: ["照明弹", 55], smoke: ["烟幕", 15] }[marker.kind]
		if (!icon) continue
		const circle = svg("circle", { class: "weather-marker " + marker.kind, cx: x, cy: y, r: icon[1] })
		const label = svg("title", {})
		label.textContent = icon[0]
		circle.append(label)
		trackLayer.prepend(circle)
	}
}

function add(parent, tag, text, className) {
	const element = document.createElement(tag)
	if (text !== null) element.textContent = text
	if (className) element.className = className
	parent.append(element)
	return element
}
function button(parent, text, action, className) {
	const element = add(parent, "button", text, className)
	element.type = "button"
	element.addEventListener("click", action)
	return element
}
function safeSubmit(payload) {
	if (!playback && !liveAnimationStage && view.actions?.submit) send_action("submit", ["orders", { ...payload, stage }])
}
function row(parent, ship, detail) {
	return button(parent, ship.name + "　" + detail, () => {
		selected = ship.id
		on_update()
	}, "ship-row" + (selected === ship.id ? " current" : ""))
}
function pick(parent, label, options, value, change) {
	const wrapper = add(parent, "label", label)
	const input = add(wrapper, "select", null)
	input.setAttribute("aria-label", label)
	for (const [key, text] of options) {
		const option = add(input, "option", text)
		option.value = key
	}
	input.value = value
	input.addEventListener("change", () => change(input.value))
	return input
}
function showSetup(panel, own) {
	add(panel, "p", "调整领舰、旗舰、备用旗舰和间距，双方封存后部署纵队。")
	const names = new Map(own.map((ship) => [ship.id, ship]))
	for (const [index, group] of view.formations.entries()) {
		const set = add(panel, "fieldset", null, "formation")
		add(set, "legend", "第 " + (index + 1) + " 编队")
		const draft = drafts[group.id] ||= {
			leader: group.leader, flagship: group.flagship, reserve: group.reserve,
			spacing: group.spacing, heading: group.heading,
		}
		const members = group.members.map((id) => [id, names.get(id)?.name || id])
		add(set, "p", members.map(([, name]) => name).join(" · "))
		if (members.some(([id]) => names.get(id)?.position)) {
			pick(set, "领舰", members.filter(([id]) => names.get(id)?.position), draft.leader, (id) => { draft.leader = id })
			pick(set, "朝向", [1,2,3,4,5,6].map((n) => [n, String(n)]), draft.heading, (n) => { draft.heading = Number(n) })
			pick(set, "间距", [[1,"1 格"],[2,"2 格"]], draft.spacing, (n) => { draft.spacing = Number(n) })
		}
		pick(set, "旗舰", members, draft.flagship, (id) => { draft.flagship = id })
		if (members.length > 1) pick(set, "备用旗舰", members, draft.reserve, (id) => { draft.reserve = id })
	}
	button(panel, "封存编队初设", () => safeSubmit({ formations: drafts }), "primary")
}
function suggested(ship, group, own) {
	const members = group ? own.filter((entry) => group.members.includes(entry.id) && entry.position && !entry.sunk && !detachDrafts.has(entry.id)) : [ship]
	return String(Math.max(0, ...members.map((entry) => entry.minSpeed)))
}
function showMovement(panel, own) {
	const groups = new Map(view.formations.map((group) => [group.leader, group]))
	const ships = own.filter((ship) => ship.position && !ship.sunk && (view.mode === "classic" || groups.has(ship.id)))
	const defaultPlan = (ship) => suggested(ship, groups.get(ship.id), own)
	add(panel, "p", view.mode === "formation"
		? "为各领舰填写航路。队员按顺序尾随，须满足全队航速。"
		: "逐舰选择航路。数字为前进格数，P / S 为左 / 右转 60°，PP / SS 为 120°。")
	const list = add(panel, "div", null, "ship-list")
	for (const ship of ships) {
		const group = groups.get(ship.id)
		row(list, ship, (group ? "领舰 · " : "") + ship.position + " · " + (drafts[ship.id] ?? defaultPlan(ship)))
	}
	const ship = ships.find((entry) => entry.id === selected) || ships[0]
	if (ship) {
		const group = groups.get(ship.id)
		const wrap = add(panel, "label", ship.name + "航路", "course")
		const input = add(wrap, "input", null)
		input.type = "text"
		input.autocomplete = "off"
		input.maxLength = 64
		input.value = drafts[ship.id] ?? defaultPlan(ship)
		const editPlan = () => {
			aiDraftKeys.delete(ship.id)
			drafts[ship.id] = input.value
			queueMovementPreview()
		}
		input.addEventListener("input", editPlan)
		add(panel, "p", "朝向 " + ship.heading + " · 航速 " + ship.minSpeed + " 至 " + ship.maxSpeed + " MF"
			+ (group?.interrupted ? " · 指挥中断，本回合直航" : ""), "muted")
		const keys = add(panel, "div", null, "actions")
		for (const [token, name] of [["1","前进 1"],["P","左 60°"],["S","右 60°"],["PP","左 120°"],["SS","右 120°"]]) {
			button(keys, name, () => {
				const current = input.value.replace(/^0$/, "")
				const digits = current.match(/\d+$/)
				input.value = token === "1" && digits ? current.slice(0, -digits[0].length) + (Number(digits[0]) + 1) : current + token
				editPlan()
			})
		}
		button(keys, "清空", () => { input.value = "0"; editPlan() })
		if (group && group.members.length > 1) {
			const members = own.filter((entry) => entry.id !== ship.id && group.members.includes(entry.id) && entry.position && !entry.sunk)
			const setup = add(panel, "details", null, "detach-choices")
			setup.open = members.some((entry) => detachDrafts.has(entry.id))
			add(setup, "summary", "共同航速 / 脱队")
			for (const member of members) {
				const label = add(setup, "label", null)
				const box = add(label, "input", null)
				box.type = "checkbox"
				box.checked = detachDrafts.has(member.id)
				add(label, "span", member.name + " · " + member.minSpeed + "–" + member.maxSpeed + " MF · 永久脱队")
				box.addEventListener("change", () => {
					aiDetachKeys.delete(member.id)
					if (box.checked) detachDrafts.add(member.id)
					else detachDrafts.delete(member.id)
					queueMovementPreview()
				})
			}
		}
	}
	button(panel, "封存移动计划", () => {
		const plans = Object.fromEntries(ships.map((ship) => [ship.id, drafts[ship.id] ?? defaultPlan(ship)]))
		safeSubmit({ plans, detachments: [...detachDrafts] })
	}, "primary")
}
function showWeapons(panel, own) {
	const available = own.filter((ship) => ship.position && !ship.sunk)
	const current = available.find((ship) => ship.id === selected) || available[0]
	const torpedo = view.state === "torpedo"
	const list = add(panel, "div", null, "ship-list")
	for (const ship of available) {
		const orders = Object.values(drafts).filter((order) => order.ship_id === ship.id)
		row(list, ship, orders.length ? "已填 " + orders.length + " 项" : torpedo ? "鱼雷 " + ship.torpedoAmmo : "未分配")
	}
	if (current && torpedo) {
		const choices = view.launchOptions[current.id]
		add(panel, "p", current.name)
		if (!choices) add(panel, "p", "本舰当前没有可用的鱼雷发射计划。", "muted")
		else {
			add(panel, "p", "舰船先完成该区间动作，鱼雷从之后的可动区间开始走格。", "muted")
			for (const launcher of current.launchers || []) {
				if (launcher.destroyed || !launcher.loaded || launcher.reloadTurns) continue
				const key = current.id + "/" + launcher.id
				const set = add(panel, "fieldset", null, "formation")
				add(set, "legend", launcher.id + " · " + launcher.loaded + " 枚")
				const previous = drafts[key]
				const mf = pick(set, "发射点", choices.points.map((point) => [point.mf,
					(point.mf === 0 ? "开动前" : "第 " + point.mf + " MF · 区间 " + point.interval) + " · " + point.hex]),
					previous?.mf ?? 0, () => {})
				const setting = pick(set, "雷速", choices.settings.map((option, index) => [index,
					option.speed.join("/") + " · 射程 " + option.range]), previous?.setting ?? 0, () => {})
				const count = pick(set, "数量", Array.from({ length: launcher.loaded }, (_, index) => [index + 1, String(index + 1)]),
					previous?.count ?? launcher.loaded, () => {})
				const controls = add(set, "div", null, "actions")
				for (const side of launcher.arcs) {
					if (side !== "port" && side !== "starboard") continue
					for (const angle of ["A", "B", "X", "Y"]) {
						button(controls, (side === "port" ? "左舷 " : "右舷 ") + angle, () => {
							aiDraftKeys.delete(key)
							drafts[key] = { ship_id: current.id, launcher_id: launcher.id, count: Number(count.value),
								mf: Number(mf.value), setting: Number(setting.value), launch_side: side, launch_angle: angle }
							on_update()
						}, previous?.launch_side === side && previous?.launch_angle === angle ? "current" : "")
					}
				}
				if (previous) button(set, "取消本发射器命令", () => { delete drafts[key]; on_update() })
			}
		}
	}
	if (current && !torpedo) {
		const names = new Map(view.ships.map((ship) => [ship.id, ship.name]))
		const weapon = view.weaponOptions
		add(panel, "p", current.name + " · 可用炮击目标")
		const options = add(panel, "div", null, "actions")
		const lights = new Set(Object.values(lightDrafts).map((beam) => beam.target_id))
		for (const aim of weapon?.gunnery[current.id] || []) {
			const label = (names.get(aim.target_id) || aim.target_id) + " · " + aim.firepower + " GF"
			const item = button(options, label, () => {
				aiDraftKeys.delete(current.id)
				drafts[current.id] = { ship_id: current.id, target_id: aim.target_id, mount_ids: aim.mount_ids }
				on_update()
			}, drafts[current.id]?.target_id === aim.target_id ? "current" : "")
			item.disabled = aim.requiresLight && !lights.has(aim.target_id)
			if (item.disabled) item.title = "此目标须先安排探照灯"
		}
		if (!options.children.length) add(options, "span", "当前没有合法炮击目标。", "muted")
		if (drafts[current.id]) button(options, "撤掉炮击", () => { aiDraftKeys.delete(current.id); delete drafts[current.id]; on_update() })
		if (view.options.searchlights) {
			const beams = add(panel, "fieldset", null, "formation")
			add(beams, "legend", "探照灯")
			const setup = add(beams, "div", null, "actions")
			for (const target of weapon?.searchlights[current.id] || []) {
				button(setup, "照射 " + (names.get(target) || target), () => {
					aiLightKeys.delete(current.id)
					lightDrafts[current.id] = { ship_id: current.id, target_id: target }
					on_update()
				}, lightDrafts[current.id]?.target_id === target ? "current" : "")
			}
			if (lightDrafts[current.id]) button(setup, "撤掉照射", () => { aiLightKeys.delete(current.id); delete lightDrafts[current.id]; on_update() })
			if (!setup.children.length) add(setup, "span", "当前没有可照射的目标。", "muted")
		}
		showNightOptions(panel, current)
	}
	if (torpedo && view.revealOptions?.length) {
		const fish = add(panel, "fieldset", null, "formation")
		add(fish, "legend", "主动揭示己方鱼雷")
		for (const notice of view.revealOptions) optionCheck(fish, notice.position, revealDrafts, notice.id)
	}
	button(panel, torpedo ? "封存鱼雷命令" : "封存炮击命令", () => {
		const orders = Object.values(drafts)
		safeSubmit(torpedo ? { torpedoes: orders, reveals: [...revealDrafts] } : {
			gunnery: orders, searchlights: Object.values(lightDrafts), smoke: [...smokeDrafts], illumination: Object.values(flareDrafts),
		})
	}, "primary")
}
function optionCheck(parent, label, set, key) {
	const row = add(parent, "label", null, "auto-fill")
	const control = add(row, "input", null)
	control.type = "checkbox"
	control.checked = set.has(key)
	add(row, "span", label)
	control.addEventListener("change", () => {
		if (control.checked) set.add(key)
		else set.delete(key)
	})
}
function showNightOptions(panel, current) {
	const legal = view.nightActions
	if (!legal) return
	if (legal.smoke.includes(current.id)) optionCheck(panel, "本舰施放烟幕", smokeDrafts, current.id)
	const groups = legal.illumination[current.id] || []
	if (!groups.length) return
	const block = add(panel, "fieldset", null, "formation")
	add(block, "legend", "下回合照明弹")
	const draft = flareDrafts[current.id]
	const chosen = pick(block, "炮位", groups.map((item, index) => [index,
		item.mount + (item.broadside ? " · " + (item.broadside === "port" ? "左舷" : "右舷") : "")]),
		Math.max(0, groups.findIndex((item) => item.mount === draft?.mount && item.broadside === draft?.broadside)), () => {})
	const label = add(block, "label", "目标格")
	const input = add(label, "input", null)
	input.type = "text"
	input.placeholder = "如 O14"
	input.value = draft?.hex || ""
	button(block, draft ? "更新照明弹" : "加入照明弹草稿", () => {
		const group = groups[Number(chosen.value)]
		const hexLabel = input.value.trim().toUpperCase()
		if (!group || !/^[A-Z]{1,5}[1-9][0-9]{0,2}$/.test(hexLabel)) {
			input.focus()
			return
		}
		flareDrafts[current.id] = { ship_id: current.id, hex: hexLabel, mount: group.mount, broadside: group.broadside }
		updatePanel()
	})
	if (draft) button(block, "撤掉照明弹", () => { delete flareDrafts[current.id]; updatePanel() })
}

function showReinforcement(panel) {
	const legal = view.reinforcementOptions
	for (const ship of legal?.ships || []) {
		const set = add(panel, "fieldset", null, "formation")
		add(set, "legend", ship.name)
		const occupied = new Set(Object.values(drafts).filter((order) => order.ship_id !== ship.id).map((order) => order.position))
		const exit = ["", "暂不入场"]
		const form = drafts[ship.id] || { position: "", heading: 6, speed: 0 }
		const choices = [exit, ...legal.entries.filter((entry) => !occupied.has(entry)).map((entry) => [entry, entry])]
		const store = () => {
			aiDraftKeys.delete(ship.id)
			if (form.position) drafts[ship.id] = { ship_id: ship.id, ...form }
			else delete drafts[ship.id]
		}
		pick(set, "入场格", choices, form.position, (value) => { form.position = value; store(); updatePanel() })
		pick(set, "朝向", [1,2,3,4,5,6].map((value) => [value, String(value)]), form.heading, (value) => { form.heading = Number(value); store() })
		pick(set, "航速", Array.from({ length: ship.maxSpeed + 1 }, (_, value) => [value, value + " MF"]), form.speed, (value) => { form.speed = Number(value); store() })
	}
	button(panel, legal ? "封存增援命令" : "确认阶段", () => safeSubmit({ reinforcements: Object.values(drafts) }), "primary")
}
function contactDescription(contact) {
	const kind = contact.kind === "edge_crossing" ? "对穿" : "同格"
	return "区间 " + contact.interval + " · " + contact.position + " · " + kind + "接触 · " + (contact.target || "未识别目标")
}

function showTorpedoCombat(panel, combat) {
	if (!combat) return
	const resolved = combat.results.length > 0
	const events = resolved ? combat.results : combat.contacts
	if (!events.length) return
	const section = add(panel, "section", null, "torpedo-combat")
	add(section, "h3", "第 " + combat.turn + " 回合 · " + (resolved ? "鱼雷判定" : "鱼雷接触"))
	if (!resolved) add(section, "p", "炮击封存后判定命中。", "muted")
	const list = add(section, "ul", null)
	for (const event of events) {
		const text = resolved
			? "区间 " + event.interval + " · " + (event.target || "未识别目标") + " · " +
				(event.hits ? "命中 " + event.hits + " 枚" : "未命中（0 枚）")
			: contactDescription(event)
		add(list, "li", text)
	}
}

function damageChips(parent, damage) {
	const chips = []
	if (damage.sunk) chips.push("沉没")
	if (damage.hull) chips.push("船体 −" + damage.hull)
	if (damage.speed) chips.push("航速损伤 " + damage.speed + " 格")
	if (damage.fire > 0) chips.push("火灾 +" + damage.fire)
	if (damage.fire < 0) chips.push("扑灭火灾 " + -damage.fire + " 处")
	if (damage.guns) chips.push("损毁炮位 " + damage.guns + " 座")
	if (damage.tubes) chips.push("损毁鱼雷发射器 " + damage.tubes + " 座")
	if (damage.radar) chips.push("雷达损毁")
	if (damage.fireControl) chips.push("火控损毁")
	if (damage.captain) chips.push("舰长阵亡")
	if (damage.gunsDisabled) chips.push("火炮故障 " + damage.gunsDisabled + " 回合")
	const list = add(parent, "div", null, "report-chips")
	for (const chip of chips) add(list, "span", chip)
}

function hitCountLabel(attack, torpedo) {
	return attack.hits ? "命中 " + attack.hits + (torpedo ? " 枚" : " 发") : "未命中"
}

function showAttackEffects(parent, attack, torpedo) {
	if (!attack.hits) return
	if (attack.damageHidden) {
		add(parent, "small", "目标损伤保密。", "muted")
	} else if (torpedo && attack.effects) {
		attack.effects.forEach((damage, index) => {
			const hit = add(parent, "div", null, "torpedo-hit-effect")
			add(hit, "small", "第 " + (index + 1) + " 枚" + (damage ? "" : " · 无新增损伤"))
			if (damage) damageChips(hit, damage)
		})
	} else if (torpedo) {
		add(parent, "small", "旧战报仅保存命中数。", "muted")
	} else if (attack.damage) {
		damageChips(parent, attack.damage)
	} else {
		add(parent, "small", "无新增损伤。", "muted")
	}
}

function showTorpedoOutcomes(dialog, torpedoes) {
	const section = add(dialog, "section", null, "report-torpedoes")
	add(section, "h3", "鱼雷效果")
	if (!torpedoes.length) {
		add(section, "p", "没有可见鱼雷判定。", "muted")
		return
	}
	const list = add(section, "ul", null)
	for (const attack of torpedoes) {
		const item = add(list, "li", null)
		add(item, "b", (attack.source || "未识别发射舰") + " → " + (attack.target || "未识别目标"))
		add(item, "p", "脉冲 " + attack.interval + (attack.roll == null ? "" : " · 骰值 " + attack.roll) +
			" · " + hitCountLabel(attack, true))
		showAttackEffects(item, attack, true)
	}
}

function showTurnReport(report, page) {
	const dialog = document.getElementById("turn_report")
	const gunnery = page === "gunnery"
	dialog.replaceChildren()
	const heading = add(dialog, "div", null, "report-heading")
	const title = add(heading, "h2", "第 " + report.turn + " 回合 · " + (gunnery ? "炮击与鱼雷战果" : "回合损伤"))
	title.id = "turn_report_title"
	button(heading, "关闭", () => dialog.close())
	const columns = add(dialog, "div", null, "report-columns")
	for (const side of report.side === "allies" ? ["allies", "axis"] : ["axis", "allies"]) {
		const column = add(columns, "section", null, "report-side " + side)
		const label = report.side ? (side === report.side ? "我方" : "敌方") : (side === "axis" ? "轴心" : "同盟")
		const rows = (gunnery ? report.salvos : report.damage).filter((row) => row.side === side)
		add(column, "h3", label + (gunnery ? "炮击" : "损伤"))
		if (!gunnery && report.hiddenDamage && report.side !== side) {
			add(column, "p", "按隐藏损伤规则保密。", "muted")
			continue
		}
		if (gunnery) add(column, "p", rows.length + " 次齐射 · " + rows.reduce((hits, row) => hits + row.hits, 0) + " 发命中", "muted")
		if (!rows.length) {
			add(column, "p", gunnery ? "没有可见炮击记录。" : "没有可见损伤变化。", "muted")
			continue
		}
		const list = add(column, "ul", null)
		for (const row of rows) {
			const item = add(list, "li", null)
			if (gunnery) {
				add(item, "b", (row.source || "未识别舰船") + " → " + row.target)
				const roll = row.caliber === null ? "" : row.caliber + " 英寸 · 火力 " + row.firepower + " · 修正 " + row.modifier + " · 骰值 " + row.adjusted + " · "
				add(item, "p", roll + hitCountLabel(row, false))
				showAttackEffects(item, row, false)
			} else {
				add(item, "b", row.name)
				add(item, "p", "船体 " + row.hull + " / " + row.maxHull + " · 火灾 " + row.fire + " 处")
				damageChips(item, row.change)
				if (displayBoard().ships.some((ship) => ship.id === row.id)) {
					button(item, "查看舰况", () => {
						dialog.close()
						selected = row.id
						on_update()
						const card = document.querySelector(".ship-card")
						if (card) {
							card.open = true
							card.scrollIntoView({ block: "nearest" })
							card.querySelector("summary").focus({ preventScroll: true })
						}
					})
				}
			}
		}
	}
	if (gunnery) showTorpedoOutcomes(dialog, report.torpedoes || [])
	const footer = add(dialog, "div", null, "report-footer")
	const next = gunnery
		? button(footer, "查看回合损伤", () => showTurnReport(report, "damage"), "primary")
		: button(footer, "确认损伤", () => dialog.close(), "primary")
	if (!gunnery) button(footer, "返回战果", () => showTurnReport(report, "gunnery"))
	if (!dialog.open) dialog.showModal()
	dialog.scrollTop = 0
	next.focus({ preventScroll: true })
}

function updatePanel() {
	const panel = document.getElementById("command_panel")
	const own = view.ships.filter((ship) => ship.side === (player === "Axis" ? "axis" : player === "Allies" ? "allies" : ""))
	const savedScroll = panel.scrollTop
	panel.replaceChildren()
	add(panel, "p", view.scenario.title + " · " + (view.mode === "formation" ? "编队" : "经典"), "muted")
	if (view.opponent) {
		const { bot, styleLabel, difficultyLabel } = view.opponent
		add(panel, "p", "单人 PvE · " + (bot === "Axis" ? "轴心" : "同盟") + " AI · " + difficultyLabel + " · " + styleLabel, "muted")
	}
	if (view.options.practice) add(panel, "p", "开放海域练习", "practice-note")
	add(panel, "h2", liveAnimationStage ? "同步移动动画" : playback ? "同步移动回看" : view.state === "game_over" ? "终局" : phases[view.state] || "")
	const help = add(panel, "details", null, "clock-help")
	add(help, "summary", "八脉冲移动表")
	const explanation = Object.entries(view.intervalTable)
		.map(([speed, ticks]) => speed + " MF　" + (ticks.length ? ticks.join("、") : "原地"))
	add(help, "pre", explanation.join("\n"))
	if (!playback) {
		add(panel, "p", "回合 " + view.turn + " / " + view.maxTurns + (view.visibility ? " · 能见度 " + view.visibility + " 格" : ""), "muted")
		if (view.error) add(panel, "p", view.error, "order-error")
		for (const notice of view.reinforcementNotices || []) add(panel, "p", notice, "draft-notice")
	}
	const inspector = add(panel, "section", null)
	inspector.id = "ship-inspector"
	updateShipInspector()
	if (!liveAnimationStage) showTorpedoCombat(panel, playback ? playback.combat : view.torpedoCombat)
	const report = playback ? playback.turnReport : view.turnReport
	if (!liveAnimationStage && report) {
		const controls = add(panel, "div", null, "report-access")
		button(controls, "炮击与鱼雷战果", () => showTurnReport(report, "gunnery"))
		button(controls, "回合损伤", () => showTurnReport(report, "damage"))
	}
	if (!playback && view.score) add(panel, "p", "轴心 " + view.score.axis + " : " + view.score.allies + " 同盟", "score")
	if (liveAnimationStage) {
		add(panel, "p", playback ? "动画结束后进入炮击命令。" : "正在加载双方已经封存的移动结果。")
		if (!playback) button(panel, "跳过动画", endPlayback, "primary")
	} else if (playback) {
		button(panel, "回到实时命令", () => { endPlayback(); updatePanel() }, "primary")
	} else if (view.state === "game_over") {
		add(panel, "p", view.prompt)
		if (view.report) {
			const report = add(panel, "details", null)
			add(report, "summary", "查看完整裁决记录")
			add(report, "pre", view.report.join("\n"))
		}
	} else if (view.actions?.undo) {
		add(panel, "p", "已封存，等待对方。")
		button(panel, "收回本阶段命令", () => send_action("undo"))
	} else if (view.actions?.submit) {
		if (view.state === "formation_setup") showSetup(panel, own)
		if (["reinforcement", "movement", "torpedo", "gunnery"].includes(view.state) &&
			(view.state !== "reinforcement" || view.reinforcementOptions)) {
			pick(panel, "辅助 AI", (view.assistantProfiles || [{ id: "balanced", label: "均衡" }])
				.map((profile) => [profile.id, profile.label]), aiProfile, (profile) => {
					aiProfile = profile
					cleanAssistantDraft()
					maybeAutoFill()
					queueMovementPreview()
					updateOverlays()
				})
			button(panel, draftPending ? "正在生成草稿…" : "AI 填入空白命令", askDraft, "assistant-button").disabled = !!draftPending
			const auto = add(panel, "label", null, "auto-fill")
			const toggle = add(auto, "input", null)
			toggle.type = "checkbox"
			toggle.checked = autoFill
			add(auto, "span", "每阶段自动填草稿")
			toggle.addEventListener("change", () => {
				autoFill = toggle.checked
				if (autoFill) maybeAutoFill()
			})
			if (draftNotice) add(panel, "p", draftNotice, "draft-notice")
		}
		if (view.state === "reinforcement") showReinforcement(panel)
		if (view.state === "movement") showMovement(panel, own)
		if (view.state === "torpedo" || view.state === "gunnery") showWeapons(panel, own)
	} else add(panel, "p", "观战中。终局后可查看完整裁决记录。")
	panel.scrollTop = savedScroll
}

function on_log(text) {
	const element = document.createElement("div")
	element.textContent = text
	return element
}
