// The screen: draws the dashboard, takes clicks, saves the game, and talks to Toki.
import { ACHIEVEMENT_ICONS, ACHIEVEMENTS, CHALLENGE_REWARDS, CHALLENGES, COOLING, GUIDE, PERKS, POWER, STAFF, TIERS, UPGRADES } from "./data.js";
import {
  allowed, applyOffline, beginRun, buy, buyPerk, buyUpgrade, canExit, challengeDef, click, costFor, dailyOf, dayNumber, derive, deserialize, endChallenge,
  exit, exitNeeds, exitShares, freeShares, growthOf, hasRule, incidentAction, incidentDef, sell, sellValue, maxAffordable, milestoneMult, newState,
  nextMilestone, perkCost, perkLevels, perkOpen, priceMult, rulesOf, runRng, score, serialize, shareBonus, slaTier, startChallenge, TEMP_HOT, TEMP_OK,
  tick, upgradeCost, upgradeOffered,
} from "./sim.js";
import { browserLang, FLAVOR, getLang, setLang, t, upgradeText } from "./i18n.js";
import { degrees, duration, money, num, percent, price, uptime, watts } from "./format.js";
import { createChart, createGauge } from "./chart.js";
import { createScene } from "./scene.js";
import { isMuted, play, setMuted } from "./audio.js";

const KEY = "localhost.save";
const LISTS = { hw: TIERS, pw: POWER, cl: COOLING, st: STAFF };
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
/** Small line icons, drawn like the ones dashboards use. */
const ICONS = {
  check: '<circle cx="8" cy="8" r="6.3"/><path d="M5.3 8.2l1.9 1.9 3.6-3.9"/>',
  warn: '<path d="M8 2.2l6.3 11H1.7z"/><path d="M8 6.6v3.1M8 11.7v.1"/>',
  cross: '<circle cx="8" cy="8" r="6.3"/><path d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"/>',
  bell: '<path d="M4 11V7.5a4 4 0 0 1 8 0V11l1.2 1.5H2.8z"/><path d="M6.6 14a1.5 1.5 0 0 0 2.8 0"/>',
  star: '<path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/>',
  sound: '<path d="M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5z"/><path d="M10.5 6a3 3 0 0 1 0 4M12.3 4.2a5.5 5.5 0 0 1 0 7.6"/>',
  mute: '<path d="M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5z"/><path d="M11 6.2l3 3.6M14 6.2l-3 3.6"/>',
  moon: '<path d="M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7z"/>',
  flag: '<path d="M3.5 14.5V2"/><path d="M3.5 2.6h8.8l-2 3.2 2 3.2H3.5"/>',
};
function icon(name, size = 16) {
  const span = el("span", "ico");
  span.innerHTML = `<svg viewBox="0 0 16 16" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
  return span;
}

/** Inside Toki the game runs in a frame, and Toki shows achievements itself. */
const inToki = window.parent !== window;

/** Your own company. While a challenge runs, `state` is the challenge's company and this one waits. */
let home;
let state;
let d;
let tab = "hw";
/** Whether the shop sells instead of buys. Not saved: a new visit starts by buying. */
let selling = false;
let paused = false;
let last = performance.now();
/** What the last alert ended with, shown for a few seconds */
let outcome = null;
let lastStage = null;
let scene;

// ----- Saving -----

function load() {
  let text = null;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    /* storage is blocked: the game still runs, it just can't save */
  }
  home = text ? deserialize(text) : newState();
  state = home.run ?? home;
  return !!text;
}
function save() {
  try {
    localStorage.setItem(KEY, serialize(home));
  } catch {
    /* full or blocked */
  }
}

// ----- Toki: high scores and achievements (outside Toki these do nothing) -----

const sent = { score: -1, streak: 0, speedrun: 0, at: 0 };
function report(force = false) {
  const toki = window.toki;
  if (!toki?.score) return;
  const now = Date.now();
  if (!force && now - sent.at < 30_000) return;
  sent.at = now;
  const points = score(home);
  if (points > sent.score) {
    sent.score = points;
    toki.score(points);
  }
  const streak = Math.floor(home.stats.bestStreak) * 1000;
  if (streak > sent.streak && (force || streak >= sent.streak + 10_000)) {
    sent.streak = streak;
    toki.score(streak, "streak");
  }
  if (home.stats.speedrun && home.stats.speedrun !== sent.speedrun) {
    sent.speedrun = home.stats.speedrun;
    toki.score(home.stats.speedrun, "speedrun");
  }
}
const achieved = (id) => window.toki?.achievement?.(id);
/** A moment for the game's stats on Toki (how far players get). Names are listed in the README. */
const moment = (name) => window.toki?.event?.(name);
/** Stages worth a moment of their own. */
const STAGE_MOMENTS = { basement: "stage-basement", colo: "stage-colo", hyperscale: "stage-hyperscale", orbit: "stage-orbit", universe: "stage-universe", home: "stage-home" };
/** The guide steps worth a moment of their own. */
const GUIDE_MOMENTS = { click: "guide-click", pi: "guide-buy", power: "guide-power", alert: "guide-alert" };

// ----- Small things: log, toasts -----

function log(level, text) {
  const list = $("log");
  const li = el("li", level);
  const time = new Date().toLocaleTimeString(getLang() === "de" ? "de-CH" : "en-GB", { hour12: false });
  li.append(el("time", null, time), el("b", null, { info: "INFO", ok: "OK", warn: "WARN", crit: "CRIT" }[level]), el("span", null, text));
  list.prepend(li);
  while (list.children.length > 80) list.lastChild.remove();
}

function toast(text) {
  const box = el("div", "toast");
  box.append(icon("check"), el("span", null, text));
  // Just under the toolbar, whatever its height (it grows on phones and during a challenge).
  $("toasts").style.top = `${Math.max(8, document.querySelector(".toolbar").getBoundingClientRect().bottom + 8)}px`;
  $("toasts").append(box);
  // Never a tower of them: the oldest make room.
  while ($("toasts").children.length > 3) $("toasts").firstChild.remove();
  setTimeout(() => box.remove(), 5000);
}

function status(node, level, text) {
  // Nothing changed: leave the page alone (this runs four times a second).
  if (node.dataset.now === `${level}|${text}`) return;
  node.dataset.now = `${level}|${text}`;
  node.className = `sub status ${level}`;
  node.textContent = "";
  node.append(icon({ good: "check", warn: "warn", serious: "warn", crit: "cross" }[level], 14), el("span", null, text));
}
const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};

// ----- Events from the rules -----

function handle(events) {
  for (const e of events) {
    const title = e.id && e.type !== "achievement" ? t(`inc.${e.id}.title`) : "";
    if (e.type === "incident") {
      outcome = null;
      play(e.good ? "chance" : "alert");
      log(e.good ? "info" : "warn", t(e.good ? "log.chance" : "log.alert", { title }));
    } else if (e.type === "resolved") {
      if (e.how === "auto") {
        log("ok", t("log.auto", { title }));
        outcome = { kind: "good", title, text: t("log.auto", { title }), until: Date.now() + 6000 };
      } else {
        const text = t(`inc.${e.id}.${e.how === "lucky" ? "lucky" : "ok"}`);
        log("ok", t("log.resolved", { text, v: money(e.reward) }));
        outcome = { kind: "good", title, text, extra: e.reward ? `+${money(e.reward)}` : "", until: Date.now() + 7000 };
      }
      play("solved");
      save();
    } else if (e.type === "failed") {
      const text = t(`inc.${e.id}.fail`);
      const more = [e.outage ? t("log.outage", { t: duration(e.outage) }) : "", e.lost ? t("log.lost", { v: money(e.lost) }) : ""].filter(Boolean).join(" ");
      log("crit", `${t("log.failed", { text })} ${more}`.trim());
      outcome = { kind: "crit", title, text, extra: e.lost ? `−${money(e.lost)}` : "", until: Date.now() + 8000 };
      play("failed");
      save();
    } else if (e.type === "missed") {
      log("info", t("log.missed", { title }));
    } else if (e.type === "recovered") {
      play("back");
      log("ok", t("log.recovered"));
    } else if (e.type === "achievement") {
      achieved(e.id);
      // Earned in a challenge: it's yours all the same.
      if (!home.ach.includes(e.id)) home.ach.push(e.id);
      play("achievement");
      const name = t(`ach.${e.id}.name`);
      if (!inToki) toast(t("toast.ach", { name }));
    } else if (e.type === "guide") {
      play("buy");
      log("ok", t("log.guide", { name: t(`guide.${e.id}.title`), v: money(e.reward) }));
      if (GUIDE_MOMENTS[e.id]) moment(GUIDE_MOMENTS[e.id]);
      if (e.done) {
        moment("guide-done");
        toast(t("guide.done"));
      }
      alertKey = "";
    } else if (e.type === "challenge-won" || e.type === "challenge-lost") {
      finishRun(false);
    }
  }
}

// ----- Drawing -----

function texts() {
  document.documentElement.lang = getLang();
  for (const n of document.querySelectorAll("[data-t]")) n.textContent = t(n.dataset.t);
  $("c-rev").setAttribute("aria-label", t("chart.revenue"));
  for (const n of document.querySelectorAll("[data-icon]")) n.replaceChildren(...icon(n.dataset.icon).childNodes);
  $("btn-chal").title = t("top.chal");
  drawSound();
  shopKey = "";
  alertKey = "";
}

function drawSound() {
  const b = $("btn-sound");
  b.textContent = "";
  b.append(icon(isMuted() ? "mute" : "sound"));
  b.setAttribute("aria-label", t(isMuted() ? "top.sound.off" : "top.sound.on"));
  b.title = b.getAttribute("aria-label");
  b.setAttribute("aria-pressed", String(!isMuted()));
}

/** Challenges open once your company has earned a million, or after its first sale. */
const challengesOpen = () => home.totalEarned >= 1e6 || home.stats.exits > 0 || home.wins.length > 0 || !!home.run;

function drawTop() {
  $("money").textContent = money(state.money);
  $("rate").textContent = `+${t("unit.persec", { v: money(d.rate) })}`;
  $("stage").textContent = t(`stage.${d.stage}`);
  const run = state.ch;
  // Selling makes sense once there is something to sell; nobody sells a challenge.
  $("btn-exit").hidden = !!run || !(home.totalEarned >= 1e5 || home.stats.exits > 0);
  $("btn-exit").classList.toggle("ready", canExit(state));
  $("btn-chal").hidden = !!run || !challengesOpen();
  $("away-chip").hidden = !!run;
  if (challengesOpen() && !home.chOpen) {
    home.chOpen = true;
    log("info", t("log.chal.open"));
    toast(t("log.chal.open"));
    moment("challenges-open");
  }
  $("btn-chal").classList.toggle("ready", challengesOpen() && home.daily.won !== dayNumber());
  drawRun();
  if (lastStage && lastStage !== d.stage && d.stageIndex > 0) {
    const stage = t(`stage.${d.stage}`);
    log("info", t("log.stage", { stage }));
    toast(t("log.stage", { stage }));
    play("upgrade");
    if (!run && STAGE_MOMENTS[d.stage]) moment(STAGE_MOMENTS[d.stage]);
  }
  lastStage = d.stage;
}

/** The name of a challenge (the daily one has its own). */
const chalName = (id) => t(id === "daily" ? "daily.title" : `ch.${id}.name`);
/** A challenge's rules as short text. */
const rulesText = (rules) => rules.map((r) => t(`rule.${r}`)).join(" · ");

/** The bar under the toolbar while a challenge runs: its goal, and the clock. */
function drawRun() {
  const ch = state.ch;
  $("runbar").hidden = !ch;
  document.body.classList.toggle("in-run", !!ch);
  if (!ch) return;
  // The daily challenge is known by its rules; the others by their name.
  const daily = ch.id === "daily";
  setText($("run-kind"), t(daily ? "daily.title" : "run.chal"));
  setText($("run-name"), daily ? rulesText(ch.rules) : chalName(ch.id));
  setText($("run-rules"), daily ? "" : rulesText(ch.rules));
  $("run-rules").title = ch.rules.map((r) => t(`rule.${r}.desc`)).join(" ");
  setText($("run-goal"), t("run.goal", { a: money(Math.min(state.runEarned, ch.goal)), b: price(ch.goal) }));
  $("run-bar").style.width = `${Math.min(100, (state.runEarned / ch.goal) * 100)}%`;
  setText($("run-time"), clock(ch.time));
}
/** A time to the tenth of a second: 4:05.3, or 1:04:05 for long ones. */
function clock(seconds) {
  const s = Math.max(0, seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h) return `${h}:${String(m).padStart(2, "0")}:${String(Math.floor(sec)).padStart(2, "0")}`;
  const text = `${m}:${sec.toFixed(1).padStart(4, "0")}`;
  return getLang() === "de" ? text.replace(".", ",") : text;
}

/** The colour a stat wears: green when all is well. */
const COLOR = { good: "#73bf69", warn: "#fade2a", serious: "#ff9830", crit: "#f2495c" };
let revColor = COLOR.good;
const gauges = {};

function drawTiles() {
  $("rev-value").textContent = t("unit.persec", { v: money(d.rate) });
  revColor = state.outage > 0 ? COLOR.crit : d.rate < d.nominal * 0.999 ? COLOR.serious : COLOR.good;
  $("rev-value").style.color = revColor;
  setText($("rev-sub"), t("sla.mult", { m: num(d.sla, true) }));

  gauges.power.set(d.load / 1.25, percent(d.load));
  gauges.temp.set((state.temp - 15) / 45, degrees(state.temp));
  setText($("power-sub"), t("power.of", { a: watts(d.draw), b: watts(d.powerCap) }));
  if (d.load > 1) status($("power-status"), "crit", t("power.over"));
  else if (d.load > 0.85) status($("power-status"), "warn", t("power.tight"));
  else status($("power-status"), "good", t("power.ok"));

  setText($("temp-sub"), t("temp.cooling", { p: percent(d.coolLoad) }));
  $("temp-sub").title = t("power.of", { a: watts(Math.min(d.draw, d.powerCap)), b: watts(d.coolCap) });
  if (state.temp >= TEMP_HOT - 5) status($("temp-status"), "crit", t("temp.crit"));
  else if (state.temp > TEMP_OK) status($("temp-status"), "serious", t("temp.hot"));
  else if (state.temp > TEMP_OK - 4) status($("temp-status"), "warn", t("temp.warm"));
  else status($("temp-status"), "good", t("temp.ok"));

  $("uptime-value").textContent = uptime(state.uptime);
  const tier = slaTier(state.uptime);
  const level = tier === 0 ? (state.uptime < 0.95 ? "crit" : "serious") : tier === 1 ? "warn" : "good";
  $("uptime-value").style.color = COLOR[level];
  status($("uptime-status"), level, t(`sla.${tier}`));
  $("uptime-streak").textContent = t("uptime.streak", { t: duration(state.stats.streak) });
  setText($("away"), t("uptime.away", { p: percent(d.awayShare), h: d.awayHours }));
  $("away-chip").title = t("uptime.away.hint");
  setText($("ops-label"), t("uptime.ops", { p: percent(d.coverage) }));
  $("ops").title = t("uptime.ops.hint");
  $("ops-bar").style.width = `${Math.round(d.coverage * 100)}%`;
}

let alertKey = "";
let flip = false;
/**
 * When the alert card last changed. On a phone it comes up over the picture of the machines, where
 * a finger may be tapping away: for a moment (TAP_WAIT ms) its buttons let such a tap pass, so it
 * doesn't answer the alert. Dialogs do the same right after they open (see wire).
 */
let alertAt = 0;
const TAP_WAIT = 600;
function drawAlerts() {
  const box = $("alerts");
  const inc = state.incident;
  if (outcome && Date.now() > outcome.until) outcome = null;
  const key = state.outage > 0 ? "outage" : inc ? `inc:${inc.id}:${inc.total}` : outcome ? `out:${outcome.until}` : "none";
  if (key !== alertKey) {
    alertKey = key;
    alertAt = performance.now();
    box.textContent = "";
    if (state.outage > 0) {
      const card = el("div", "alert crit outage");
      const badge = el("span", "badge");
      badge.append(icon("cross", 14), el("span", null, t("alerts.outage")));
      // The title is the alert that caused it; without one it only repeats the badge.
      card.append(badge, el("h3", outcome ? null : "same", outcome?.title ?? t("alerts.outage")));
      if (outcome) card.append(el("p", null, [outcome.text, outcome.extra].filter(Boolean).join(" ")));
      // The countdown twice: in a sentence, and short for the slim bar of Toki's small window.
      card.append(el("p", "count"), el("span", "until"));
      box.append(card);
    } else if (inc) {
      const def = incidentDef(inc.id);
      flip = def.kind === "choice" && Math.random() < 0.5;
      const card = el("div", `alert ${def.good ? "chance" : "firing"}`);
      const badge = el("span", "badge");
      badge.append(icon(def.good ? "star" : "bell", 14), el("span", null, t(def.good ? "alerts.chance" : "alerts.firing")));
      card.append(badge, el("h3", null, t(`inc.${inc.id}.title`)), el("p", null, t(`inc.${inc.id}.desc`)));
      const bar = el("div", "timer");
      bar.append(el("i"));
      card.append(bar, el("p", "count"));
      const actions = el("div", "actions start");
      const options = def.kind === "choice" ? (flip ? [1, 0] : [0, 1]) : [0];
      options.forEach((opt, n) => {
        const b = el("button", `btn ${def.kind === "choice" ? "" : "primary"}`);
        b.type = "button";
        b.dataset.option = opt;
        b.append(el("kbd", null, String(n + 1)), el("span", "what", def.kind === "choice" ? t(`inc.${inc.id}.opt${opt}`) : t(`inc.${inc.id}.btn`)));
        if (def.kind === "mash") b.append(el("span", "progress"));
        actions.append(b);
      });
      card.append(actions);
      box.append(card);
    } else if (outcome) {
      const card = el("div", `alert done ${outcome.kind}`);
      const badge = el("span", "badge");
      badge.append(icon(outcome.kind === "good" ? "check" : "cross", 14), el("span", null, t(outcome.kind === "good" ? "alerts.resolved" : "alerts.failed")));
      card.append(badge, el("h3", null, outcome.title), el("p", null, [outcome.text, outcome.extra].filter(Boolean).join(" ")));
      box.append(card);
    } else {
      const p = el("p", "quiet");
      p.append(icon("check"), el("span", null, `${t("alerts.none")} ${t("alerts.none2")}`));
      box.append(p);
    }
  }
  if (state.outage > 0) {
    box.querySelector(".count").textContent = t("alerts.outage.desc", { t: duration(Math.ceil(state.outage)) });
    box.querySelector(".until").textContent = t("alerts.left", { t: duration(Math.ceil(state.outage)) });
  } else if (inc) {
    box.querySelector(".timer i").style.width = `${Math.max(0, (inc.left / inc.total) * 100)}%`;
    box.querySelector(".count").textContent = t("alerts.left", { t: duration(Math.ceil(inc.left)) });
    const progress = box.querySelector(".progress");
    if (progress) progress.textContent = t("alerts.clicks", { a: inc.clicks, b: inc.need });
  }
  $("p-alerts").classList.toggle("urgent", state.outage > 0 || (!!inc && !incidentDef(inc.id).good));
  $("p-alerts").classList.toggle("lucky", !!inc && !!incidentDef(inc.id).good);

  drawGuide(state.outage > 0 || !!inc || !!outcome);

  const fx = [];
  if (state.boost) fx.push(t("alerts.boost", { m: num(state.boost.rev), t: duration(Math.ceil(state.boost.left)) }));
  if (state.debuff) fx.push(t("alerts.debuff", { t: duration(Math.ceil(state.debuff.left)) }));
  setText($("effects"), fx.join(" · "));
}

/** The next of the first steps, where the alerts are when none fires. */
let guideKey = "";
function drawGuide(busy) {
  const box = $("guide");
  const step = GUIDE[state.guide];
  box.hidden = busy || !step || !!state.ch;
  if (box.hidden) return;
  const key = `${getLang()}|${state.guide}`;
  if (key !== guideKey) {
    guideKey = key;
    setText($("guide-step"), t("guide.step", { a: state.guide + 1, b: GUIDE.length }));
    setText($("guide-title"), t(`guide.${step.id}.title`));
    setText($("guide-text"), t(`guide.${step.id}.text`));
    setText($("guide-reward"), t("guide.reward", { v: money(step.reward) }));
    $("btn-guide-go").hidden = !step.go;
    $("guide-meter").hidden = !step.need;
  }
  if (step.need) {
    const have = step.id === "click" ? state.stats.clicks : state.hw.pi;
    $("guide-bar").style.width = `${Math.min(100, (have / step.need) * 100)}%`;
    setText($("guide-count"), t("alerts.clicks", { a: Math.min(have, step.need), b: step.need }));
  } else setText($("guide-count"), "");
}

/** Shows where in the shop the next step is: the tab, and the item, lit up for a moment. */
function showGuide() {
  const go = GUIDE[state.guide]?.go;
  if (!go) return;
  tab = go.tab;
  drawShop();
  const row = go.id ? $("shop").querySelector(`[data-id="${go.id}"]`) : $("shop").querySelector("button.item");
  // On a phone the page scrolls to it; on a big screen only the shop's list does.
  (row ?? $("tabs")).scrollIntoView({ behavior: "smooth", block: "center" });
  for (const n of [row, $("tabs").querySelector(`[data-tab="${go.tab}"]`)]) {
    if (!n) continue;
    n.classList.remove("hint");
    void n.offsetWidth;
    n.classList.add("hint");
    setTimeout(() => n.classList.remove("hint"), 2400);
  }
}

function drawScene() {
  const inc = state.incident ? incidentDef(state.incident.id) : null;
  scene.set({
    stage: d.stage,
    hw: state.hw,
    mode: state.outage > 0 ? "down" : d.powerFactor < 1 || d.thermalFactor < 1 ? "slow" : "up",
    alert: !!inc && !inc.good,
    chance: !!inc && !!inc.good,
    boost: !!state.boost,
    hot: Math.max(0, Math.min(1, (state.temp - TEMP_OK) / (TEMP_HOT - TEMP_OK))),
  });
  let total = 0;
  for (const tier of TIERS) total += state.hw[tier.id];
  setText($("scene-total"), t("scene.total", { n: num(total) }));
  setText($("work-hint"), t("work.hint", { v: money(d.clickValue) }));
}

// ----- The shop -----

let shopKey = "";
let rows = [];

function visible(kind) {
  const list = LISTS[kind];
  const seen = state.runEarned;
  const shown = list.filter((item, i) => {
    if (!allowed(state, kind, item.id)) return false;
    if (state[kind][item.id] > 0) return true;
    if (kind === "hw") return i === 0 || state.hw[list[i - 1].id] > 0;
    return i === 0 ? kind !== "st" || seen >= item.cost * 0.2 : seen >= item.cost * 0.2;
  });
  return { shown, more: shown.length < list.filter((item) => allowed(state, kind, item.id)).length };
}
const offered = () => UPGRADES.filter((u) => upgradeOffered(state, u));

function effectText(kind, item) {
  if (kind === "hw") {
    // What one of them earns right now, with every bonus you have.
    const each = item.rev * milestoneMult(state.hw[item.id]) * (d.fx.tier[item.id] ?? 1) * (d.nominal / (d.baseRev || 1));
    return t("shop.fx.hw", { rev: t("unit.persec", { v: money(each) }), power: watts(item.power * d.fx.draw) });
  }
  if (kind === "pw") return t("shop.fx.pw", { cap: watts(item.cap) });
  if (kind === "cl") return t("shop.fx.cl", { cap: watts(item.cap * d.fx.cool) });
  return t("shop.fx.st", { ops: num(item.ops) });
}

function buildShop() {
  const box = $("shop");
  box.textContent = "";
  rows = [];
  for (const b of $("tabs").children) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  for (const b of $("amount").querySelectorAll("[data-n]")) b.setAttribute("aria-pressed", String(String(state.buyMode ?? 1) === b.dataset.n));
  for (const b of $("side").children) b.setAttribute("aria-pressed", String((b.dataset.side === "sell") === selling));
  $("side").lastElementChild.title = t("shop.sell.hint");
  $("amount").querySelector('[data-n="max"]').textContent = t(selling ? "shop.all" : "shop.max");
  box.classList.toggle("selling", selling);
  $("amount").hidden = tab === "up";
  $("shop-note").hidden = tab !== "st" || hasRule(state, "solo");
  // What the rules of a challenge forbid here.
  const rule = { hw: "pi", st: "solo", up: "frozen" }[tab];
  $("rule-note").hidden = !rule || !hasRule(state, rule);
  $("rule-note").textContent = rule ? t(`rule.${rule}.desc`) : "";
  // The procurement bot can be switched off where it shops: power and cooling.
  $("bot").hidden = !state.perks.autoinfra || (tab !== "pw" && tab !== "cl");
  $("bot-on").checked = !state.botOff;
  $("bot").title = t(state.botOff ? "shop.bot.off" : "shop.bot.on");

  if (tab === "up") {
    const open = offered();
    if (!open.length && !hasRule(state, "frozen")) box.append(el("p", "quiet", t("shop.up.none")));
    for (const u of open) {
      const b = el("button", "item");
      b.type = "button";
      b.dataset.up = u.id;
      const main = el("div", "main");
      main.append(el("strong", null, upgradeText(u, "name")), el("span", "desc", upgradeText(u, "desc")), el("span", "fx", upgradeText(u, "fx")));
      const cost = el("span", "cost", price(upgradeCost(state, u)));
      b.append(main, cost);
      box.append(b);
      rows.push({ b, up: u, cost });
    }
    const have = UPGRADES.filter((u) => state.up.includes(u.id));
    if (have.length) {
      box.append(el("h3", "installed", `${t("shop.installed")} (${have.length})`));
      for (const u of have) {
        const row = el("div", "item owned");
        const main = el("div", "main");
        main.append(el("strong", null, upgradeText(u, "name")), el("span", "fx", upgradeText(u, "fx")));
        row.append(main, el("span", "cost", "✓"));
        box.append(row);
      }
    }
    return;
  }

  const { shown, more } = visible(tab);
  for (const item of shown) {
    const b = el("button", "item");
    b.type = "button";
    b.dataset.id = item.id;
    const main = el("div", "main");
    const head = el("div", "head");
    const count = el("b", "count");
    head.append(el("strong", null, t(`${tab}.${item.id}.name`)), count);
    const fx = el("span", "fx");
    const warn = el("span", "warn");
    main.append(head, el("span", "desc", t(`${tab}.${item.id}.desc`)), fx, warn);
    const cost = el("span", "cost");
    b.append(main, cost);
    box.append(b);
    rows.push({ b, item, count, fx, warn, cost });
  }
  if ((!shown.length || more) && !(tab === "st" && hasRule(state, "solo"))) {
    const row = el("div", "item locked");
    const main = el("div", "main");
    main.append(el("strong", null, t("shop.locked")), el("span", "desc", t("shop.locked.desc")));
    row.append(main, el("span", "cost", "?"));
    box.append(row);
  }
}

function drawShop() {
  const ids = tab === "up" ? `${offered().map((u) => u.id)}|${state.up.length}` : visible(tab).shown.map((x) => x.id).join();
  const key = `${getLang()}|${tab}|${state.buyMode}|${selling}|${!!state.perks.autoinfra}|${!!state.botOff}|${state.ch?.id}|${ids}`;
  if (key !== shopKey) {
    shopKey = key;
    buildShop();
  }
  // A dot on the Upgrades tab when one can be bought.
  $("tabs").querySelector('[data-tab="up"]').classList.toggle("has", tab !== "up" && offered().some((u) => state.money >= upgradeCost(state, u)));
  if (tab === "st") setText($("shop-note"), `${t("uptime.ops", { p: percent(d.coverage) })} · ${t("shop.need.ops", { n: num(Math.ceil(d.opsNeeded)) })} · ${t("uptime.ops.hint")} ${t("stats.away")}: ${t("stats.away.value", { p: percent(d.awayShare), h: d.awayHours })}.`);
  const mode = state.buyMode ?? 1;
  const mult = priceMult(state, tab);
  const g = growthOf(state, tab);
  for (const r of rows) {
    if (r.up) {
      r.b.disabled = state.money < upgradeCost(state, r.up);
      continue;
    }
    const owned = state[tab][r.item.id];
    setText(r.count, owned ? `×${num(owned)}` : "");
    if (selling) {
      const n = mode === "max" ? owned : Math.min(mode, owned);
      const value = sellValue(state, tab, r.item.id, n);
      r.b.disabled = n < 1;
      setText(r.cost, n < 1 ? "—" : n > 1 ? `×${n} · +${price(value)}` : `+${price(value)}`);
      r.b.setAttribute("aria-label", `${t("shop.sell", { name: t(`${tab}.${r.item.id}.name`), cost: price(value) })}. ${t("shop.owned", { n: owned })}`);
      setText(r.fx, effectText(tab, r.item));
      setText(r.warn, "");
      continue;
    }
    const can = maxAffordable(tab, r.item.id, owned, state.money, mult, g);
    const n = mode === "max" ? Math.max(1, can) : mode;
    const cost = costFor(tab, r.item.id, owned, n, mult, g);
    r.b.disabled = can < n;
    setText(r.cost, n > 1 ? `×${n} · ${price(cost)}` : price(cost));
    r.b.setAttribute("aria-label", `${t("shop.buy", { name: t(`${tab}.${r.item.id}.name`), cost: r.cost.textContent })}. ${t("shop.owned", { n: owned })}`);
    let fx = effectText(tab, r.item);
    let warn = "";
    if (tab === "hw") {
      const next = nextMilestone(owned);
      if (next) fx += ` · ${t("shop.milestone", { n: next })}`;
      const draw = d.draw + n * r.item.power * d.fx.draw;
      if (draw > d.powerCap) warn = t("shop.warn.power");
      else if (draw > d.coolCap) warn = t("shop.warn.cool");
    }
    setText(r.fx, fx);
    setText(r.warn, warn);
  }
}

// ----- Dialogs -----

function openExit() {
  const gain = exitShares(state);
  const ok = canExit(state);
  const each = shareBonus(state) * 100;
  let text = ok ? t("exit.gain", { n: num(gain), p: num(gain * each) }) : t("exit.locked", { v: money(exitNeeds(state)) });
  if (state.shares) text += ` ${t("exit.have", { n: num(state.shares) })}`;
  $("exit-keep").textContent = t("exit.keep", { p: num(each) });
  $("exit-gain").textContent = text;
  $("btn-exit-go").disabled = !ok;
  $("dlg-exit").showModal();
}

/** What a level of a reincarnation upgrade gives, as text. */
function perkValue(p, level) {
  if (p.id === "seed") return money(p.values[level - 1]);
  if (p.id === "starter") return t(`perk.starter.v${level}`);
  if (p.id === "autoclick" || p.id === "holiday") return num(p.values[level - 1]);
  if (p.id === "compound") return num(p.per ** level, true);
  if (p.id === "luck") return `${level + 1}×`;
  if (p.id === "dividends") return `${num(2 + level)}%`;
  return p.per ? percent(p.per * level) : "";
}

function drawPerks() {
  const free = freeShares(state);
  $("reborn-intro").textContent = t(state.reborn ? "reborn.intro" : "reborn.intro.view");
  $("reborn-balance").textContent = t("reborn.balance", { n: num(free) });
  $("reborn-bonus").textContent = t("reborn.bonus", { n: num(state.shares), p: num(state.shares * shareBonus(state) * 100) });
  $("btn-reborn-go").textContent = t(state.reborn ? "reborn.start" : "close");
  const ul = $("perks");
  ul.textContent = "";
  for (const p of PERKS) {
    const level = state.perks[p.id] ?? 0;
    const cost = perkCost(state, p.id);
    const open = perkOpen(state, p.id);
    const li = el("li");
    const b = el("button", `item perk${level ? " some" : ""}`);
    b.type = "button";
    b.dataset.perk = p.id;
    b.disabled = !state.reborn || cost == null || !open || free < cost;
    const main = el("div", "main");
    const head = el("div", "head");
    const levels = perkLevels(p);
    const count = cost == null ? t("reborn.max") : levels === Infinity ? t("reborn.level.endless", { a: level }) : t("reborn.level", { a: level, b: levels });
    head.append(el("strong", null, t(`perk.${p.id}.name`)), el("b", "count", count));
    // Show what the next level gives; once complete, what you have.
    const fx = t(`perk.${p.id}.fx`, { v: perkValue(p, Math.min(level + 1, levels)) });
    main.append(head, el("span", "desc", t(`perk.${p.id}.desc`)), el("span", "fx", fx));
    if (!open) main.append(el("span", "warn", t("reborn.needs", { name: t(`perk.${p.needs.id}.name`) })));
    b.append(main, el("span", "cost", cost == null ? "✓" : t("reborn.cost", { n: num(cost) })));
    li.append(b);
    ul.append(li);
  }
  // What the challenges gave: kept in every life, like the upgrades above.
  $("wins-count").textContent = t("ach.count", { a: state.wins.length, b: CHALLENGES.length });
  $("wins-none").textContent = t(state.wins.length ? "wins.some" : "wins.none");
  const wins = $("wins");
  wins.textContent = "";
  for (const id of state.wins) {
    const li = el("li");
    li.append(el("strong", null, t(`ch.${id}.reward`)), el("span", null, t(`ch.${id}.reward.desc`)), el("small", null, chalName(id)));
    wins.append(li);
  }
}

function openPerks() {
  drawPerks();
  if (!$("dlg-reborn").open) $("dlg-reborn").showModal();
  $("h-reborn").focus();
  $("dlg-reborn").scrollTop = 0;
}

function openStats() {
  const s = home.stats;
  const none = t("stats.none");
  const hd = derive(home);
  const list = [
    ["stats.score", num(score(home)), t("stats.score.hint")],
    ["stats.total", money(home.totalEarned)],
    ["stats.run", money(home.runEarned)],
    ["stats.shares", `${num(home.shares)} (+${num(home.shares * shareBonus(home) * 100)}%)`],
    ["stats.exits", num(s.exits)],
    ["stats.clicks", num(s.clicks)],
    ["stats.resolved", num(s.resolved)],
    ["stats.auto", num(s.auto)],
    ["stats.failed", num(s.failed)],
    ["stats.best", duration(s.bestStreak)],
    ["stats.speedrun", s.speedrun ? duration(s.speedrun / 1000) : none],
    ["stats.played", duration(s.played)],
    ["stats.away", t("stats.away.value", { p: percent(hd.awayShare), h: hd.awayHours }), t("uptime.away.hint")],
    ["stats.chal", t("ach.count", { a: home.wins.length, b: CHALLENGES.length })],
    ["stats.streak", home.daily.won >= dayNumber() - 1 ? num(home.daily.streak) : "0"],
  ];
  const dl = $("stats");
  dl.textContent = "";
  for (const [key, value, hint] of list) {
    const dt = el("dt", null, t(key));
    if (hint) dt.append(el("small", null, hint));
    dl.append(dt, el("dd", null, value));
  }
  $("ach-count").textContent = t("ach.count", { a: home.ach.length, b: ACHIEVEMENTS.length });
  const ul = $("achievements");
  ul.textContent = "";
  for (const id of ACHIEVEMENTS) {
    const done = home.ach.includes(id);
    const li = el("li", done ? "done" : "");
    const body = el("div");
    body.append(el("strong", null, t(`ach.${id}.name`)), el("span", null, t(`ach.${id}.desc`)), el("small", null, t(done ? "ach.done" : "ach.open")));
    li.append(el("span", "icon", ACHIEVEMENT_ICONS[id]), body);
    ul.append(li);
  }
  const reset = $("btn-reset");
  reset.dataset.sure = "";
  reset.textContent = t("settings.reset");
  $("dlg-stats").showModal();
  // The browser jumps to the first button, far down: start reading at the top instead.
  $("h-stats").focus();
  $("dlg-stats").scrollTop = 0;
}

// ----- Challenges -----

/** How long until the daily challenge changes (00:00 UTC). */
const untilTomorrow = () => (dayNumber() + 1) * 86_400 - Date.now() / 1000;
/** A day as people read it (the daily challenge's days are UTC days). */
const dayName = (day) => new Date(day * 86_400_000).toLocaleDateString(getLang() === "de" ? "de-DE" : "en-GB", { timeZone: "UTC", day: "numeric", month: "long" });

function drawChallenges() {
  const today = dailyOf(dayNumber());
  const box = $("daily");
  box.textContent = "";
  const main = el("div", "main");
  const head = el("div", "head");
  head.append(el("span", "badge chal", t("daily.badge", { d: dayName(today.day) })), el("strong", null, t("daily.title")));
  main.append(head, el("span", "rules", rulesText(today.rules)), el("span", "desc", today.rules.map((r) => t(`rule.${r}.desc`)).join(" ")));
  main.append(el("span", "fx", t("chal.goal", { v: price(today.goal) })));
  const dl = home.daily;
  const best = dl.day === today.day && dl.best ? t("chal.best", { t: clock(dl.best / 1000) }) : t("daily.none");
  main.append(el("span", "fx", `${best} · ${t(dl.won === today.day ? "daily.paid" : "daily.fee")}`));
  const streak = dl.won >= today.day - 1 ? dl.streak : 0;
  main.append(el("span", "sub", `${streak ? t("daily.streak", { n: num(streak) }) + " · " : ""}${t("daily.next", { t: duration(untilTomorrow()) })}`));
  const go = el("button", "btn primary", t(dl.won === today.day ? "chal.again" : "chal.start"));
  go.type = "button";
  go.dataset.start = "daily";
  box.append(main, go);

  const ul = $("chals");
  ul.textContent = "";
  for (const c of CHALLENGES) {
    const done = home.wins.includes(c.id);
    const li = el("li", `item chal${done ? " done" : ""}`);
    const m = el("div", "main");
    const h = el("div", "head");
    h.append(el("strong", null, t(`ch.${c.id}.name`)), el("span", "stars", "★".repeat(c.stars) + "☆".repeat(3 - c.stars)));
    h.lastChild.title = t("chal.stars", { n: c.stars });
    m.append(h, el("span", "desc", c.rules.map((r) => t(`rule.${r}.desc`)).join(" ")), el("span", "fx", t("chal.goal", { v: price(c.goal) })));
    const reward = el("span", "reward");
    reward.append(el("b", null, `${t(done ? "chal.reward.have" : "chal.reward")} ${t(`ch.${c.id}.reward`)}: `), el("span", null, t(`ch.${c.id}.reward.desc`)));
    m.append(reward);
    m.append(el("span", "sub best", home.best[c.id] ? `${done ? "✓ " : ""}${t("chal.best", { t: clock(home.best[c.id] / 1000) })}` : t("chal.notyet")));
    const go = el("button", "btn", t(done ? "chal.again" : "chal.start"));
    go.type = "button";
    go.dataset.start = c.id;
    li.append(m, go);
    ul.append(li);
  }
}

function openChallenges() {
  drawChallenges();
  $("dlg-chal").showModal();
  $("h-chal").focus();
  $("dlg-chal").scrollTop = 0;
}

/** Starts a challenge: your own company waits (and runs as if the game were closed). */
function beginChallenge(id) {
  const run = startChallenge(home, id);
  if (!run) return;
  report(true);
  state = run;
  fresh();
  $("log").textContent = "";
  for (const dlg of document.querySelectorAll("dialog[open]")) dlg.close();
  moment(id === "daily" ? "daily-start" : "challenge-start");
  log("info", t("log.chal.start", { name: chalName(id), rules: rulesText(run.ch.rules), v: price(run.ch.goal) }));
  play("reborn");
  save();
  last = performance.now();
  draw();
}

/**
 * Ends the challenge and goes back to your own company. Done or failed: the result, with what
 * your company earned meanwhile. Given up: only that.
 */
function finishRun(gaveUp) {
  if (!home.run) return;
  const ch = home.run.ch;
  const sum = endChallenge(home);
  const events = [];
  const away = applyOffline(home, Date.now(), events);
  state = home;
  fresh();
  $("log").textContent = "";
  const toki = window.toki;
  if (sum.won) {
    moment(sum.id === "daily" ? "daily-won" : "challenge-won");
    if (sum.id !== "daily") toki?.score?.(sum.ms, sum.id);
    // A result from yesterday's challenge doesn't go on today's list.
    else if (sum.day === dayNumber()) toki?.score?.(sum.ms, "daily");
    if (sum.first && sum.id !== "daily" && home.wins.length === CHALLENGES.length) moment("challenges-all");
    log("ok", t("log.chal.won", { name: chalName(sum.id), t: clock(sum.ms / 1000) }));
    if (sum.first && sum.id !== "daily") log("ok", t("log.chal.reward", { name: t(`ch.${sum.id}.reward`) }));
    if (sum.fee) log("ok", t("log.chal.fee", { v: money(sum.fee) }));
  } else {
    if (!gaveUp) moment("challenge-failed");
    log("warn", t(gaveUp ? "log.chal.quit" : "log.chal.lost", { name: chalName(ch.id) }));
  }
  handle(events);
  save();
  draw();
  if (gaveUp) {
    welcomeBack(away);
    return;
  }
  showResult(sum, away);
}

let again = null;
function showResult(sum, away) {
  again = sum.id;
  $("h-result").textContent = t(sum.won ? "result.won" : "result.lost");
  $("result-body").textContent = sum.won
    ? t("result.won.body", { name: chalName(sum.id), v: price(sum.goal), t: clock(sum.ms / 1000) })
    : t("result.lost.body", { name: chalName(sum.id), t: clock(sum.time) });
  let record = "";
  if (sum.won) record = sum.record ? t(sum.id === "daily" ? "result.record.day" : "result.record") : t("result.best", { t: clock(sum.best / 1000) });
  if (sum.won && sum.id === "daily" && sum.day !== dayNumber()) record += ` ${t("result.yesterday")}`;
  $("result-record").textContent = record;
  let reward = "";
  if (sum.won && sum.first && sum.id !== "daily") reward = t("result.reward", { name: t(`ch.${sum.id}.reward`), fx: t(`ch.${sum.id}.reward.desc`) });
  if (sum.fee) reward = t("result.fee", { v: money(sum.fee), n: num(sum.streak) });
  $("result-reward").hidden = !reward;
  $("result-reward").textContent = reward;
  $("result-away").textContent = away.earned > 0 ? t("result.away", { t: duration(away.seconds), v: money(away.earned), p: percent(away.efficiency) }) : "";
  play(sum.won ? "won" : "failed");
  if (!$("dlg-result").open) $("dlg-result").showModal();
  $("h-result").focus();
}

function welcomeBack(out) {
  if (!out.long || out.earned <= 0) return;
  $("offline-body").textContent = t("offline.body", { t: duration(out.seconds), v: money(out.earned) });
  $("offline-eff").textContent = t(out.staffed ? "offline.eff.some" : "offline.eff.none", { p: percent(out.efficiency) });
  $("offline-capped").hidden = !out.capped;
  $("offline-capped").textContent = t("offline.capped", { h: out.hours });
  if (!$("dlg-offline").open && !$("dlg-reborn").open) $("dlg-offline").showModal();
}

// ----- Charts -----

const ago = (n) => (n === 0 ? t("chart.now") : t("chart.ago", { t: duration(n) }));
const charts = {};
function makeCharts() {
  const tipOf = (id) => $(id).parentElement.querySelector(".tip");
  charts.rev = createChart($("c-rev"), tipOf("c-rev"), { color: () => revColor, samples: 300, ago, format: (v) => t("unit.persec", { v: money(v) }) });
  // Power: up to 125% of what the supply can take. Temperature: 15 to 60 °C.
  gauges.power = createGauge($("g-power"), [{ to: 0.85 / 1.25, color: COLOR.good }, { to: 1 / 1.25, color: COLOR.serious }, { to: 1, color: COLOR.crit }]);
  gauges.temp = createGauge($("g-temp"), [
    { to: (TEMP_OK - 4 - 15) / 45, color: COLOR.good }, { to: (TEMP_OK - 15) / 45, color: COLOR.warn },
    { to: (TEMP_HOT - 5 - 15) / 45, color: COLOR.serious }, { to: 1, color: COLOR.crit },
  ]);
}
function sample() {
  charts.rev.push(d.rate);
}

// ----- The loop -----

function draw() {
  d = derive(state);
  drawTop();
  drawTiles();
  drawAlerts();
  drawScene();
  drawShop();
}

let sampled = 0;
let nextFlavor = 20;
function frame() {
  // Between two lives nothing runs: the reincarnation screen is open.
  if (paused || state.reborn) {
    last = performance.now();
    return;
  }
  const now = performance.now();
  let dt = (now - last) / 1000;
  last = now;
  if (dt <= 0) return;
  const events = [];
  // A browser that slept for a while (without telling us): treat it like time away.
  if (dt > 30) {
    // A challenge's clock stops while nobody watches; your own company earns as if away.
    if (!state.ch) {
      state.lastSeen = Date.now() - dt * 1000;
      welcomeBack(applyOffline(state, Date.now(), events));
    }
  } else {
    const rng = runRng(state);
    while (dt > 0 && !(state.ch?.won || state.ch?.lost)) {
      const step = Math.min(dt, 1);
      tick(state, step, rng, events);
      dt -= step;
    }
  }
  handle(events);
  draw();
  if (now - sampled >= 1000) {
    sampled = now;
    sample();
    report();
    if ((nextFlavor -= 1) <= 0) {
      nextFlavor = 15 + Math.random() * 30;
      log("info", FLAVOR[Math.floor(Math.random() * FLAVOR.length)]);
    }
  }
}

function act(option) {
  if (!state.incident) return;
  const events = incidentAction(state, option, runRng(state), []);
  if (!events.length) play("step");
  handle(events);
  draw();
}

/** A new, empty picture of the game after a reset or a new life. */
function fresh() {
  for (const c of Object.values(charts)) c.clear();
  outcome = null;
  lastStage = null;
  shopKey = "";
  alertKey = "";
  guideKey = "";
}

function wire() {
  $("btn-work").addEventListener("click", (e) => {
    const v = click(state);
    play("click");
    const b = e.currentTarget;
    const r = b.getBoundingClientRect();
    // A keyboard "click" has no position: show it in the middle.
    const x = e.clientX ? e.clientX - r.left : r.width / 2;
    const y = e.clientY ? e.clientY - r.top : r.height / 2;
    const pop = el("span", "pop", `+${money(v)}`);
    pop.style.left = `${x}px`;
    pop.style.top = `${y}px`;
    b.append(pop);
    setTimeout(() => pop.remove(), 700);
    scene.poke(x / r.width, y / r.height);
    drawTop();
  });

  $("alerts").addEventListener("click", (e) => {
    // A tap that came just as the card changed was meant for what was there before (the keys 1
    // and 2 have no wait: their click has no detail).
    if (e.detail && performance.now() - alertAt < TAP_WAIT) return;
    const b = e.target.closest("button[data-option]");
    if (b) act(Number(b.dataset.option));
    // Read it? A click puts the result away.
    else if (e.target.closest(".alert.done")) {
      outcome = null;
      drawAlerts();
    }
  });

  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (!b) return;
    tab = b.dataset.tab;
    drawShop();
    $("shop").scrollTop = 0;
  });
  $("bot-on").addEventListener("change", (e) => {
    if (e.target.checked) delete state.botOff;
    else state.botOff = true;
    log("info", t(state.botOff ? "log.bot.off" : "log.bot.on"));
    save();
    drawShop();
  });
  $("side").addEventListener("click", (e) => {
    const b = e.target.closest("[data-side]");
    if (!b) return;
    selling = b.dataset.side === "sell";
    drawShop();
  });
  $("amount").addEventListener("click", (e) => {
    const b = e.target.closest("[data-n]");
    if (!b) return;
    state.buyMode = b.dataset.n === "max" ? "max" : Number(b.dataset.n);
    drawShop();
  });
  $("shop").addEventListener("click", (e) => {
    const b = e.target.closest("button.item");
    if (!b || b.disabled) return;
    if (b.dataset.up) {
      const u = UPGRADES.find((x) => x.id === b.dataset.up);
      if (buyUpgrade(state, u.id)) {
        play("upgrade");
        log("info", t("log.upgrade", { name: upgradeText(u, "name") }));
        save();
      }
    } else if (selling) {
      const value = sellValue(state, tab, b.dataset.id, state.buyMode === "max" ? Infinity : (state.buyMode ?? 1));
      const n = sell(state, tab, b.dataset.id, state.buyMode ?? 1);
      if (n) {
        play("buy");
        log("info", t("log.sold", { n: num(n), name: t(`${tab}.${b.dataset.id}.name`), v: price(value) }));
        save();
      }
    } else if (buy(state, tab, b.dataset.id, state.buyMode ?? 1)) {
      play("buy");
      save();
    }
    draw();
    // The list was rebuilt when something new appeared: keep the keyboard on the same thing.
    if (!b.isConnected && b.dataset.id) $("shop").querySelector(`[data-id="${b.dataset.id}"]`)?.focus();
  });

  $("btn-exit").addEventListener("click", openExit);
  $("btn-chal").addEventListener("click", openChallenges);
  $("dlg-chal").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-start]");
    if (b) beginChallenge(b.dataset.start);
  });
  $("btn-again").addEventListener("click", () => {
    $("dlg-result").close();
    if (again) beginChallenge(again);
  });
  $("btn-guide-go").addEventListener("click", showGuide);
  // Giving up asks once more: a second click within a few seconds.
  $("btn-giveup").addEventListener("click", (e) => {
    const b = e.currentTarget;
    if (!b.dataset.sure) {
      b.dataset.sure = "1";
      b.textContent = t("run.giveup.sure");
      b.classList.add("danger");
      setTimeout(() => {
        delete b.dataset.sure;
        b.textContent = t("run.giveup");
        b.classList.remove("danger");
      }, 4000);
      return;
    }
    delete b.dataset.sure;
    b.textContent = t("run.giveup");
    b.classList.remove("danger");
    finishRun(true);
  });
  $("btn-stats").addEventListener("click", openStats);
  $("btn-perks").addEventListener("click", () => {
    $("dlg-exit").close();
    openPerks();
  });
  $("btn-lang").addEventListener("click", () => {
    state.lang = home.lang = getLang() === "de" ? "en" : "de";
    setLang(state.lang);
    texts();
    draw();
    save();
  });
  $("btn-sound").addEventListener("click", () => {
    state.muted = home.muted = !isMuted();
    setMuted(state.muted);
    drawSound();
    play("buy");
    save();
  });
  $("btn-exit-go").addEventListener("click", () => {
    const next = exit(home);
    if (!next) return;
    report(true);
    moment("first-exit");
    home = state = next;
    fresh();
    $("dlg-exit").close();
    play("reborn");
    log("ok", t("log.exit", { n: num(state.shares) }));
    save();
    draw();
    openPerks();
  });
  $("perks").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-perk]");
    if (!b || b.disabled) return;
    if (buyPerk(state, b.dataset.perk)) {
      play("upgrade");
      log("info", t("log.perk", { name: t(`perk.${b.dataset.perk}.name`) }));
      save();
      drawPerks();
      $("perks").querySelector(`[data-perk="${b.dataset.perk}"]`)?.focus();
      draw();
    }
  });
  $("btn-reborn-go").addEventListener("click", () => {
    if (state.reborn) {
      beginRun(state);
      fresh();
      log("ok", t("log.reborn"));
      save();
      last = performance.now();
      draw();
    }
    $("dlg-reborn").close();
  });
  // Between two lives the screen stays until the new life is started.
  $("dlg-reborn").addEventListener("cancel", (e) => state.reborn && e.preventDefault());
  $("btn-reset").addEventListener("click", (e) => {
    const b = e.currentTarget;
    if (!b.dataset.sure) {
      b.dataset.sure = "1";
      b.textContent = t("settings.reset.sure");
      return;
    }
    const keep = { lang: getLang(), muted: isMuted() || undefined };
    home = state = newState();
    Object.assign(state, keep);
    fresh();
    $("log").textContent = "";
    save();
    $("dlg-stats").close();
    log("info", t("log.boot"));
    draw();
  });
  // A dialog can open under a finger (selling the company opens the reincarnation screen right over
  // the sale's button; a challenge's result opens while the machines are being tapped): for a moment
  // a tap doesn't press what is in it. Clicks from the keyboard have no detail and go through.
  const opened = new WeakMap();
  for (const dlg of document.querySelectorAll("dialog")) {
    new MutationObserver(() => dlg.open && opened.set(dlg, performance.now())).observe(dlg, { attributes: true, attributeFilter: ["open"] });
    dlg.addEventListener("click", (e) => {
      if (e.detail && performance.now() - (opened.get(dlg) ?? 0) < TAP_WAIT) e.stopImmediatePropagation();
    }, true);
  }
  for (const b of document.querySelectorAll("[data-close]")) b.addEventListener("click", () => b.closest("dialog").close());
  // A click on the dark area around a dialog closes it.
  for (const dlg of document.querySelectorAll("dialog")) {
    dlg.addEventListener("click", (e) => e.target === dlg && !(dlg.id === "dlg-reborn" && state.reborn) && dlg.close());
  }

  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || document.querySelector("dialog[open]")) return;
    if (e.key === "1" || e.key === "2") {
      const b = $("alerts").querySelectorAll("button[data-option]")[Number(e.key) - 1];
      if (b) {
        e.preventDefault();
        b.click();
      }
    } else if (e.key === " " && !e.repeat && !e.target.closest("button, a, input, [role=tab]")) {
      e.preventDefault();
      $("btn-work").click();
    }
  });

  // Hidden (another tab, the phone locked): the machines keep earning like when you are away,
  // but no alert fires while you can't see it.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      paused = true;
      scene.stop();
      state.lastSeen = Date.now();
      report(true);
      save();
    } else if (paused) {
      paused = false;
      scene.start();
      last = performance.now();
      const events = [];
      // A challenge waits for you; your own company earned meanwhile.
      if (!state.reborn && !state.ch) welcomeBack(applyOffline(state, Date.now(), events));
      handle(events);
      draw();
    }
  });
  window.addEventListener("pagehide", () => {
    report(true);
    save();
  });
}

function start() {
  const had = load();
  setLang(state.lang ?? browserLang());
  setMuted(state.muted);
  scene = createScene($("c-scene"));
  texts();
  makeCharts();
  wire();
  const events = [];
  const out = had && !state.reborn && !state.ch ? applyOffline(state, Date.now(), events) : null;
  d = derive(state);
  lastStage = d.stage;
  log("info", t(state.ch ? "log.chal.back" : had ? "log.back" : "log.boot", { name: state.ch ? chalName(state.ch.id) : "" }));
  if (!had) moment("game-start");
  if (!state.ch && STAGE_MOMENTS[d.stage]) moment(STAGE_MOMENTS[d.stage]);
  handle(events);
  draw();
  scene.start();
  if (state.reborn) openPerks();
  else if (state.ch?.won || state.ch?.lost) finishRun(false);
  else if (out) welcomeBack(out);
  // Achievements earned before Toki was listening (or outside Toki) count there too.
  setTimeout(() => state.ach.forEach(achieved), 2000);
  last = performance.now();
  setInterval(frame, 250);
  setInterval(save, 10_000);
}

start();

// For tests and debugging (e.g. with Playwright): the companies and a redraw.
window.__localhost = { state: () => state, home: () => home, draw, save, finishRun };

// Recording mode for promo videos: only with ?record=1 in the address (see record.js).
if (new URLSearchParams(location.search).get("record") === "1") {
  import("./record.js").then((m) =>
    m.startRecording({
      getState: () => state,
      setState: (s) => {
        home = state = s;
      },
      fresh,
      draw,
      handle,
    }),
  );
}
