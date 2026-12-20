import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ACHIEVEMENT_ICONS, ACHIEVEMENTS, COOLING, INCIDENTS, PERKS, POWER, RELEASES, STAFF, STAGES, TIERS, UPGRADES } from "../game/js/data.js";
import {
  applyOffline, beginRun, buy, buyPerk, buyUpgrade, canExit, click, costFor, derive, deserialize, exit, exitShares, freeShares,
  incidentAction, incidentDef, maxAffordable, milestoneMult, newState, nextMilestone, perkCost, priceMult, score, serialize, slaMult,
  sell, sellValue, spentShares, tick, upgradeOffered,
} from "../game/js/sim.js";
import { setLang, TEXTS, upgradeText } from "../game/js/i18n.js";
import { num, watts } from "../game/js/format.js";

/** A random source that always says the same: the tests decide what "random" means. */
const fixed = (v) => () => v;

function run(s, seconds, rng = fixed(0.5), dt = 0.25) {
  const ev = [];
  for (let t = 0; t < seconds; t += dt) tick(s, dt, rng, ev);
  return ev;
}

test("a new game earns a little by itself and by clicking", () => {
  const s = newState(0);
  s.nextIncident = 1e9;
  assert.equal(derive(s).rate, 0.25);
  run(s, 10);
  assert.ok(Math.abs(s.money - 2.5) < 1e-9);
  assert.ok(Math.abs(click(s) - 1.001) < 1e-9);
  assert.equal(s.stats.clicks, 1);
});

test("prices rise, and buying takes exactly the money", () => {
  const s = newState(0);
  s.money = 100;
  assert.equal(buy(s, "hw", "pi", 1), 1);
  assert.ok(Math.abs(s.money - (100 - 15 * 1.15)) < 1e-9);
  assert.equal(buy(s, "hw", "pi", 10), 0, "can't pay for ten");
  const n = maxAffordable("hw", "pi", s.hw.pi, s.money);
  assert.ok(costFor("hw", "pi", s.hw.pi, n) <= s.money);
  assert.ok(costFor("hw", "pi", s.hw.pi, n + 1) > s.money);
  assert.equal(buy(s, "hw", "pi", "max"), n);
  assert.ok(s.money >= 0);
  assert.equal(buy(s, "hw", "nope", 1), 0);
});

test("milestones double what a machine earns, and never run out", () => {
  assert.equal(milestoneMult(9), 1);
  assert.equal(milestoneMult(10), 2);
  assert.equal(milestoneMult(25), 4);
  assert.equal(milestoneMult(400), 2 ** 8);
  assert.equal(milestoneMult(499), 2 ** 8);
  assert.equal(milestoneMult(500), 2 ** 9);
  assert.equal(milestoneMult(1000), 2 ** 14);
  assert.equal(nextMilestone(0), 10);
  assert.equal(nextMilestone(400), 500);
  assert.equal(nextMilestone(1234), 1300);
});

test("too many machines for the socket: income drops", () => {
  const s = newState(0);
  s.hw.pi = 12;
  const ok = derive(s);
  assert.equal(ok.load, 1);
  assert.equal(ok.powerFactor, 1);
  s.hw.pi = 24;
  const over = derive(s);
  assert.equal(over.load, 2);
  assert.equal(over.powerFactor, 0.25);
  assert.ok(over.avail < 1);
  s.pw.strip = 1;
  assert.equal(derive(s).powerFactor, 1);
});

test("without cooling it gets hot and the machines slow down", () => {
  const s = newState(0);
  s.nextIncident = 1e9;
  s.hw.laptop = 4;
  s.pw.ups = 1;
  run(s, 200);
  assert.ok(s.temp > 50, `temperature ${s.temp}`);
  assert.equal(derive(s).thermalFactor, 0.2);
  assert.ok(s.ach.includes("space-heater"));
  s.cl.ac = 1;
  run(s, 200);
  assert.ok(s.temp < 35);
  assert.equal(derive(s).thermalFactor, 1);
});

test("uptime pays: bonus for nines, less below 99%", () => {
  assert.equal(slaMult(1), 1.5);
  assert.equal(slaMult(0.9995), 1.15);
  assert.equal(slaMult(0.995), 1);
  assert.ok(slaMult(0.95) < 1);
  assert.equal(slaMult(0), 0.5);
});

test("an incident comes, and clicking it away pays", () => {
  const s = newState(0);
  s.hw.laptop = 1;
  s.nextIncident = 1;
  const ev = run(s, 2, fixed(0));
  assert.equal(ev.find((e) => e.type === "incident")?.id, "vacuum");
  assert.ok(derive(s).rate < derive({ ...s, incident: null }).rate);
  const money = s.money;
  const out = incidentAction(s, 0, fixed(0.5));
  assert.equal(out[0].type, "resolved");
  assert.equal(s.incident, null);
  assert.ok(s.money > money);
  assert.equal(s.stats.resolved, 1);
  assert.ok(s.nextIncident > 0);
});

test("an incident nobody handles ends in an outage", () => {
  const s = newState(0);
  s.hw.laptop = 1;
  s.nextIncident = 0.1;
  const ev = run(s, 20, fixed(0.99));
  assert.ok(ev.some((e) => e.type === "failed"));
  assert.ok(s.outage > 0);
  assert.equal(derive(s).rate, 0);
  assert.ok(s.uptime < 1);
  assert.equal(s.stats.failed, 1);
  run(s, 40, fixed(0.99));
  assert.equal(s.outage, 0);
});

test("staff fixes what you miss", () => {
  const s = newState(0);
  s.hw.laptop = 1;
  s.st.admin = 5;
  s.nextIncident = 0.1;
  const ev = run(s, 40, fixed(0.1));
  assert.ok(ev.some((e) => e.type === "resolved" && e.how === "auto"));
  assert.equal(s.stats.failed, 0);
  assert.equal(s.outage, 0);
});

test("choices: it is always DNS, and Friday deploys are a gamble", () => {
  const s = newState(0);
  s.hw.server = 1;
  const def = incidentDef("dns");
  s.incident = { id: "dns", left: def.time, total: def.time, clicks: 0, need: 1 };
  incidentAction(s, 1, fixed(0.5));
  assert.ok(s.outage > 0, "wrong answer");
  s.outage = 0;
  s.incident = { id: "dns", left: def.time, total: def.time, clicks: 0, need: 1 };
  incidentAction(s, 0, fixed(0.5));
  assert.ok(s.ach.includes("it-was-dns"));
  s.incident = { id: "friday", left: 10, total: 10, clicks: 0, need: 1 };
  assert.equal(incidentAction(s, 1, fixed(0.1))[0].how, "lucky");
  assert.ok(s.ach.includes("yolo"));
  s.incident = { id: "friday", left: 10, total: 10, clicks: 0, need: 1 };
  assert.equal(incidentAction(s, 1, fixed(0.9))[0].type, "failed");
});

test("mashing needs every click", () => {
  const s = newState(0);
  s.hw.laptop = 1;
  s.incident = { id: "ddos", left: 10, total: 10, clicks: 0, need: 3 };
  incidentAction(s);
  incidentAction(s);
  assert.equal(s.incident.clicks, 2);
  incidentAction(s);
  assert.equal(s.incident, null);
  assert.ok(s.ach.includes("ddos"));
});

test("upgrades multiply, and can be bought once", () => {
  const s = newState(0);
  s.money = 1000;
  assert.equal(buyUpgrade(s, "rgb"), true);
  assert.equal(buyUpgrade(s, "rgb"), false);
  assert.ok(Math.abs(derive(s).rate - 0.25 * 1.15) < 1e-9);
  assert.equal(buyUpgrade(s, "ai"), false);
});

test("coming back after a while pays for the time away, capped", () => {
  const s = newState(0);
  s.hw.laptop = 1;
  const rate = derive(s).steady;
  const out = applyOffline(s, 3600_000);
  assert.equal(out.long, true);
  assert.equal(out.efficiency, 0.25);
  assert.ok(Math.abs(out.earned - rate * 3600 * 0.25) < 1e-6);
  const day = applyOffline(s, 3600_000 + 48 * 3600_000);
  assert.equal(day.seconds, 8 * 3600);
  assert.equal(day.capped, true);
  assert.ok(s.ach.includes("away"));
  const short = applyOffline(s, s.lastSeen + 5000);
  assert.equal(short.long, false);
  assert.equal(short.efficiency, 1);
});

test("an exit starts over with stock options", () => {
  const s = newState(0);
  assert.equal(canExit(s), false);
  assert.equal(exit(s), null);
  s.runEarned = s.totalEarned = 8e9;
  s.hw.rack = 3;
  s.ach = ["hello-world"];
  assert.equal(exitShares(s), 20);
  const next = exit(s, 5);
  assert.equal(next.shares, 20);
  assert.equal(next.hw.rack, 0);
  assert.equal(next.hw.pi, 1);
  assert.equal(next.money, 0);
  assert.equal(next.totalEarned, 8e9);
  assert.deepEqual(next.ach, ["hello-world"]);
  assert.equal(next.stats.exits, 1);
  assert.ok(Math.abs(derive(next).rate - 0.25 * 1.4) < 1e-9);
  assert.equal(next.reborn, true);
});

test("upgrades make the time away pay more and count longer", () => {
  const s = newState(0);
  s.hw.laptop = 1;
  assert.equal(derive(s).awayShare, 0.25);
  assert.equal(derive(s).awayHours, 8);
  s.up = ["logrotate", "phone", "selfheal"];
  assert.ok(Math.abs(derive(s).awayShare - 0.6) < 1e-9);
  assert.equal(derive(s).awayHours, 24);
  const out = applyOffline(s, 48 * 3600_000);
  assert.equal(out.seconds, 24 * 3600);
  assert.ok(Math.abs(out.efficiency - 0.6) < 1e-9);
  s.up.push("lightsoff");
  s.perks.nightshift = 3;
  assert.equal(derive(s).awayShare, 1, "never more than everything");
  assert.equal(derive(s).awayHours, 72);
});

test("a machine's own upgrades appear once you own enough, and multiply only that machine", () => {
  const s = newState(0);
  const tune = UPGRADES.find((u) => u.id === "tune-pi");
  s.money = 1e9;
  assert.equal(upgradeOffered(s, tune), false);
  assert.equal(buyUpgrade(s, "tune-pi"), false);
  s.hw.pi = 15;
  s.hw.laptop = 1;
  const before = derive(s).baseRev;
  assert.equal(upgradeOffered(s, tune), true);
  assert.equal(buyUpgrade(s, "tune-pi"), true);
  assert.ok(Math.abs(derive(s).baseRev - (before + 15 * 0.25 * 2)) < 1e-9);
});

test("reincarnation upgrades cost stock options and shape the next life", () => {
  let s = newState(0);
  assert.equal(buyPerk(s, "seed"), false, "no stock options yet");
  s.runEarned = s.totalEarned = 1e12;
  s = exit(s, 10);
  assert.equal(s.shares, 100);
  assert.equal(buyPerk(s, "discount"), false, "builds on seed money");
  assert.equal(buyPerk(s, "seed"), true);
  assert.equal(buyPerk(s, "seed"), true);
  assert.equal(buyPerk(s, "starter"), true);
  assert.equal(buyPerk(s, "discount"), true);
  assert.equal(buyPerk(s, "autoinfra"), true);
  assert.equal(freeShares(s), 100 - 5 - 50 - 3 - 10 - 25);
  assert.equal(buyPerk(s, "discount"), false, "can't pay for the next level");
  assert.equal(s.shares, 100, "spending doesn't cost the income bonus");
  assert.equal(s.money, 0);
  beginRun(s, 20);
  assert.equal(s.reborn, false);
  assert.equal(buyPerk(s, "runbooks"), false, "only between two lives");
  assert.equal(freeShares(s), 7);
  assert.equal(s.money, 1e6);
  assert.equal(s.hw.pi, 10);
  assert.equal(s.pw.strip, 1);
  assert.ok(Math.abs(costFor("hw", "pi", 0, 1, 0.95) - 15 * 0.95) < 1e-9);
  const money = s.money;
  buy(s, "hw", "laptop", 1);
  assert.ok(Math.abs(money - s.money - 150 * 0.95) < 1e-9);
  // The procurement bot keeps the power up.
  s.money = 1e6;
  s.hw.laptop = 40;
  s.nextIncident = 1e9;
  for (let i = 0; i < 40; i++) tick(s, 0.25, () => 0.5);
  assert.ok(derive(s).load <= 0.9 && derive(s).coolLoad <= 0.9, "bought power and cooling by itself");
  // Switched off, it leaves power and cooling alone, and stays off through a save and the next life.
  s.botOff = true;
  s.hw.laptop = 80;
  const pw = { ...s.pw };
  for (let i = 0; i < 40; i++) tick(s, 0.25, () => 0.5);
  assert.deepEqual(s.pw, pw, "switched off: buys nothing");
  assert.ok(derive(s).load > 0.9);
  assert.equal(deserialize(serialize(s)).botOff, true);
  s.runEarned = 1e12;
  assert.equal(exit(s, 30).botOff, true);
  delete s.botOff;
  s.hw.laptop = 40;
  assert.ok(s.ach.includes("perk"));
  const again = deserialize(serialize(s));
  assert.deepEqual(again.perks, s.perks);
  assert.equal(deserialize(JSON.stringify({ shares: 4, perks: { seed: 4, starter: 3 } })).perks.seed ?? 0, 0, "a save can't spend what it never had");
  for (const p of PERKS) assert.ok(perkCost(newState(0), p.id) > 0);
});

test("the score fits Toki's leaderboard", () => {
  const s = newState(0);
  assert.equal(score(s), 0);
  s.totalEarned = 999;
  assert.equal(score(s), 3000);
  s.totalEarned = 1e300;
  assert.ok(score(s) <= 1e12);
});

test("saves survive a round trip, and broken ones start a new game", () => {
  const s = newState(1000);
  s.money = 1234.5;
  s.hw.tower = 3;
  s.up = ["rgb", "made-up"];
  s.ach = ["hello-world", "made-up"];
  s.lang = "de";
  s.incident = { id: "ddos", left: 5, total: 10, clicks: 1, need: 12 };
  const back = deserialize(serialize(s, 2000), 3000);
  assert.equal(back.money, 1234.5);
  assert.equal(back.hw.tower, 3);
  assert.deepEqual(back.up, ["rgb"]);
  assert.deepEqual(back.ach, ["hello-world"]);
  assert.equal(back.lang, "de");
  assert.equal(back.incident, null);
  assert.equal(back.lastSeen, 2000);
  assert.equal(deserialize("{nope", 0).hw.pi, 1);
  assert.equal(deserialize('{"money":"lots","hw":{"pi":-5},"uptime":7}', 0).money, 0);
  assert.equal(deserialize('{"hw":{"pi":-5},"uptime":7}', 0).uptime, 1);
});

test("a long game stays sane", () => {
  const s = newState(0);
  let seed = 42;
  const rng = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
  for (let i = 0; i < 20000; i++) {
    tick(s, 0.5, rng);
    if (s.incident && i % 3 === 0) incidentAction(s, 0, rng);
    if (i % 5 === 0) click(s);
    for (const [kind, list] of [["cl", COOLING], ["pw", POWER], ["hw", TIERS], ["st", STAFF]]) {
      for (const item of list) {
        const d = derive(s);
        // Buy machines only while power and cooling have room for them.
        if (kind === "hw" && ((d.draw + item.power) / d.powerCap > 0.9 || (d.draw + item.power) / d.coolCap > 0.9)) continue;
        if ((kind === "pw" && d.load < 0.6) || (kind === "cl" && d.coolLoad < 0.6)) continue;
        buy(s, kind, item.id, 1);
      }
    }
    for (const u of UPGRADES) buyUpgrade(s, u.id);
  }
  for (const v of [s.money, s.runEarned, s.totalEarned, s.temp, s.uptime]) assert.ok(Number.isFinite(v) && v >= 0);
  assert.ok(s.uptime <= 1);
  assert.ok(derive(s).tier >= 3, `only reached machine ${derive(s).tier}`);
});

test("every thing in the game has its texts in both languages", () => {
  const need = [];
  for (const [p, list] of [["hw", TIERS], ["pw", POWER], ["cl", COOLING], ["st", STAFF], ["up", UPGRADES.filter((u) => !u.tier && !u.kind)], ["perk", PERKS]]) {
    for (const x of list) need.push(`${p}.${x.id}.name`, `${p}.${x.id}.desc`, ...(p === "up" || p === "perk" ? [`${p}.${x.id}.fx`] : []));
  }
  for (const i of INCIDENTS) {
    need.push(`inc.${i.id}.title`, `inc.${i.id}.desc`, `inc.${i.id}.ok`);
    if (i.kind === "choice") i.options.forEach((_, n) => need.push(`inc.${i.id}.opt${n}`));
    else need.push(`inc.${i.id}.btn`);
    if (!i.good) need.push(`inc.${i.id}.fail`);
  }
  for (const s of STAGES) need.push(`stage.${s}`);
  for (const a of ACHIEVEMENTS) need.push(`ach.${a}.name`, `ach.${a}.desc`);
  for (const lang of ["en", "de"]) {
    for (const k of need) assert.ok(typeof TEXTS[lang][k] === "string" && TEXTS[lang][k], `${lang}: ${k}`);
  }
  assert.deepEqual(Object.keys(TEXTS.de).sort(), Object.keys(TEXTS.en).sort());
  for (const lang of ["en", "de"]) {
    setLang(lang);
    for (const u of UPGRADES) {
      for (const field of ["name", "desc", "fx"]) {
        const text = upgradeText(u, field);
        assert.ok(text && !text.includes("{") && !text.startsWith("up."), `${lang}: ${u.id} ${field}: ${text}`);
      }
    }
  }
  setLang("en");
});

test("toki.json lists the game's achievements and boards", () => {
  const toki = JSON.parse(readFileSync(new URL("../toki.json", import.meta.url), "utf8"));
  assert.deepEqual(toki.achievements.map((a) => a.id).sort(), [...ACHIEVEMENTS].sort());
  for (const a of toki.achievements) {
    assert.ok(a.name.length <= 40 && a.name_de.length <= 40, a.id);
    assert.ok(a.description.length <= 120 && a.description_de.length <= 120, a.id);
    assert.equal(a.name, TEXTS.en[`ach.${a.id}.name`]);
    assert.equal(a.name_de, TEXTS.de[`ach.${a.id}.name`]);
    assert.equal(a.description, TEXTS.en[`ach.${a.id}.desc`]);
    assert.equal(a.description_de, TEXTS.de[`ach.${a.id}.desc`]);
    assert.equal(a.icon, ACHIEVEMENT_ICONS[a.id]);
  }
  assert.deepEqual(toki.boards.map((b) => b.id), ["", "streak", "speedrun", "daily", ...CHALLENGES.map((c) => c.id)]);
  assert.ok(toki.boards.length <= 11, "the main list and at most 10 more");
  for (const b of toki.boards.slice(3)) assert.ok(b.score_order === "low" && b.score_format === "time" && b.name.length <= 40 && b.name_de.length <= 40, b.id);
  assert.equal(toki.boards.find((b) => b.id === "daily").day_list, true);
  assert.equal(toki.folder, "game");
  assert.match(toki.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
});

test("the late game: prices keep rising, and the last machine is a Raspberry Pi again", () => {
  for (const list of [TIERS, POWER, COOLING, STAFF]) {
    for (let i = 1; i < list.length; i++) assert.ok(list[i].cost > list[i - 1].cost, list[i].id);
  }
  // Every machine after the first has a stage, and every stage has machines.
  for (const t of TIERS) assert.ok(STAGES.includes(t.stage), t.id);
  for (const stage of STAGES) assert.ok(TIERS.some((t) => t.stage === stage), stage);
  const home = TIERS[TIERS.length - 1];
  assert.equal(home.id, "home");
  assert.equal(home.power, TIERS[0].power);
  // Power and cooling can keep up with the biggest machines.
  assert.ok(POWER[POWER.length - 1].cap > 4 * TIERS[TIERS.length - 2].power);
  assert.ok(COOLING[COOLING.length - 1].cap > 4 * TIERS[TIERS.length - 2].power);
  // Prices stay numbers a computer can count.
  for (const u of UPGRADES) assert.ok(Number.isFinite(u.cost) && u.cost < 1e300, u.id);
});

test("new versions of localhost come one after another", () => {
  const s = newState(0);
  const v2 = UPGRADES.find((u) => u.id === `release-${RELEASES.first}`);
  const v3 = UPGRADES.find((u) => u.id === `release-${RELEASES.first + 1}`);
  s.runEarned = v3.cost;
  s.money = v3.cost * 2;
  assert.equal(upgradeOffered(s, v3), false, "2.0 comes first");
  assert.equal(buyUpgrade(s, v3.id), false);
  assert.equal(upgradeOffered(s, v2), true);
  const before = derive(s).fx.rev;
  assert.equal(buyUpgrade(s, v2.id), true);
  assert.equal(derive(s).fx.rev, before * RELEASES.rev);
  assert.equal(upgradeOffered(s, v3), true);
  for (let v = RELEASES.first; v <= 10; v++) s.up.push(`release-${v}`);
  tick(s, 0.1, fixed(0.5));
  assert.ok(s.ach.includes("ten-oh"));
  setLang("de");
  assert.equal(upgradeText(v3, "name"), "localhost 3.0");
  setLang("en");
});

test("compound interest never ends", () => {
  let s = newState(0);
  s.runEarned = s.totalEarned = 1e30;
  s = exit(s, 0);
  s.perks = { seed: 1, discount: 2, runbooks: 1, bonus: 1 };
  assert.equal(buyPerk(s, "compound"), false, "builds on dividends");
  assert.equal(buyPerk(s, "dividends"), true);
  const free = freeShares(s);
  let bought = 0;
  while (buyPerk(s, "compound")) bought++;
  assert.ok(bought >= 15, `only ${bought} levels`);
  assert.ok(freeShares(s) >= 0 && freeShares(s) < perkCost(s, "compound"));
  assert.equal(free - freeShares(s), spentShares(s) - (spentShares({ perks: { ...s.perks, compound: 0 } })));
  const rev = derive(s).fx.compound;
  assert.ok(Math.abs(rev - 1.1 ** bought) < 1e-9 * rev);
  // A save keeps every level it paid for.
  assert.equal(deserialize(serialize(s)).perks.compound, bought);
});

test("the new reincarnation upgrades: cheaper staff, longer holidays, shorter outages", () => {
  let s = newState(0);
  s.runEarned = s.totalEarned = 1e18;
  s = exit(s, 0);
  s.perks = { runbooks: 1, reputation: 1, nightshift: 1 };
  for (const id of ["headhunter", "holiday", "insurance"]) assert.equal(buyPerk(s, id), true, id);
  beginRun(s, 0);
  assert.ok(Math.abs(priceMult(s, "st") - 0.8) < 1e-9);
  assert.equal(derive(s).fx.hours, 8 + 24);
  s.hw.tower = 1;
  s.nextIncident = 0;
  tick(s, 0.1, fixed(0.5));
  assert.ok(s.incident);
  const def = incidentDef(s.incident.id);
  s.st.intern = 0;
  tick(s, s.incident.left + 0.1, fixed(0.99));
  if (def.fail?.outage) assert.ok(Math.abs(s.outage - def.fail.outage * 0.75) < 1e-9);
});

test("big numbers still read well", () => {
  setLang("en");
  assert.equal(num(1.5e36), "1.50Ud");
  assert.equal(num(2e63), "2.00Vg");
  assert.equal(num(1e70), "1.00e70");
  assert.equal(watts(2e15), "2.00 PW");
  assert.equal(watts(4.7e20), "470 EW");
  assert.equal(watts(1e40), "1.00e40 W");
  setLang("de");
  assert.equal(num(1.5e36), "1,50 Sext.");
  setLang("en");
});

test("every stage has a picture", () => {
  const scene = readFileSync(new URL("../game/js/scene.js", import.meta.url), "utf8");
  for (const stage of STAGES) assert.match(scene, new RegExp(`\\n    ${stage}\\(\\) \\{`), stage);
});

test("selling gives back half, and doesn't count as income", () => {
  const s = newState(0);
  s.money = 1000;
  assert.equal(buy(s, "hw", "pi", 5), 5);
  const paid = costFor("hw", "pi", 1, 5);
  const before = { money: s.money, run: s.runEarned, total: s.totalEarned };
  assert.ok(Math.abs(sellValue(s, "hw", "pi", 5) - paid / 2) < 1e-9);
  assert.equal(sell(s, "hw", "pi", 5), 5);
  assert.equal(s.hw.pi, 1);
  assert.ok(Math.abs(s.money - before.money - paid / 2) < 1e-9);
  assert.equal(s.runEarned, before.run, "no stock options from selling");
  assert.equal(s.totalEarned, before.total);
  // Asking for more than you own sells what there is; "max" sells all.
  s.pw.strip = 3;
  assert.equal(sell(s, "pw", "strip", 10), 3);
  assert.equal(sell(s, "pw", "strip", 1), 0, "nothing left");
  s.cl.fan = 4;
  assert.equal(sell(s, "cl", "fan", "max"), 4);
  assert.equal(sell(s, "hw", "nope", 1), 0);
  // Buying and selling again never makes money.
  s.money = 1e6;
  const m = s.money;
  buy(s, "hw", "laptop", 10);
  sell(s, "hw", "laptop", 10);
  assert.ok(s.money < m);
});

// ----- Challenges, the daily challenge and the first steps -----

import { CHALLENGES, CHALLENGE_REWARDS, DAILY, GUIDE, RULES } from "../game/js/data.js";
import { allowed, dailyOf, dayNumber, endChallenge, growthOf, guideDone, hasRule, lastingRev, runRng, shareBonus, startChallenge } from "../game/js/sim.js";
import { CHALLENGE_HELP } from "../game/js/data.js";

test("a challenge is a company of its own, with rules, next to yours", () => {
  const home = newState(0);
  home.money = 5e6;
  home.runEarned = home.totalEarned = 1e8;
  home.hw.rack = 5;
  home.shares = 300;
  home.perks = { seed: 2 };
  home.ach = ["hello-world"];
  home.stats.clicks = 50;
  const run = startChallenge(home, "pi-cluster", 1000);
  assert.ok(run && home.run === run);
  assert.equal(startChallenge(home, "heatwave", 1000), null, "one at a time");
  // What lasts comes along (seed money only at its first level); the company itself doesn't.
  assert.equal(run.money, 1e3);
  assert.equal(run.shares, 300);
  assert.deepEqual(run.perks, { seed: 2 });
  assert.equal(run.hw.rack, 0);
  assert.equal(run.stats.clicks, 50, "lifetime counters go on, for the achievements");
  assert.equal(run.guide, GUIDE.length);
  // Only Raspberry Pis.
  run.money = 1e6;
  assert.equal(buy(run, "hw", "laptop", 1), 0);
  assert.equal(allowed(run, "hw", "laptop"), false);
  assert.equal(buy(run, "hw", "pi", 1), 1);
  // The clock runs with the game, and the goal ends it.
  run.nextIncident = 1e9;
  tick(run, 2, fixed(0.5));
  assert.ok(Math.abs(run.ch.time - 2) < 1e-9);
  run.runEarned = run.ch.goal;
  const ev = [];
  tick(run, 0.5, fixed(0.5), ev);
  assert.ok(ev.some((e) => e.type === "challenge-won"));
  const money = run.money;
  tick(run, 10, fixed(0.5));
  assert.equal(run.money, money, "nothing moves once it is over");
  // Back home: the record, the reward, and nothing lost.
  const sum = endChallenge(home);
  assert.equal(home.run, null);
  assert.equal(sum.won, true);
  assert.equal(sum.first, true);
  assert.equal(sum.ms, 2500);
  assert.deepEqual(home.wins, ["pi-cluster"]);
  assert.equal(home.best["pi-cluster"], 2500);
  assert.equal(home.hw.rack, 5);
  assert.equal(home.money, 5e6);
  assert.equal(home.shares, 300);
  assert.ok(home.stats.clicks >= 50);
  // A slower second try keeps the record and gives no second reward.
  const again = startChallenge(home, "pi-cluster", 2000);
  again.ch.time = 99;
  again.ch.won = true;
  const sum2 = endChallenge(home);
  assert.equal(sum2.record, false);
  assert.equal(sum2.first, false);
  assert.equal(home.best["pi-cluster"], 2500);
  assert.deepEqual(home.wins, ["pi-cluster"]);
});

test("every rule bites, and every reward helps your own company", () => {
  const rules = (r) => ({ ...newState(0), ch: { id: "x", rules: [r], goal: 1e9, time: 0 } });
  const base = newState(0);
  base.hw.laptop = 2;
  assert.ok(derive({ ...rules("heat"), hw: base.hw }).targetTemp > derive(base).targetTemp + 10);
  assert.equal(derive(rules("storm")).fx.rate, 3);
  assert.equal(priceMult(rules("winter"), "hw"), 3);
  assert.equal(priceMult(rules("winter"), "cl"), 3);
  const solo = rules("solo");
  solo.money = 1e6;
  assert.equal(buy(solo, "st", "intern", 1), 0);
  const frozen = rules("frozen");
  frozen.money = frozen.runEarned = 1e6;
  assert.equal(upgradeOffered(frozen, UPGRADES[0]), false);
  assert.equal(buyUpgrade(frozen, UPGRADES[0].id), false);
  // One strike: a failed alert ends it.
  const sla = rules("sla");
  sla.incident = { id: "vacuum", left: 0.1, total: 10, clicks: 0, need: 1 };
  const ev = [];
  tick(sla, 0.5, fixed(0.99), ev);
  assert.ok(sla.ch.lost && ev.some((e) => e.type === "challenge-lost"));
  for (const r of Object.keys(RULES)) assert.ok(DAILY.pool.includes(r), r);

  // Rewards: only in your own company, never in a challenge.
  const s = newState(0);
  s.hw.laptop = 10;
  s.shares = 100;
  const before = derive(s);
  s.wins = CHALLENGES.map((c) => c.id);
  const after = derive(s);
  assert.ok(Math.abs(after.fx.rev / before.fx.rev - 2) < 1e-9, "district heating");
  assert.equal(growthOf(s, "hw"), CHALLENGE_REWARDS["pi-cluster"].growth);
  assert.ok(costFor("hw", "pi", 100, 1, 1, growthOf(s, "hw")) < costFor("hw", "pi", 100) / 5);
  assert.ok(Math.abs(shareBonus(s) - 0.025) < 1e-12);
  assert.equal(after.awayHours, before.awayHours + 24);
  assert.equal(slaMult(1, 2), 2);
  assert.equal(after.fx.ops, 2);
  const run = startChallenge(s, "heatwave", 0);
  assert.equal(derive(run).fx.rev, 1, "challenge rewards stay with your own company");
  for (const c of CHALLENGES) {
    assert.ok(CHALLENGE_REWARDS[c.id], c.id);
    assert.ok(c.rules.every((r) => RULES[r]), c.id);
    assert.ok(c.stars >= 1 && c.stars <= 3 && c.goal > 0, c.id);
  }
});

test("the daily challenge is the same for everyone all day, and changes at midnight UTC", () => {
  const day = dayNumber(Date.UTC(2026, 11, 20, 0, 0, 1));
  assert.equal(dayNumber(Date.UTC(2026, 11, 20, 23, 59, 59)), day);
  assert.equal(dayNumber(Date.UTC(2026, 11, 21, 0, 0, 0)), day + 1);
  assert.deepEqual(dailyOf(day), dailyOf(day));
  const seen = new Set();
  for (let d = day; d < day + 60; d++) {
    const x = dailyOf(d);
    assert.equal(x.rules.length, 2);
    assert.notEqual(x.rules[0], x.rules[1]);
    assert.ok(DAILY.round.includes(x.goal));
    seen.add(x.rules.join("+"));
  }
  assert.ok(seen.size > 10, "the rules change from day to day");
  // Two players on the same day get the same alerts.
  const a = startChallenge(newState(0), "daily", Date.UTC(2026, 11, 20, 9));
  const b = startChallenge(newState(0), "daily", Date.UTC(2026, 11, 20, 18));
  assert.deepEqual(a.ch, b.ch);
  const ra = runRng(a);
  const rb = runRng(b);
  const rowA = [ra(), ra(), ra()];
  assert.deepEqual([rb(), rb(), rb()], rowA);
  // The row goes on after a save.
  const back = deserialize(serialize({ ...newState(0), run: a }));
  assert.equal(runRng(back.run)(), runRng(a)());
});

test("the daily challenge pays a fee once a day, and counts the days in a row", () => {
  const home = newState(0);
  home.hw.laptop = 10;
  const now = Date.UTC(2026, 11, 20, 12);
  const play = (time, at) => {
    const run = startChallenge(home, "daily", at);
    run.ch.time = time;
    run.ch.won = true;
    return endChallenge(home);
  };
  const first = play(300, now);
  assert.ok(first.fee > 0 && first.first && first.record);
  assert.equal(first.streak, 1);
  const second = play(200, now + 1000);
  assert.equal(second.fee, undefined, "the fee only once a day");
  assert.equal(second.record, true);
  assert.equal(home.daily.best, 200_000);
  const next = play(400, now + 86_400_000);
  assert.ok(next.fee > 0);
  assert.equal(next.streak, 2);
  assert.equal(next.record, true, "a new day, a new best");
  const gap = play(400, now + 3 * 86_400_000);
  assert.equal(gap.streak, 1);
});

test("a challenge survives a save, and an old save loads with the new things", () => {
  const home = newState(0);
  home.money = 77;
  home.lastSeen = 500;
  const run = startChallenge(home, "strict-sla", 500);
  run.money = 123;
  run.ch.time = 42;
  run.incident = { id: "cat", left: 3, total: 10, clicks: 0, need: 5 };
  const text = serialize(home, 9000);
  const back = deserialize(text, 9000);
  assert.equal(back.money, 77);
  assert.equal(back.lastSeen, 500, "your company's time away goes on while a challenge runs");
  assert.equal(back.run.money, 123);
  assert.equal(back.run.ch.id, "strict-sla");
  assert.deepEqual(back.run.ch.rules, ["sla"]);
  assert.equal(back.run.ch.time, 42);
  assert.equal(back.run.incident, null);
  assert.deepEqual(back.run.wins, []);
  // A save from version 1.1: no guide, no challenges. Far along: the first steps are behind it.
  const old = deserialize(JSON.stringify({ money: 10, runEarned: 5e6, totalEarned: 5e6, hw: { pi: 20, rack: 2 }, stats: { exits: 0 } }), 0);
  assert.equal(old.guide, GUIDE.length);
  assert.deepEqual(old.wins, []);
  assert.deepEqual(old.best, {});
  assert.equal(old.run, undefined);
  assert.equal(deserialize(JSON.stringify({ money: 3 }), 0).guide, 0, "a young save gets the first steps");
  // Broken challenge data is dropped, the rest loads.
  const broken = deserialize(JSON.stringify({ money: 5, wins: ["nope", "heatwave"], best: { heatwave: "fast" }, run: { ch: { id: "nope" } } }), 0);
  assert.deepEqual(broken.wins, ["heatwave"]);
  assert.deepEqual(broken.best, {});
  assert.equal(broken.run, undefined);
  // Selling the company keeps the challenge rewards and records.
  const rich = newState(0);
  rich.runEarned = 1e12;
  rich.wins = ["heatwave"];
  rich.best = { heatwave: 5000 };
  rich.guide = GUIDE.length;
  const next = exit(rich, 1);
  assert.deepEqual(next.wins, ["heatwave"]);
  assert.deepEqual(next.best, { heatwave: 5000 });
  assert.equal(next.guide, GUIDE.length);
});

test("the first steps pay as they are done, one after the other", () => {
  const s = newState(0);
  s.nextIncident = 1e9;
  const ev = [];
  for (let i = 0; i < GUIDE[0].need; i++) click(s);
  tick(s, 0.25, fixed(0.5), ev);
  assert.equal(s.guide, 1);
  assert.ok(ev.some((e) => e.type === "guide" && e.id === "click"));
  s.hw.pi = 5;
  s.pw.strip = 1;
  tick(s, 0.25, fixed(0.5), ev);
  assert.equal(GUIDE[s.guide].id, "cool", "pi, pis and power done together");
  for (const step of GUIDE) assert.equal(typeof guideDone(newState(0), step), "boolean");
  // Every step and every challenge has its texts.
  for (const lang of ["en", "de"]) {
    for (const step of GUIDE) for (const f of ["title", "text"]) assert.ok(TEXTS[lang][`guide.${step.id}.${f}`], `${lang} ${step.id}`);
    for (const c of CHALLENGES) for (const f of ["name", "reward", "reward.desc"]) assert.ok(TEXTS[lang][`ch.${c.id}.${f}`], `${lang} ${c.id}`);
    for (const r of Object.keys(RULES)) for (const f of ["", ".desc"]) assert.ok(TEXTS[lang][`rule.${r}${f}`], `${lang} ${r}`);
  }
});

test("stock options and reincarnation upgrades help in a challenge, up to a point, within its rules", () => {
  const home = newState(0);
  home.shares = 1e6;
  home.perks = { seed: 4, starter: 5, autoclick: 4, discount: 8, runbooks: 3, compound: 10, dividends: 2 };
  home.wins = ["heatwave"];
  assert.ok(lastingRev(home) > 1e4, "at home: everything counts");
  for (const id of ["pi-cluster", "change-freeze", "daily"]) {
    const home2 = deserialize(serialize(home), 0);
    const run = startChallenge(home2, id, 0);
    assert.equal(run.shares, 1e6);
    assert.equal(lastingRev(run), CHALLENGE_HELP.rev, `${id}: revenue help is capped`);
    assert.equal(run.money, 1e3, "only the first level of seed money");
    assert.equal(derive(run).fx.autoclick, 1, "only the first level of the macro keyboard");
    assert.ok(Math.abs(priceMult(run, "hw") - 0.6 * (hasRule(run, "winter") ? 3 : 1)) < 1e-9, "the discount counts in full");
    assert.ok(derive(run).fx.time > 1.5 * (hasRule(run, "storm") ? 0.75 : 1), "runbooks count in full");
    assert.equal(derive(run).fx.rev, 1, "challenge rewards don't come along");
    // The box in the attic: its first level, and only what the rules allow.
    assert.equal(run.hw.pi, 10);
    if (id === "pi-cluster") assert.equal(run.hw.laptop, 0);
    // Upgrades are still frozen in a change freeze.
    if (id === "change-freeze") {
      run.money = run.runEarned = 1e9;
      assert.equal(buyUpgrade(run, "reboot"), false);
    }
  }
  // A company with less than the cap gets all of its help.
  const young = newState(0);
  young.shares = 20;
  const run = startChallenge(young, "heatwave", 0);
  assert.ok(Math.abs(lastingRev(run) - 1.4) < 1e-9);
});
