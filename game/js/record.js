// Recording mode for promo videos (?record=1&scene=<n>&seed=<number>).
// Only loaded with ?record=1: the normal game never runs this. It sets up one scene of the real
// game, plays it by itself (buying machines, clicking alerts away, handing out money so the
// numbers fly), and tells the recorder in toki-clips what is on screen through `window.__record`.
// The dashboard is made of page elements, so the recorder films the page with screenshots.
import { COOLING, POWER, STAFF, TIERS, UPGRADES } from "./data.js";
import { buy, buyUpgrade, costFor, derive, incidentDef, maxAffordable, milestoneMult, newState, priceMult, upgradeCost, upgradeOffered } from "./sim.js";

const SCENES = [
  { id: 0, name: "pi-to-hyperscale", about: "A Raspberry Pi in a bedroom grows at fast-forward speed into a hyperscale datacenter: machines are bought one after another, the picture of the room changes from bedroom to basement to datacenter, and the money counter races up." },
  { id: 1, name: "ddos-storm", about: "A busy datacenter gets hit by alert after alert (a DDoS, a full disk, DNS, a deploy on Friday afternoon); each one is clicked away with seconds to spare, and one slips through and takes everything down." },
  { id: 2, name: "beyond", about: "The exotic late game: machines under the sea, in orbit, on the Moon, around a star, in a simulated universe, across the multiverse and at the end of time, each stage changing the picture of the machine room." },
  { id: 3, name: "rebirth", about: "A huge company is sold, a screen of reincarnation upgrades is bought with the stock options, and a new life starts back in the bedroom and speeds up again." },
];

/** A small seeded random number generator, so a seed always gives the same video. */
function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ----- Playing by itself -----

/** How much one of a machine kind earns for its price, with milestones counted. */
const worth = (s, t) => (t.rev * milestoneMult(s.hw[t.id] + 1)) / costFor("hw", t.id, s.hw[t.id], 1, priceMult(s, "hw"));

/** The best-priced power or cooling that is big enough to matter, among those you can pay for. */
function bestInfra(s, kind, list, share = 1) {
  const d = derive(s);
  const gap = Math.max(1, kind === "pw" ? d.draw / 0.7 - d.powerCap : Math.min(d.draw, d.powerCap) / 0.7 - d.coolCap);
  const ok = list.filter((x) => costFor(kind, x.id, s[kind][x.id]) <= s.money * share);
  const big = ok.filter((x) => x.cap * (kind === "cl" ? d.fx.cool : 1) >= gap / 25);
  const pool = big.length ? big : ok.slice(-1);
  let pick = null;
  let value = Infinity;
  for (const item of pool) {
    const v = costFor(kind, item.id, s[kind][item.id]) / item.cap;
    if (v < value) {
      value = v;
      pick = item;
    }
  }
  return pick;
}

/**
 * One purchase of a player who knows the game: power and cooling before they run out, an
 * upgrade now and then, staff, and always the next machine. Returns what it bought ("hw", ...) or null.
 */
export function shop(s, opts = {}) {
  const d = derive(s);
  const room = opts.room ?? 0.8;
  if (d.load > room) {
    const p = bestInfra(s, "pw", POWER);
    if (p && buy(s, "pw", p.id, 1)) return "pw";
  }
  if (d.coolLoad > room) {
    const p = bestInfra(s, "cl", COOLING);
    if (p && buy(s, "cl", p.id, 1)) return "cl";
  }
  if (!opts.noStaff && d.coverage < 0.9) {
    for (let i = STAFF.length - 1; i >= 0; i--) {
      const st = STAFF[i];
      if (costFor("st", st.id, s.st[st.id]) <= s.money * 0.15 && buy(s, "st", st.id, 1)) return "st";
    }
  }
  if (!opts.noUp) {
    for (const u of UPGRADES) {
      if (upgradeOffered(s, u) && upgradeCost(s, u) <= s.money * 0.25 && buyUpgrade(s, u.id)) return "up";
    }
  }
  // Would one more machine overload power or cooling? Make room first.
  const mult = priceMult(s, "hw");
  const top = Math.max(...TIERS.map((t, i) => (s.hw[t.id] > 0 ? i : 0)));
  let pick = null;
  // The next kind of machine, as soon as it can be paid for.
  const next = TIERS[top + 1];
  if (next && !opts.noNext && costFor("hw", next.id, 0, 1, mult) <= s.money) pick = next;
  else {
    let best = 0;
    for (let i = Math.max(0, top - 3); i <= top; i++) {
      const t = TIERS[i];
      if (costFor("hw", t.id, s.hw[t.id], 1, mult) > s.money) continue;
      const w = worth(s, t);
      if (w > best) {
        best = w;
        pick = t;
      }
    }
  }
  if (!pick) return null;
  // With plenty of money buy a few at once, so the numbers climb.
  const n = Math.max(1, Math.min(opts.bulk ?? 1, maxAffordable("hw", pick.id, s.hw[pick.id], s.money, mult)));
  const draw = d.draw + n * pick.power * d.fx.draw;
  if (draw > d.powerCap * 0.98 || Math.min(draw, d.powerCap) > d.coolCap * 0.98) {
    const kind = draw > d.powerCap * 0.98 ? "pw" : "cl";
    const p = bestInfra(s, kind, kind === "pw" ? POWER : COOLING, 1);
    if (p && buy(s, kind, p.id, 1)) return kind;
    return null;
  }
  return buy(s, "hw", pick.id, n) ? "hw" : null;
}

/** Sets the power, cooling and staff of a state to what the machines need (for free). */
export function provision(s, load = 0.7, cover = 1) {
  const fill = (kind, list, over) => {
    for (let i = 0; i < 12; i++) {
      const d = derive(s);
      const have = kind === "pw" ? d.powerCap : d.coolCap;
      const used = kind === "pw" ? d.draw : Math.min(d.draw, d.powerCap);
      if (used / have <= load) return;
      const need = used / load - have;
      // The biggest kind that is no bigger than the gap, and as many of them as it takes.
      const item = [...list].reverse().find((x) => x.cap * (kind === "cl" ? d.fx.cool : 1) <= need) ?? list[0];
      s[kind][item.id] += Math.min(2000, Math.max(1, Math.round(need / (item.cap * (kind === "cl" ? d.fx.cool : 1)))));
    }
  };
  fill("pw", POWER);
  fill("cl", COOLING);
  fill("pw", POWER);
  for (let i = 0; i < 100; i++) {
    const d = derive(s);
    if (d.coverage >= cover) break;
    const st = [...STAFF].reverse().find((x) => x.ops <= Math.max(1, d.opsNeeded * 0.5)) ?? STAFF[0];
    s.st[st.id]++;
  }
}

// ----- The scenes -----

/** A state with the first `count[i]` of every machine kind up to tier `top`. */
function fleet(top, base, falloff, extra = {}) {
  const s = newState();
  s.hw.pi = 0;
  for (let i = 0; i <= top; i++) s.hw[TIERS[i].id] = Math.max(0, Math.round(base * falloff ** (top - i)));
  Object.assign(s.hw, extra);
  return s;
}

const upgradesUpTo = (s, money) => {
  for (const u of UPGRADES) if (u.cost <= money && upgradeOffered(s, u) && !s.up.includes(u.id)) s.up.push(u.id);
};

/** What one scene needs: the first state, and a function called every tenth of a second. */
export function makeScene(id, rnd) {
  if (id === 0) {
    // Bedroom to hyperscale. Money is handed out in a rising stream so a whole run takes 100 s.
    const s = newState();
    s.money = 0;
    s.nextIncident = 22;
    let acc = 0;
    return {
      state: s,
      clicks: (t) => (t < 16 ? 5 : 3),
      step(t, dt, api) {
        // Money rains down so that the run's total follows a steep curve.
        const want = 30 * Math.exp(0.285 * t);
        if (api.state.runEarned < want) api.give(want - api.state.runEarned);
        acc += dt;
        const gap = t < 30 ? 0.5 : t < 60 ? 0.35 : 0.25;
        if (acc >= gap) {
          acc = 0;
          for (let k = 0; k < 1 + Math.floor(t / 9); k++) {
            const what = shop(api.state, { bulk: t < 25 ? 1 : t < 60 ? 3 : 8, room: 0.7 });
            if (what) api.show(what);
          }
        }
      },
      react: { first: [1.8, 4], gap: 0.17 },
    };
  }
  if (id === 1) {
    // A cage of racks under heavy load: alerts one after another.
    const s = fleet(5, 60 + Math.floor(rnd() * 10), 0.42);
    s.hw.cage = 14;
    s.hw.rack = 40;
    upgradesUpTo(s, 1_200_000);
    provision(s, 0.65, 0);
    s.money = 3_000_000 + rnd() * 2_000_000;
    s.runEarned = 6e7;
    s.totalEarned = 6e7;
    s.uptime = 0.9994;
    s.nextIncident = 999;
    // Which alerts, in which order; one of them is let through.
    const mix = ["ddos", "disk", "dns", "ddos", "friday", "memleak", "ddos", "hn", "intern", "dns", "ddos", "phish"];
    const order = [];
    for (let i = 0; i < 24; i++) order.push(mix[(i + Math.floor(rnd() * mix.length)) % mix.length]);
    return {
      state: s,
      order,
      clicks: () => 1.2,
      step(t, dt, api) {
        const st = api.state;
        api.give(api.d().rate * dt * 0.6);
        st.nextIncident = 999;
        // The outage is over soon, so the storm can go on.
        if (st.outage > 7) st.outage = 7;
        if (!st.incident && st.outage <= 0 && t > 0.8 && t > this.nextAt) {
          const id = this.order[this.n++ % this.order.length];
          const def = incidentDef(id);
          const total = id === "ddos" ? 7.5 : def.kind === "mash" ? 6.5 : 6;
          const need = def.kind === "mash" ? Math.round(def.clicks * (id === "ddos" ? 1.5 : 1)) : 1;
          st.incident = { id, left: total, total, clicks: 0, need };
          st.lastIncident = id;
          // One alert in the run is cut so close that it fails.
          this.doomed = this.n === this.failAt;
          api.events([{ type: "incident", id, good: !!def.good }]);
          this.nextAt = t + 0.8 + rnd() * 1.2;
        }
        // Between alerts the datacenter keeps growing.
        if (st.outage <= 0 && Math.floor(t * 2) % 5 === 0 && this.shopT !== Math.floor(t * 2)) {
          this.shopT = Math.floor(t * 2);
          const what = shop(st, { noStaff: true, bulk: 2 });
          if (what) api.show(what);
        }
      },
      n: 0,
      nextAt: 0,
      shopT: -1,
      failAt: 3 + Math.floor(rnd() * 2),
      doomed: false,
      react: { tight: true, gap: 0.1 },
    };
  }
  if (id === 2) {
    // Under the sea and onwards: a new kind of machine every few seconds.
    const start = 10;
    const s = fleet(start, 30, 0.55);
    upgradesUpTo(s, 5e12);
    provision(s, 0.55, 1);
    s.money = 1e14;
    s.nextIncident = 9 + rnd() * 3;
    s.uptime = 0.9999;
    const hops = [];
    for (let i = start + 1; i < TIERS.length; i++) hops.push(i);
    return {
      state: s,
      hops,
      hop: 0,
      clicks: () => 3,
      step(t, dt, api) {
        const st = api.state;
        const d = api.d();
        api.give(d.rate * dt * 1.2);
        // Every 4.4 seconds: the next machine kind, with enough money to buy a few.
        const due = Math.floor(t / 4.4);
        if (this.hop < due && this.hop < this.hops.length) {
          this.hop = due;
          const i = this.hops[due - 1] ?? this.hops[this.hops.length - 1];
          const tier = TIERS[i];
          const need = costFor("hw", tier.id, 0, 3, priceMult(st, "hw"));
          if (st.money < need) api.give(need - st.money + 1);
          if (buy(st, "hw", tier.id, 3)) provision(st, 0.6, 1);
          api.show("hw");
        }
        this.acc = (this.acc ?? 0) + dt;
        if (this.acc >= 0.6) {
          this.acc = 0;
          const what = shop(st, { noNext: true, bulk: 2 });
          if (what) api.show(what);
        }
      },
      react: { first: [2, 4.5], gap: 0.16 },
    };
  }
  // Rebirth: a big company, then the exit, the upgrades, a new life.
  const s = fleet(8, 45, 0.5);
  upgradesUpTo(s, 5e10);
  provision(s, 0.6, 1);
  s.runEarned = 7.4e11;
  s.totalEarned = 8e11;
  s.money = 2e10;
  s.shares = 8;
  s.perks = { seed: 1, starter: 1 };
  s.stats.exits = 1;
  s.nextIncident = 12;
  return {
    state: s,
    phase: 0,
    clicks: (t) => (t < 4 ? 3 : t > 17 ? 4 : 0),
    step(t, dt, api) {
      const st = api.state;
      const $ = (sel) => document.querySelector(sel);
      if (this.phase === 0) {
        api.give(api.d().rate * dt * 0.5);
        this.acc = (this.acc ?? 0) + dt;
        if (this.acc >= 0.5 && t < 4) {
          this.acc = 0;
          const what = shop(st, { bulk: 2 });
          if (what) api.show(what);
        }
        if (t >= 4.4) {
          this.phase = 1;
          $("#btn-exit").click();
        }
      } else if (this.phase === 1) {
        if (t >= 8) {
          this.phase = 2;
          this.at = t;
          $("#btn-exit-go").click();
          api.moment("exit", "sold the company");
        }
      } else if (this.phase === 2) {
        // Spend the stock options, one upgrade every little while.
        if (t - this.at >= 1.4) {
          this.at = t;
          const pick = ["starter", "autoclick", "runbooks", "nightshift", "discount", "bonus", "notes", "seed"]
            .map((id) => document.querySelector(`#perks [data-perk="${id}"]:not(:disabled)`))
            .find(Boolean);
          if (pick) pick.click();
          else {
            this.phase = 3;
            this.at = t;
          }
          this.bought = (this.bought ?? 0) + 1;
          if (this.bought >= 7) {
            this.phase = 3;
            this.at = t;
          }
        }
      } else if (this.phase === 3) {
        if (t - this.at >= 1.2) {
          this.phase = 4;
          this.t4 = t;
          $("#btn-reborn-go").click();
          api.moment("reborn", "a new life in the bedroom");
          st.nextIncident = 25;
        }
      } else {
        // The new life: money rains faster than in the first run.
        const s2 = api.state;
        const k = t - this.t4;
        const want = 60 * Math.exp(0.62 * k);
        if (s2.runEarned < want) api.give(want - s2.runEarned);
        this.acc = (this.acc ?? 0) + dt;
        if (this.acc >= (k < 12 ? 0.4 : 0.25)) {
          this.acc = 0;
          for (let j = 0; j < 1 + Math.floor(k / 6); j++) {
            const what = shop(s2, { bulk: k < 12 ? 1 : 4, room: 0.72 });
            if (what) api.show(what);
          }
        }
      }
    },
    react: { first: [2, 4], gap: 0.17 },
  };
}

// ----- The page -----

const CSS = `
html, body { height: 960px !important; overflow: hidden !important; }
* { cursor: none !important; }
body { display: flex !important; flex-direction: column !important; }
.toolbar { position: static !important; flex-wrap: nowrap !important; padding: 8px 14px !important; min-height: 78px !important; }
.toolbar .tools, .chip, .keys, #p-log, #toasts, .spark, .crumbs > :not(#stage), .crumbs .logo, #shop-note, #tabs, #amount, #p-shop h2, #p-scene h2 small { display: none !important; }
.crumbs { flex: 1; min-width: 0; }
.crumbs strong { font-size: 22px !important; font-weight: 700 !important; color: var(--orange) !important; line-height: 1.1; white-space: normal !important; }
.balance { order: 0 !important; width: auto !important; margin-left: auto !important; flex-direction: column; align-items: flex-end !important; gap: 0 !important; }
.balance output { font-size: 40px !important; font-weight: 700 !important; line-height: 1.05; }
.balance .rate { font-size: 17px !important; }
.board { display: grid !important; grid-template-columns: repeat(4, minmax(0, 1fr)) !important; grid-template-rows: 424px auto 190px 1fr !important; gap: 6px !important; padding: 6px !important; flex: 1; min-height: 0 !important; height: auto !important; }
.left { display: contents !important; }
#p-scene { grid-column: 1 / -1 !important; grid-row: 1 !important; order: 0 !important; display: flex; flex-direction: column; padding: 4px !important; }
#p-scene h2 { display: none !important; }
.stage { height: auto !important; flex: 1 !important; min-height: 0 !important; }
.stage canvas { image-rendering: pixelated; }
.work-label b { font-size: 15px !important; }
.stat { grid-column: span 1 !important; grid-row: 2 !important; order: 1 !important; padding: 8px 4px !important; min-width: 0; overflow: hidden; text-align: center; }
.stat h2 { font-size: 14px !important; margin-bottom: 4px !important; white-space: nowrap; font-weight: 600 !important; }
.big { font-size: 21px !important; font-weight: 700 !important; white-space: nowrap; }
.sub { font-size: 13px !important; line-height: 1.25 !important; }
.sub.status { justify-content: center; }
.gauge { max-width: 112px !important; margin: 0 auto !important; }
.gauge text, .gauge .label { font-size: 16px !important; }
#p-uptime .sub:not(.status), #p-rev .sub, .stat .sub:last-child { display: none !important; }
.ops { display: none !important; }
#p-alerts { grid-column: 1 / -1 !important; grid-row: 3 !important; order: 2 !important; overflow: hidden !important; padding: 8px 12px !important; }
#p-alerts h2 { display: none !important; }
#alerts > .alert { position: static !important; box-shadow: none !important; background: transparent !important; border: 0 !important; padding: 0 !important; gap: 6px !important; }
#alerts .alert > p:not(.count) { display: none !important; }
#alerts .alert h3 { font-size: 22px !important; line-height: 1.15; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#alerts .alert .count { font-size: 16px !important; }
#alerts .alert .btn { min-height: 54px !important; font-size: 20px !important; font-weight: 600 !important; }
#alerts .alert .badge { font-size: 15px !important; }
#alerts .quiet { font-size: 20px !important; padding-top: 30px; }
#p-shop { grid-column: 1 / -1 !important; grid-row: 4 !important; order: 3 !important; min-height: 0 !important; overflow: hidden !important; display: flex !important; flex-direction: column; padding: 0 !important; }
#shop { flex: 1; min-height: 0; overflow: hidden !important; }
.item .desc, .item .fx, .item .warn { display: none !important; }
.item { padding: 10px 14px !important; }
.item strong { font-size: 21px !important; }
.item .count { font-size: 17px !important; }
.item .cost { font-size: 20px !important; }
`;

export function startRecording(api) {
  const q = new URLSearchParams(location.search);
  const sceneId = Math.max(0, Math.min(SCENES.length - 1, Number(q.get("scene") ?? 0) || 0));
  const seed = Math.floor(Number(q.get("seed") ?? 1)) || 1;
  const rnd = mulberry32(seed * 104729 + sceneId * 31 + 7);
  Math.random = mulberry32(seed * 7919 + 13);
  const scene = SCENES[sceneId];
  const moments = [];
  const rec = { ready: false, canvas: null, scene, scenes: SCENES, seed, moments, stats: {} };
  window.__record = rec;

  // Nothing saved, no sound, no dialogs left from an old visit.
  try {
    Storage.prototype.setItem = () => {};
  } catch {
    /* fine */
  }
  const style = document.createElement("style");
  style.textContent = CSS;
  document.head.append(style);
  for (const dlg of document.querySelectorAll("dialog")) if (dlg.open) dlg.close();
  const $ = (sel) => document.querySelector(sel);

  const sc = makeScene(sceneId, rnd);
  const now0 = Date.now();
  const st = sc.state;
  st.lang = "en";
  st.muted = true;
  st.stats.runStart = now0;
  st.lastSeen = now0;
  api.setState(st);
  api.fresh();
  api.draw();
  const state = () => api.getState();

  // ----- What the player does -----
  const clickWork = () => {
    const b = $("#btn-work");
    const r = b.getBoundingClientRect();
    b.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: r.left + r.width * (0.15 + rnd() * 0.7), clientY: r.top + r.height * (0.2 + rnd() * 0.5) }));
  };
  const tabOf = { hw: "hw", pw: "pw", cl: "cl", st: "st" };
  let tabUntil = 0;
  let clock = 0;
  const show = (kind) => {
    // Show what was bought, but do not jump between tabs every tenth of a second.
    if (clock < tabUntil || !tabOf[kind]) return;
    const b = $(`#tabs [data-tab="${tabOf[kind]}"]`);
    if (b && b.getAttribute("aria-selected") !== "true") {
      b.click();
      tabUntil = clock + (kind === "hw" ? 1 : 2.5);
    }
  };
  const give = (v) => {
    const s = state();
    if (!(v > 0) || s.reborn) return;
    s.money += v;
    s.runEarned += v;
    s.totalEarned += v;
  };
  const moment = (kind, text) => moments.push({ t: Math.round(clock * 10) / 10, kind, text });

  const helper = {
    get state() {
      return state();
    },
    d: () => derive(state()),
    give,
    show,
    moment,
    events: (ev) => api.handle(ev),
  };

  // Alerts: a short while after one fires the player reacts and clicks it away.
  let plan = null;
  let lastStage = derive(state()).stage;
  let outage = false;
  const reactToAlerts = (dt) => {
    const s = state();
    const inc = s.incident;
    if (!inc) {
      plan = null;
      return;
    }
    const def = incidentDef(inc.id);
    if (!plan || plan.id !== inc.id || plan.total !== inc.total) {
      const [lo, hi] = sc.react.first ?? [1.5, 3];
      let wait = lo + rnd() * (hi - lo);
      // "tight": wait until there are only a few seconds left (the clicks themselves need time).
      if (sc.react.tight) {
        const clicks = def.kind === "mash" ? inc.need * sc.react.gap : 0.4;
        wait = inc.total - clicks - 0.9 - rnd() * 0.9;
        if (sc.doomed) wait = inc.total + 5;
      }
      plan = { id: inc.id, total: inc.total, at: wait, next: wait, option: def.options ? def.options.findIndex((o) => o.ok) : 0 };
      // The deploy on Friday: a gamble, now and then.
      if (inc.id === "friday" && rnd() < 0.5) plan.option = 1;
      plan.elapsed = 0;
    }
    plan.elapsed += dt;
    const buttons = [...document.querySelectorAll("#alerts button[data-option]")];
    if (plan.elapsed < plan.next) return;
    const b = buttons.find((x) => Number(x.dataset.option) === (def.kind === "choice" ? plan.option : 0));
    if (!b) return;
    plan.next = plan.elapsed;
    if (def.kind !== "mash") plan.next = plan.elapsed + 99;
    const times = def.kind === "mash" ? Math.max(1, Math.round(dt / sc.react.gap)) : 1;
    for (let i = 0; i < times && b.isConnected && state().incident; i++) b.click();
  };

  // ----- The clock -----
  let last = performance.now();
  let clickAcc = 0;
  let readyAt = null;
  const tickFn = () => {
    const now = performance.now();
    const dt = Math.min(0.5, (now - last) / 1000);
    last = now;
    if (readyAt == null) return;
    clock = (now - readyAt) / 1000;
    sc.step(clock, dt, helper);
    // The shop shows the newest, biggest things at the bottom of its list.
    const shopBox = $("#shop");
    if (shopBox) shopBox.scrollTop = shopBox.scrollHeight;
    reactToAlerts(dt);
    const hz = sc.clicks(clock) ?? 0;
    clickAcc += hz * dt;
    while (clickAcc >= 1) {
      clickAcc -= 1;
      if (!state().reborn && !document.querySelector("dialog[open]")) clickWork();
    }
    // Notes for the editor: new places, outages, alerts.
    const s = state();
    const d = derive(s);
    if (d.stage !== lastStage) {
      moment("stage", `reached ${d.stage}`);
      lastStage = d.stage;
    }
    if ((s.outage > 0) !== outage) {
      outage = s.outage > 0;
      if (outage) moment("outage", "everything goes down");
      else moment("recovered", "back online");
    }
    if (s.incident && s.incident.id !== rec._inc) {
      rec._inc = s.incident.id;
      moment("alert", s.incident.id);
    }
    if (!s.incident) rec._inc = null;
    const total = Object.values(s.hw).reduce((a, b) => a + b, 0);
    rec.stats.machines = total;
    rec.stats.money = Math.round(s.money);
    rec.stats.stage = d.stage;
  };
  setInterval(tickFn, 100);

  // Ready once the first picture is drawn.
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      last = performance.now();
      readyAt = last;
      rec.ready = true;
    });
  });
}
