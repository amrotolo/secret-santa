/* Secret Santa: draw names, keep them secret, share wish lists.
 *
 * - One site can hold many Secret Santas. Each has its own web address, such as
 *   /2026-doggos, and its own organizer passcode.
 * - People add themselves (or the organizer adds them), then the organizer draws
 *   names. Nobody, including the organizer, is shown who has whom.
 * - Each person opens the site, picks their name, confirms it's really them and
 *   sees who they're buying for and that person's wish list.
 * - Runs in "live" mode against Supabase, or in "demo" mode where everything
 *   is saved in this browser only. The mode comes from /api/config.
 */
(function () {
  'use strict';

  // ---------- small helpers ----------

  const store = (area) => ({
    get(key, fallback) {
      try { const v = area.getItem(key); return v == null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
    },
    set(key, value) { try { area.setItem(key, JSON.stringify(value)); } catch (e) { /* storage unavailable */ } },
    del(key) { try { area.removeItem(key); } catch (e) { /* storage unavailable */ } }
  });
  const LS = store(window.localStorage);

  // Builds a DOM element. Text always goes in as text nodes, never as HTML.
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const k in (props || {})) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = true;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ICONS = {
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12M12 8c-1.500-4-6-4-6-1.500S9 8 12 8zm0 0c1.500-4 6-4 6-1.500S15 8 12 8z"/>',
    chevron: '<path d="M9 6l6 6-6 6"/>',
    hidden: '<path d="M3 3l18 18M10.600 6.200A9.800 9.800 0 0 1 12 6c5 0 9 6 9 6a15 15 0 0 1-3 3.400M6.500 7.600A15 15 0 0 0 3 12s4 6 9 6a9 9 0 0 0 3-.500"/>',
    eye: '<path d="M3 12s4-6 9-6 9 6 9 6-4 6-9 6-9-6-9-6z"/><circle cx="12" cy="12" r="2.500"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    check: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16.500v.010"/>',
    shuffle: '<path d="M4 7h3c5 0 5 10 10 10h3M4 17h3c1.700 0 2.800-1.100 3.700-2.500M20 7h-3c-1.700 0-2.800 1.100-3.700 2.500M17 4l3 3-3 3M17 14l3 3-3 3"/>'
  };
  function icon(name) {
    const span = document.createElement('span');
    span.innerHTML = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + ICONS[name] + '</svg>';
    return span.firstChild;
  }

  function newId(prefix) {
    return (prefix || 'x') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  function todayISO(offsetDays) {
    const d = new Date();
    d.setDate(d.getDate() + (offsetDays || 0));
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function daysUntil(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    const now = new Date();
    return Math.round((new Date(y, m - 1, d) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  }
  function longDate(iso) {
    const [y, m, d] = iso.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  }
  function httpsOrNull(url) {
    const u = String(url || '').trim();
    return /^https:\/\/\S+$/i.test(u) ? u : null;
  }

  // "2026 Doggos!" -> "2026-doggos": the short name used in a Secret Santa's web address.
  function slugify(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 49).replace(/-+$/, '');
  }
  const validSlug = (slug) => /^[a-z0-9][a-z0-9-]{1,48}$/.test(slug) && !['api', 'docs', 'new', 'admin'].includes(slug);
  function slugFromAddress() {
    let first = location.pathname.split('/').filter(Boolean)[0] || '';
    try { first = decodeURIComponent(first); } catch (e) { /* keep as typed */ }
    return slugify(first) || null;
  }

  // Picks who gives to whom: nobody gets themselves or anyone on their "can't be matched" list.
  // Returns { giverId: receiverId } or null when the rules allow no draw. (Demo mode only;
  // the live version does the same thing inside the database.)
  function drawNames(people) {
    const ids = people.map((p) => p.id);
    for (let attempt = 0; attempt < 2000; attempt++) {
      const to = ids.slice();
      for (let i = to.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [to[i], to[j]] = [to[j], to[i]]; }
      if (people.every((p, i) => to[i] !== p.id && !(p.exclude || []).includes(to[i]))) {
        const out = {}; ids.forEach((id, i) => { out[id] = to[i]; }); return out;
      }
    }
    return null;
  }

  // ---------- data stores ----------
  // Both stores expose the same async methods, so the screens don't care which is in use.
  // Calls that need permission return a status: 'ok', 'bad', 'locked', 'unset', 'invalid',
  // 'full', 'drawn' or 'impossible' (open and adminGet return { status, ... }).

  function liveStore(cfg) {
    const base = cfg.supabaseUrl.replace(/\/$/, '') + '/rest/v1/rpc/';
    const headers = { apikey: cfg.supabaseAnonKey, Authorization: 'Bearer ' + cfg.supabaseAnonKey, 'Content-Type': 'application/json' };
    const rpc = (fn, body) => fetch(base + fn, { method: 'POST', headers, body: JSON.stringify(body || {}) })
      .then((r) => { if (!r.ok) throw new Error(fn + ' failed: ' + r.status); return r.json(); });
    return {
      eventCreate: (ev, title, pass) => rpc('ss_event_create', { p_event: ev, p_title: title, p_pass: pass }),
      getState: (ev) => rpc('ss_get_state', { p_event: ev }),
      join: (ev, id, name) => rpc('ss_join', { p_event: ev, p_id: id, p_name: name }),
      open: (ev, person) => rpc('ss_open', { p_event: ev, p_person: person }),
      meSave: (ev, person, note, ready) => rpc('ss_me_save', { p_event: ev, p_person: person, p_note: note, p_ready: ready }),
      wishSave: (ev, person, wish) => rpc('ss_wish_save', { p_event: ev, p_person: person, p_wish: wish }),
      wishDelete: (ev, person, id) => rpc('ss_wish_delete', { p_event: ev, p_person: person, p_id: id }),
      adminGet: (ev, pass) => rpc('ss_admin_get', { p_event: ev, p_pass: pass }),
      adminSave: (ev, pass, cfg2) => rpc('ss_admin_save', { p_event: ev, p_pass: pass, p_cfg: cfg2 }),
      adminDraw: (ev, pass) => rpc('ss_admin_draw', { p_event: ev, p_pass: pass }),
      adminResetDraw: (ev, pass) => rpc('ss_admin_reset_draw', { p_event: ev, p_pass: pass })
    };
  }

  const DEMO_KEY = 'ss-demo-v3';
  const DEMO_SAMPLE = 'family-secret-santa';
  function demoSeed() {
    const person = (id, name, exclude, note) => ({ id, name, gives_to: null, exclude, wish_note: note, ready: false });
    const people = [
      person('alex', 'Alex', ['sam'], 'I like cooking and anything for the kitchen. No candles, please.'),
      person('sam', 'Sam', ['alex'], 'Cozy things, tea, and puzzles.'),
      person('jordan', 'Jordan', [], 'Surprise me! I run a lot and I love coffee.'),
      person('priya', 'Priya', [], null),
      person('mateo', 'Mateo', [], 'Board games or anything for camping.')
    ];
    const match = drawNames(people);
    people.forEach((p) => { p.gives_to = match[p.id]; });
    people[2].ready = true;
    const wish = (id, who, title, note) => ({ id, person_id: who, title, url: 'https://example.com/', note });
    const events = {};
    events[DEMO_SAMPLE] = {
      settings: { title: 'Family Secret Santa', budget: '$40', exchange_date: todayISO(18), details: "Bring your wrapped gift to dinner at Grandma June's.", admin: '1234', drawn: true, allow_join: true },
      people,
      wishes: [
        wish('w1', 'alex', 'Olive wood salad servers', null), wish('w2', 'alex', 'Hot sauce sampler', 'The spicier the better'),
        wish('w3', 'sam', '1000-piece puzzle', 'Landscapes or maps'), wish('w4', 'sam', 'Loose leaf tea sampler', null),
        wish('w5', 'jordan', 'Running socks', 'Size medium'), wish('w6', 'mateo', 'Headlamp', null), wish('w7', 'mateo', 'Travel-size card game', null)
      ]
    };
    return { events };
  }
  function demoStore() {
    const load = () => LS.get(DEMO_KEY, null) || demoSeed();
    const save = (d) => LS.set(DEMO_KEY, d);
    const wishesOf = (e, id) => e.wishes.filter((w) => w.person_id === id).map((w) => ({ id: w.id, title: w.title, url: w.url, note: w.note }));
    const api = {
      eventCreate(ev, title, pass) {
        const d = load();
        if (!validSlug(ev) || !String(title || '').trim() || String(pass || '').length < 4) return 'invalid';
        if (d.events[ev]) return 'taken';
        d.events[ev] = { settings: { title: title.trim(), budget: null, exchange_date: null, details: null, admin: pass, drawn: false, allow_join: true }, people: [], wishes: [] };
        save(d); return 'ok';
      },
      getState(ev) {
        const d = load(); save(d);   // save so the seeded draw stays the same between visits
        const e = d.events[ev];
        if (!e) return null;
        const s = e.settings;
        return {
          settings: { title: s.title, budget: s.budget, exchange_date: s.exchange_date, details: s.details, drawn: s.drawn, allow_join: s.allow_join },
          people: e.people.map((p) => ({ id: p.id, name: p.name, ready: p.ready }))
        };
      },
      join(ev, id, name) {
        const d = load(); const e = d.events[ev]; const n = String(name || '').trim().slice(0, 40);
        if (!e || !n) return 'invalid';
        if (e.settings.drawn) return 'drawn';
        if (!e.settings.allow_join) return 'closed';
        if (e.people.length >= 30) return 'full';
        if (e.people.some((p) => p.name.toLowerCase() === n.toLowerCase())) return 'taken';
        e.people.push({ id, name: n, gives_to: null, exclude: [], wish_note: null, ready: false });
        save(d); return 'ok';
      },
      open(ev, id) {
        const e = load().events[ev]; const me = e && e.people.find((x) => x.id === id);
        if (!me) return { status: 'bad' };
        const to = e.people.find((x) => x.id === me.gives_to);
        return {
          status: 'ok',
          me: { wish_note: me.wish_note, ready: me.ready, wishes: wishesOf(e, me.id) },
          match: to ? { id: to.id, name: to.name, wish_note: to.wish_note, wishes: wishesOf(e, to.id) } : null
        };
      },
      meSave(ev, id, note, ready) {
        const d = load(); const e = d.events[ev]; const me = e && e.people.find((x) => x.id === id);
        if (!me) return 'bad';
        me.wish_note = (note || '').trim() || null; me.ready = !!ready; save(d); return 'ok';
      },
      wishSave(ev, id, wish) {
        const d = load(); const e = d.events[ev]; const me = e && e.people.find((x) => x.id === id);
        if (!me) return 'bad';
        const existing = e.wishes.find((w) => w.id === wish.id);
        if (existing && existing.person_id !== me.id) return 'bad';
        if (!existing && e.wishes.filter((w) => w.person_id === me.id).length >= 20) return 'full';
        if (existing) Object.assign(existing, wish); else e.wishes.push(Object.assign({ person_id: me.id }, wish));
        save(d); return 'ok';
      },
      wishDelete(ev, id, wishId) {
        const d = load(); const e = d.events[ev];
        if (!e) return 'bad';
        e.wishes = e.wishes.filter((w) => !(w.id === wishId && w.person_id === id)); save(d); return 'ok';
      },
      adminGet(ev, pass) {
        const e = load().events[ev];
        if (!e || pass !== e.settings.admin) return { status: 'bad' };
        return { status: 'ok', people: e.people.map((p) => ({ id: p.id, name: p.name, exclude: p.exclude.slice() })) };
      },
      adminSave(ev, pass, cfg) {
        const d = load(); const e = d.events[ev];
        if (!e || pass !== e.settings.admin) return 'bad';
        if (cfg.people.length > 30) return 'full';
        const sameSet = cfg.people.length === e.people.length && cfg.people.every((p) => e.people.some((o) => o.id === p.id));
        if (e.settings.drawn && !sameSet) return 'drawn';
        Object.assign(e.settings, { title: cfg.title || e.settings.title, budget: cfg.budget || null, exchange_date: cfg.exchange_date || null, details: cfg.details || null, allow_join: cfg.allow_join !== false });
        if (cfg.new_pass) e.settings.admin = cfg.new_pass;
        const ids = cfg.people.map((p) => p.id);
        e.people = cfg.people.map((p) => {
          const old = e.people.find((o) => o.id === p.id) || { gives_to: null, wish_note: null, ready: false, exclude: [] };
          const exclude = e.settings.drawn ? old.exclude : (p.exclude || []).filter((x) => x !== p.id && ids.includes(x));
          return Object.assign({}, old, { id: p.id, name: p.name, exclude });
        });
        e.wishes = e.wishes.filter((w) => ids.includes(w.person_id));
        save(d); return 'ok';
      },
      adminDraw(ev, pass) {
        const d = load(); const e = d.events[ev];
        if (!e || pass !== e.settings.admin) return 'bad';
        if (e.settings.drawn) return 'drawn';
        if (e.people.length < 3) return 'invalid';
        const match = drawNames(e.people);
        if (!match) return 'impossible';
        e.people.forEach((p) => { p.gives_to = match[p.id]; p.ready = false; });
        e.settings.drawn = true; save(d); return 'ok';
      },
      adminResetDraw(ev, pass) {
        const d = load(); const e = d.events[ev];
        if (!e || pass !== e.settings.admin) return 'bad';
        e.people.forEach((p) => { p.gives_to = null; p.ready = false; });
        e.settings.drawn = false; save(d); return 'ok';
      }
    };
    // Make every method async so it matches the live store.
    const wrapped = {};
    Object.keys(api).forEach((k) => { wrapped[k] = (...args) => Promise.resolve(api[k](...args)); });
    wrapped.reset = () => { LS.del(DEMO_KEY); };
    return wrapped;
  }

  // ---------- app state ----------

  const S = {
    demo: true,
    store: null,
    event: slugFromAddress(),   // which Secret Santa this address points at; null on the home page
    data: null,              // what everyone may see: event details and the people taking part (null if not found)
    viewer: null,            // the person id chosen on this device for this Secret Santa
    mine: null,              // this person's page: { me, match }
    revealed: false,         // the match stays covered until the viewer taps to reveal
    screen: 'entry',         // 'landing' | 'missing' | 'entry' | 'home' | 'settings'
    adminPass: null,         // kept in memory only
    draft: null              // working copy on the settings screen
  };
  const $app = document.getElementById('app');
  const $modal = document.getElementById('modal-root');

  const person = (id) => S.data.people.find((p) => p.id === id);
  const colorOf = (id, list) => 'c' + (Math.max(0, (list || S.data.people).findIndex((p) => p.id === id)) % 4);

  const viewerKey = () => 'ss-viewer:' + S.event;
  async function refresh() {
    if (!S.event) { S.data = null; document.title = 'Secret Santa'; return; }
    S.data = await S.store.getState(S.event);
    document.title = S.data ? S.data.settings.title : 'Secret Santa';
    if (S.data && S.viewer && !person(S.viewer)) signOut();
  }
  // Loads whichever Secret Santa the address points at and picks the first screen.
  async function loadEvent() {
    S.event = slugFromAddress();
    S.viewer = S.event ? LS.get(viewerKey(), null) : null;
    S.mine = null; S.revealed = false; S.draft = null;
    await refresh();
    if (!S.event) S.screen = 'landing';
    else if (!S.data) S.screen = 'missing';
    else S.screen = (await reloadMine()) ? 'home' : 'entry';
  }
  async function goTo(path) {
    history.pushState(null, '', path);
    S.adminPass = null;
    await loadEvent(); render(); window.scrollTo(0, 0);
  }
  // Re-reads this person's own details and match.
  async function reloadMine() {
    if (!S.viewer) { S.mine = null; return false; }
    const r = await S.store.open(S.event, S.viewer);
    if (r.status !== 'ok') { S.mine = null; return false; }
    S.mine = r; return true;
  }
  function signOut() {
    S.viewer = null; S.mine = null; S.revealed = false;
    if (S.event) LS.del(viewerKey());
  }

  let toastTimer = null;
  function toast(message) {
    document.querySelectorAll('.toast').forEach((t) => t.remove());
    document.body.append(h('div', { class: 'toast', role: 'status' }, message));
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => document.querySelectorAll('.toast').forEach((t) => t.remove()), 4500);
  }
  const STATUS_TEXT = {
    bad: "That code isn't right. Try again.",
    locked: 'Too many wrong tries. Wait 15 minutes and try again.',
    invalid: "Something in that form isn't valid. Check it and try again.",
    full: "That's the maximum allowed.",
    unset: 'No code has been set yet.',
    drawn: 'Names have already been drawn. Reset the draw before adding or removing people.',
    closed: 'The organizer has turned off joining. Ask them to add you.',
    taken: 'That name is already on the list. If it is you, go back and tap your name.',
    impossible: 'Those rules leave no way to match everyone. Remove a "can\'t be matched with" rule and try again.'
  };
  function fail(status) { toast(STATUS_TEXT[status] || "That didn't work. Please try again."); }
  async function guard(promise) {
    try { return await promise; } catch (e) { toast("Couldn't reach the server. Check your connection and try again."); return null; }
  }
  // Runs a change to the viewer's own page, then redraws the screen.
  async function act(promise) {
    const r = await guard(promise);
    if (r === null) return false;
    if (r !== 'ok') { fail(r); return false; }
    await refresh(); await reloadMine(); render();
    return true;
  }

  // ---------- dialogs ----------

  function closeModal() { $modal.textContent = ''; }
  function openModal(label, ...content) {
    const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, content);
    const overlay = h('div', { class: 'overlay', onclick: (e) => { if (e.target === overlay) closeModal(); } }, sheet);
    $modal.textContent = '';
    $modal.append(overlay);
    const first = sheet.querySelector('input, button');
    if (first) first.focus();
  }

  // The only gate: a clear reminder to open your own name and nobody else's.
  function confirmIdentity(id) {
    const p = person(id);
    const open = async () => {
      const r = await guard(S.store.open(S.event, id));
      if (r === null) return;
      if (r.status !== 'ok') { fail(r.status); return; }
      S.viewer = id; S.mine = r; S.revealed = false;
      LS.set(viewerKey(), id);
      closeModal(); await refresh(); S.screen = 'home'; render();
    };
    openModal('Confirm who you are',
      h('div', { class: 'row' },
        h('span', { class: 'avatar big ' + colorOf(id) }, p.name.charAt(0).toUpperCase()),
        h('h2', null, 'Are you ' + p.name + '?')),
      h('p', null, "You'll see who " + p.name + ' is buying a gift for.'),
      h('div', { class: 'notice warn' }, icon('alert'),
        h('span', null, "If you're not " + p.name + ', please go back. Opening this would spoil the surprise for someone else.')),
      h('button', { class: 'btn primary big', type: 'button', onclick: open }, "Yes, I'm " + p.name),
      h('button', { class: 'btn big', type: 'button', onclick: closeModal }, 'No, go back'));
  }

  // Lets someone add themselves before names are drawn.
  function joinDialog() {
    const input = h('input', { id: 'join-name', type: 'text', maxlength: '40', autocomplete: 'given-name', placeholder: 'e.g. Jordan' });
    const err = h('div', { class: 'error', role: 'alert' });
    const submit = async () => {
      const name = input.value.trim();
      if (!name) { err.textContent = 'Type your name.'; return; }
      const id = newId('p');
      const r = await guard(S.store.join(S.event, id, name));
      if (r === null) return;
      if (r !== 'ok') { err.textContent = STATUS_TEXT[r] || STATUS_TEXT.invalid; return; }
      S.viewer = id; LS.set(viewerKey(), id); S.revealed = false;
      closeModal(); await refresh(); await reloadMine(); S.screen = 'home'; render();
      toast("You're in! Add a few wishes for your Secret Santa.");
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    openModal('Join this Secret Santa',
      h('h2', null, 'Join ' + S.data.settings.title),
      h('p', null, "Add your name to the list. You can add your wishes right away, and you'll see who you're buying for once names are drawn."),
      h('div', { class: 'field' }, h('label', { for: 'join-name' }, 'Your name'), input),
      err,
      h('button', { class: 'btn primary big', type: 'button', onclick: submit }, 'Join'),
      h('button', { class: 'btn big', type: 'button', onclick: closeModal }, 'Cancel'));
  }

  function adminDialog() {
    const input = h('input', { id: 'pass', type: 'password', maxlength: '72', autocomplete: 'off' });
    const err = h('div', { class: 'error', role: 'alert' });
    const submit = async () => {
      const pass = input.value;
      if (pass.length < 4) { err.textContent = 'Use at least 4 characters.'; return; }
      const r = await guard(S.store.adminGet(S.event, pass));
      if (r === null) return;
      if (r.status !== 'ok') { err.textContent = STATUS_TEXT[r.status] || STATUS_TEXT.bad; return; }
      S.adminPass = pass;
      closeModal(); await openSettings();
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); });
    openModal('Organizer passcode',
      h('h2', null, 'Organizer passcode'),
      h('p', null, 'Enter the passcode that was chosen when this Secret Santa was created.'),
      S.demo && S.event === DEMO_SAMPLE ? h('div', { class: 'notice' }, icon('alert'), h('span', null, 'Demo passcode: 1234')) : null,
      h('div', { class: 'field' }, h('label', { for: 'pass' }, 'Passcode'), input),
      err,
      h('button', { class: 'btn primary big', type: 'button', onclick: submit }, 'Open Settings'),
      h('button', { class: 'btn big', type: 'button', onclick: closeModal }, 'Cancel'));
  }

  function wishDialog(existing) {
    const w = existing || {};
    const title = h('input', { id: 'w-title', type: 'text', maxlength: '200', placeholder: 'e.g. Wool socks', value: w.title || '' });
    const link = h('input', { id: 'w-link', type: 'url', placeholder: 'https://…', value: w.url || '' });
    const note = h('input', { id: 'w-note', type: 'text', maxlength: '300', value: w.note || '' });
    const err = h('div', { class: 'error', role: 'alert' });
    const save = async () => {
      err.textContent = '';
      const t = title.value.trim();
      if (!t) { err.textContent = 'Give the wish a name.'; title.focus(); return; }
      const raw = link.value.trim(); const url = httpsOrNull(raw);
      if (raw && !url) { err.textContent = 'The link needs to start with https://'; link.focus(); return; }
      const r = await guard(S.store.wishSave(S.event, S.viewer, { id: w.id || newId('w'), title: t, url, note: note.value.trim() || null }));
      if (r === null) return;
      if (r !== 'ok') { err.textContent = STATUS_TEXT[r] || STATUS_TEXT.invalid; return; }
      closeModal(); await reloadMine(); render();
    };
    openModal(existing ? 'Edit wish' : 'Add a wish',
      h('div', { class: 'row between' }, h('h2', null, existing ? 'Edit wish' : 'Add a wish'),
        h('button', { class: 'linkbtn', type: 'button', onclick: closeModal }, 'Cancel')),
      h('div', { class: 'field' }, h('label', { for: 'w-title' }, 'What would you like?'), title),
      h('div', { class: 'field' }, h('label', { for: 'w-link' }, 'Link (optional)'), link),
      h('div', { class: 'field' }, h('label', { for: 'w-note' }, 'Size, color or notes (optional)'), note),
      err,
      h('button', { class: 'btn primary big', type: 'button', onclick: save }, 'Save wish'));
  }

  // ---------- screens ----------

  function demoBar() {
    if (!S.demo) return null;
    return h('div', { class: 'demo-bar' },
      h('span', null, 'Demo: changes are saved only in this browser.'),
      h('button', { type: 'button', onclick: async () => { signOut(); S.store.reset(); S.adminPass = null; await loadEvent(); render(); toast('Demo reset.'); } }, 'Reset'));
  }
  const settingsLink = () => h('div', { style: 'text-align:center' },
    h('button', { class: 'linkbtn', type: 'button', onclick: () => (S.adminPass ? openSettings() : adminDialog()) }, icon('lock'), 'Organizer settings (passcode)'));

  // The home page: start a new Secret Santa.
  function landingScreen() {
    let edited = false;
    const title = h('input', { id: 'n-title', type: 'text', maxlength: '80', placeholder: 'e.g. 2026 Doggos' });
    const slug = h('input', { id: 'n-slug', type: 'text', maxlength: '49', placeholder: '2026-doggos', autocapitalize: 'none', spellcheck: 'false' });
    const pass = h('input', { id: 'n-pass', type: 'password', maxlength: '72', autocomplete: 'new-password', placeholder: 'At least 4 characters' });
    const preview = h('div', { class: 'small muted', style: 'overflow-wrap:anywhere' });
    const err = h('div', { class: 'error', role: 'alert' });
    const draw = () => { preview.textContent = 'Your link will be ' + location.host + '/' + (slugify(slug.value) || '…'); };
    title.addEventListener('input', () => { if (!edited) slug.value = slugify(title.value); draw(); });
    slug.addEventListener('input', () => { edited = true; draw(); });
    slug.addEventListener('blur', () => { slug.value = slugify(slug.value); draw(); });
    const create = async () => {
      err.textContent = '';
      const t = title.value.trim(); const ev = slugify(slug.value);
      if (!t) { err.textContent = 'Give your Secret Santa a name.'; title.focus(); return; }
      if (!validSlug(ev)) { err.textContent = 'The link name needs at least 2 letters or numbers.'; slug.focus(); return; }
      if (pass.value.length < 4) { err.textContent = 'Choose a passcode with at least 4 characters.'; pass.focus(); return; }
      const r = await guard(S.store.eventCreate(ev, t, pass.value));
      if (r === null) return;
      if (r === 'taken') { err.textContent = 'That link name is already in use. Try a different one.'; slug.focus(); return; }
      if (r !== 'ok') { err.textContent = STATUS_TEXT[r] || STATUS_TEXT.invalid; return; }
      const chosen = pass.value;
      await goTo('/' + ev);
      S.adminPass = chosen;
      await openSettings();
      toast('Created! Add the details, then share your link.');
    };
    draw();
    return h('div', { class: 'stack entry' },
      demoBar(),
      h('div', { class: 'entry-head' },
        h('div', { class: 'logo' }, icon('gift')),
        h('h1', null, 'Secret Santa'),
        h('p', { class: 'muted', style: 'margin:0;max-width:320px' }, 'Draw names, keep them secret, and share wish lists. No accounts needed.')),
      h('div', { class: 'card' },
        h('h2', { style: 'font-size:20px' }, 'Start a Secret Santa'),
        h('div', { class: 'field' }, h('label', { for: 'n-title' }, 'Name of your group'), title),
        h('div', { class: 'field' }, h('label', { for: 'n-slug' }, 'Link name'), slug, preview),
        h('div', { class: 'field' }, h('label', { for: 'n-pass' }, 'Organizer passcode'), pass,
          h('div', { class: 'small muted' }, "You'll need this to change settings and draw names.")),
        err,
        h('button', { class: 'btn primary big', type: 'button', onclick: create }, 'Create')),
      h('div', { class: 'notice' }, icon('check'), h('span', null, 'After you create it, share the link. Everyone adds their own name and wishes, then you draw names.')),
      S.demo ? h('button', { class: 'btn big', type: 'button', onclick: () => goTo('/' + DEMO_SAMPLE) }, 'Open the sample group') : null,
      h('p', { class: 'small muted', style: 'text-align:center;margin:0' }, 'Joining one? Open the link your organizer sent you.'));
  }

  function missingScreen() {
    return h('div', { class: 'stack entry' },
      demoBar(),
      h('div', { class: 'entry-head' },
        h('div', { class: 'logo' }, icon('gift')),
        h('h1', { style: 'font-size:30px' }, "We couldn't find that Secret Santa"),
        h('p', { class: 'muted', style: 'margin:0' }, 'Check the link with your organizer. It should look like ' + location.host + '/group-name.')),
      h('button', { class: 'btn primary big', type: 'button', onclick: () => goTo('/') }, 'Start a new Secret Santa'));
  }

  function entryScreen() {
    const people = S.data.people;
    const s = S.data.settings;
    const canJoin = !s.drawn && s.allow_join && people.length < 30;
    return h('div', { class: 'stack entry' },
      demoBar(),
      h('div', { class: 'entry-head' },
        h('div', { class: 'logo' }, icon('gift')),
        h('div', { class: 'site-title' }, s.title),
        h('h1', null, 'Who are you?')),
      people.length
        ? h('div', { class: 'stack' }, people.map((p) => h('button', { class: 'person-btn', type: 'button', onclick: () => confirmIdentity(p.id) },
          h('span', { class: 'avatar ' + colorOf(p.id) }, p.name.charAt(0).toUpperCase()), h('span', { class: 'grow' }, p.name), icon('chevron'))))
        : h('p', { class: 'empty', style: 'padding:8px 12px' }, canJoin ? 'Nobody has joined yet. Be the first!' : 'Nobody has been added yet.'),
      canJoin ? h('button', { class: 'btn dashed big', type: 'button', onclick: joinDialog }, icon('plus'), people.length ? "I'm not on the list yet: join" : 'Join this Secret Santa') : null,
      !canJoin && s.drawn ? h('p', { class: 'small muted', style: 'text-align:center;margin:0' }, 'Names have been drawn, so joining is closed. Not on the list? Ask the organizer.') : null,
      !canJoin && !s.drawn && !s.allow_join ? h('p', { class: 'small muted', style: 'text-align:center;margin:0' }, 'Not on the list? Ask the organizer to add you.') : null,
      h('div', { class: 'entry-foot' },
        h('div', { class: 'notice' }, icon('hidden'), h('span', null, "Please open only your own name. Nobody is shown the full list of matches, not even the organizer.")),
        settingsLink()));
  }

  function eventCard() {
    const s = S.data.settings;
    const rows = [];
    if (s.exchange_date) {
      const days = daysUntil(s.exchange_date);
      const when = days > 1 ? days + ' days left' : days === 1 ? 'tomorrow' : days === 0 ? 'today' : 'this has passed';
      rows.push(['Gift exchange', longDate(s.exchange_date) + ' · ' + when]);
    }
    if (s.budget) rows.push(['Budget', s.budget]);
    if (s.details) rows.push(['Details', s.details]);
    if (!rows.length) return null;
    return h('div', { class: 'card' }, rows.map(([label, value]) =>
      h('div', { class: 'field', style: 'gap:2px' }, h('div', { class: 'label' }, label), h('div', { style: 'font-weight:600' }, value))));
  }

  function wishCard(w, editable) {
    const url = httpsOrNull(w.url);
    return h('div', { class: 'card item' },
      h('div', { class: 'item-text' }, h('div', { class: 'item-title' }, w.title), w.note ? h('div', { class: 'item-note' }, w.note) : null),
      editable
        ? h('div', { class: 'edit-row' },
          h('button', { class: 'btn sm', type: 'button', onclick: () => wishDialog(w) }, 'Edit'),
          h('button', { class: 'btn sm danger', type: 'button', onclick: (e) => {
            const b = e.currentTarget;
            if (b.dataset.sure) { act(S.store.wishDelete(S.event, S.viewer, w.id)); return; }
            b.dataset.sure = '1'; b.textContent = 'Tap again to delete';
            setTimeout(() => { delete b.dataset.sure; b.textContent = 'Delete'; }, 3000);
          } }, 'Delete'),
          url ? h('a', { class: 'btn sm', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'View item') : null)
        : url ? h('div', { class: 'actions' }, h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener noreferrer' }, 'View item')) : null);
  }

  function matchSection() {
    const me = person(S.viewer);
    const match = S.mine.match;
    if (!S.data.settings.drawn || !match) {
      return h('div', { class: 'notice' }, icon('clock'),
        h('span', null, "Names haven't been drawn yet. Add your wishes below so your Secret Santa knows what you'd like."));
    }
    if (!S.revealed) {
      return h('div', { class: 'card reveal' },
        h('div', { class: 'label' }, me.name + ', you are buying a gift for'),
        h('div', { class: 'reveal-cover' }, icon('hidden'), h('span', null, 'Hidden')),
        h('button', { class: 'btn primary big', type: 'button', onclick: () => { S.revealed = true; render(); } }, icon('eye'), 'Tap to reveal'),
        h('div', { class: 'small muted', style: 'text-align:center' }, 'Make sure nobody is looking over your shoulder.'));
    }
    const ready = S.mine.me.ready;
    return h('div', { class: 'stack' },
      h('div', { class: 'card reveal' },
        h('div', { class: 'label' }, me.name + ', you are buying a gift for'),
        h('div', { class: 'row' }, h('span', { class: 'avatar big ' + colorOf(match.id) }, match.name.charAt(0).toUpperCase()),
          h('div', { class: 'reveal-name' }, match.name)),
        h('button', { class: 'btn', type: 'button', onclick: () => { S.revealed = false; render(); } }, icon('hidden'), 'Hide again'),
        h('div', { class: 'setting-row', style: 'border-top:1px solid var(--line)' },
          h('div', null, h('div', { class: 't' }, "I've got my gift"), h('div', { class: 'small muted' }, 'Lets everyone see how many are ready')),
          h('div', { class: 'row', style: 'gap:6px' }, h('span', { class: 'switch-label' }, ready ? 'Yes' : 'No'),
            h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(ready), 'aria-label': "I've got my gift",
              onclick: () => act(S.store.meSave(S.event, S.viewer, S.mine.me.wish_note, !ready)) }, h('span'))))),
      h('div', { class: 'section-head' }, h('h2', null, match.name + "'s wish list")),
      match.wish_note ? h('div', { class: 'card' }, h('div', { class: 'label' }, 'A note from ' + match.name), h('div', null, match.wish_note)) : null,
      match.wishes.map((w) => wishCard(w, false)),
      !match.wish_note && !match.wishes.length
        ? h('p', { class: 'empty', style: 'padding:16px 12px' }, match.name + " hasn't added any wishes yet. Check back later.") : null);
  }

  function homeScreen() {
    const me = person(S.viewer);
    const people = S.data.people;
    const readyCount = people.filter((p) => p.ready).length;
    const note = h('input', { id: 'my-note', type: 'text', maxlength: '500', placeholder: 'e.g. I love coffee and cozy socks', value: S.mine.me.wish_note || '' });
    return h('div', { class: 'stack' },
      demoBar(),
      h('div', { class: 'stack topbar', style: 'gap:0;padding:0 4px' },
        h('h1', null, S.data.settings.title),
        h('div', { class: 'viewing' },
          h('span', { class: 'muted' }, "You're viewing as ", h('strong', null, me.name)),
          h('button', { class: 'linkbtn', type: 'button', onclick: () => { signOut(); S.screen = 'entry'; render(); } }, 'Change who I am'))),
      eventCard(),
      matchSection(),
      h('div', { class: 'section-head' }, h('h2', null, 'Your wish list'), h('span', { class: 'small muted' }, 'Only your Secret Santa sees this')),
      h('div', { class: 'card' },
        h('div', { class: 'field' }, h('label', { for: 'my-note' }, 'A note for your Secret Santa'), note),
        h('button', { class: 'btn', type: 'button', onclick: async () => { if (await act(S.store.meSave(S.event, S.viewer, note.value, S.mine.me.ready))) toast('Note saved.'); } }, 'Save note')),
      S.mine.me.wishes.map((w) => wishCard(w, true)),
      S.mine.me.wishes.length < 20 ? h('button', { class: 'btn dashed', type: 'button', onclick: () => wishDialog(null) }, icon('plus'), 'Add a wish') : null,
      h('div', { class: 'section-head' }, h('h2', null, "Who's in"),
        S.data.settings.drawn ? h('span', { class: 'small muted' }, readyCount + ' of ' + people.length + ' have their gift') : null),
      h('div', { class: 'card' }, h('div', { class: 'pills' }, people.map((p) =>
        h('span', { class: 'pill ' + colorOf(p.id), style: 'display:inline-flex;align-items:center;gap:4px' }, p.ready ? icon('check') : null, p.name))),
        S.data.settings.drawn ? h('div', { class: 'small muted' }, 'A check mark means that person has their gift ready.') : null),
      settingsLink());
  }

  // ---------- settings ----------

  async function openSettings() {
    const r = await guard(S.store.adminGet(S.event, S.adminPass));
    if (!r || r.status !== 'ok') { if (r) fail(r.status); return false; }
    await refresh();
    const s = S.data.settings;
    S.draft = { title: s.title, budget: s.budget || '', exchange_date: s.exchange_date || '', details: s.details || '', allow_join: s.allow_join, new_pass: null, editing: null, people: r.people };
    S.screen = 'settings'; render();
    return true;
  }
  async function saveSettings() {
    const d = S.draft;
    if (d.people.some((p) => !p.name.trim())) { toast('Every person needs a name.'); return false; }
    const cfg = {
      title: d.title.trim(), budget: d.budget.trim(), exchange_date: d.exchange_date, details: d.details.trim(), allow_join: d.allow_join,
      people: d.people.map((p) => ({ id: p.id, name: p.name.trim(), exclude: p.exclude }))
    };
    if (d.new_pass) cfg.new_pass = d.new_pass;
    const status = await guard(S.store.adminSave(S.event, S.adminPass, cfg));
    if (status === null) return false;
    if (status !== 'ok') { fail(status); return false; }
    if (d.new_pass) { S.adminPass = d.new_pass; d.new_pass = null; }
    await refresh();
    return true;
  }
  // "Tap again" confirmation for buttons that can't be undone.
  function confirmTap(label, sureLabel, run) {
    return (e) => {
      const b = e.currentTarget;
      if (b.dataset.sure) { delete b.dataset.sure; run(); return; }
      b.dataset.sure = '1'; b.textContent = sureLabel;
      setTimeout(() => { if (b.isConnected && b.dataset.sure) { delete b.dataset.sure; b.textContent = label; } }, 4000);
    };
  }

  function settingsScreen() {
    const d = S.draft;
    const drawn = S.data.settings.drawn;
    const nameOf = (id) => (d.people.find((p) => p.id === id) || {}).name || '?';
    const pills = (ids) => ids.length
      ? h('div', { class: 'pills' }, ids.map((id) => h('span', { class: 'pill ' + colorOf(id, d.people) }, nameOf(id))))
      : h('div', { class: 'small muted' }, 'No rules: can be matched with anyone');

    const personCard = (p) => {
      if (d.editing !== p.id || drawn) {
        return h('div', { class: 'card' },
          h('div', { class: 'row between' },
            h('div', { class: 'row' }, h('span', { class: 'avatar ' + colorOf(p.id, d.people) }, (p.name || '?').charAt(0).toUpperCase()),
              h('div', { style: 'font-weight:600;font-size:17px' }, p.name || 'New person')),
            drawn ? null : h('button', { class: 'btn sm', type: 'button', onclick: () => { d.editing = p.id; render(); } }, 'Edit')),
          h('div', { class: 'field' }, h('div', { class: 'label' }, "Can't be matched with"), pills(p.exclude)));
      }
      const name = h('input', { id: 'p-name', type: 'text', maxlength: '40', value: p.name, oninput: (e) => { p.name = e.target.value; } });
      const others = d.people.filter((o) => o.id !== p.id);
      // Rules always apply both ways: if Alex can't get Sam, Sam can't get Alex.
      const toggle = (o) => {
        const on = p.exclude.includes(o.id);
        p.exclude = on ? p.exclude.filter((x) => x !== o.id) : p.exclude.concat(o.id);
        o.exclude = on ? o.exclude.filter((x) => x !== p.id) : o.exclude.filter((x) => x !== p.id).concat(p.id);
        render();
      };
      return h('div', { class: 'card' },
        h('div', { class: 'field' }, h('label', { for: 'p-name' }, 'Name'), name),
        others.length ? h('div', { class: 'field' }, h('div', { class: 'label' }, "Can't be matched with (tap to add or remove)"),
          h('div', { class: 'pills' }, others.map((o) => {
            const on = p.exclude.includes(o.id);
            return h('button', { class: 'pill ' + (on ? colorOf(o.id, d.people) : ''), type: 'button', 'aria-pressed': String(on), onclick: () => toggle(o) },
              on ? icon('check') : null, o.name || 'New person');
          })),
          h('div', { class: 'small muted' }, 'Useful for couples or people who already exchange gifts. The rule applies both ways.')) : null,
        h('div', { class: 'row' },
          h('button', { class: 'btn primary grow', type: 'button', onclick: () => { d.editing = null; render(); } }, 'Done'),
          h('button', { class: 'btn danger', type: 'button', onclick: confirmTap('Remove', 'Tap again to remove', () => {
            d.people = d.people.filter((x) => x.id !== p.id);
            d.people.forEach((x) => { x.exclude = x.exclude.filter((e) => e !== p.id); });
            d.editing = null; render();
          }) }, 'Remove')));
    };

    const add = h('input', { id: 'add-person', type: 'text', maxlength: '40', placeholder: 'e.g. Grandma June' });
    const addPerson = () => {
      const n = add.value.trim(); if (!n) return;
      if (d.people.some((p) => p.name.trim().toLowerCase() === n.toLowerCase())) { toast(n + ' is already on the list.'); return; }
      d.people.push({ id: newId('p'), name: n, exclude: [] }); render();
      const again = document.getElementById('add-person'); if (again) again.focus();
    };
    add.addEventListener('keydown', (e) => { if (e.key === 'Enter') addPerson(); });

    const newPass = h('input', { id: 's-pass', type: 'password', maxlength: '72', autocomplete: 'new-password', placeholder: 'Leave blank to keep the current one',
      oninput: (e) => { d.new_pass = e.target.value.length >= 4 ? e.target.value : null; } });
    const text = (id, label, key, placeholder, max) => h('div', { class: 'field' }, h('label', { for: id }, label),
      h('input', { id, type: 'text', maxlength: String(max), placeholder, value: d[key], oninput: (e) => { d[key] = e.target.value; } }));

    const drawCard = drawn
      ? h('div', { class: 'card' },
        h('div', { class: 'notice' }, icon('check'), h('span', null, 'Names have been drawn. Everyone can now open the site and see who they are buying for.')),
        h('div', { class: 'small muted' }, 'To add or remove people or change the rules, reset the draw first. Everyone will get a new match.'),
        h('button', { class: 'btn danger', type: 'button', onclick: confirmTap('Reset the draw', 'Tap again: everyone gets a new match', async () => {
          const r = await guard(S.store.adminResetDraw(S.event, S.adminPass));
          if (r === null) return; if (r !== 'ok') { fail(r); return; }
          await openSettings(); toast('Draw reset. Nobody has a match now.');
        }) }, 'Reset the draw'))
      : h('div', { class: 'card' },
        h('div', { class: 'small muted' }, d.people.length < 3
          ? 'Add at least 3 people to draw names.'
          : "Drawing saves your changes, then secretly gives everyone one person to buy for. You won't be shown the matches."),
        h('button', { class: 'btn dark big', type: 'button', disabled: d.people.length < 3, onclick: confirmTap('Draw names', 'Tap again to draw names', async () => {
          if (!(await saveSettings())) return;
          const r = await guard(S.store.adminDraw(S.event, S.adminPass));
          if (r === null) return; if (r !== 'ok') { fail(r); return; }
          await openSettings(); toast('Names drawn! Share the link with everyone.');
        }) }, icon('shuffle'), 'Draw names'));

    return h('div', { class: 'stack' },
      demoBar(),
      h('div', { class: 'row between', style: 'padding:0 4px' }, h('h1', { style: 'font-size:24px' }, 'Settings'),
        h('button', { class: 'linkbtn', type: 'button', onclick: async () => { await refresh(); S.screen = S.mine ? 'home' : 'entry'; render(); } }, 'Close without saving')),
      h('div', { class: 'card' },
        text('s-title', 'Name of your group', 'title', 'e.g. 2026 Doggos', 80),
        h('div', { class: 'grid2' },
          h('div', { class: 'field' }, h('label', { for: 's-date' }, 'Gift exchange date'),
            h('input', { id: 's-date', type: 'date', value: d.exchange_date, oninput: (e) => { d.exchange_date = e.target.value; } })),
          text('s-budget', 'Budget', 'budget', 'e.g. $40', 40)),
        text('s-details', 'Details (optional)', 'details', 'e.g. Bring it to dinner on the 20th', 300)),
      h('div', { class: 'card' },
        h('div', { class: 'field' }, h('div', { class: 'label' }, 'Link to share'),
          h('div', { class: 'row' }, h('div', { class: 'grow', style: 'font-weight:600;overflow-wrap:anywhere' }, location.host + '/' + S.event),
            h('button', { class: 'btn sm', type: 'button', onclick: async () => {
              try { await navigator.clipboard.writeText(location.origin + '/' + S.event); toast('Link copied.'); }
              catch (e) { toast('Copy it from the address bar: ' + location.host + '/' + S.event); }
            } }, 'Copy'))),
        h('div', { class: 'setting-row', style: 'border-top:1px solid var(--line)' },
          h('div', null, h('div', { class: 't' }, 'Let people add themselves'), h('div', { class: 'small muted' }, 'Anyone with the link can join until names are drawn')),
          h('div', { class: 'row', style: 'gap:6px' }, h('span', { class: 'switch-label' }, d.allow_join ? 'On' : 'Off'),
            h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(d.allow_join), 'aria-label': 'Let people add themselves',
              onclick: () => { d.allow_join = !d.allow_join; render(); } }, h('span'))))),
      h('div', { class: 'section-head' }, h('h2', null, 'People'), h('span', { class: 'small muted' }, d.people.length + ' of 30')),
      d.people.map(personCard),
      !drawn && d.people.length < 30 ? h('div', { class: 'card' }, h('div', { class: 'field' }, h('label', { for: 'add-person' }, 'Add a person'),
        h('div', { class: 'row' }, h('div', { class: 'grow' }, add), h('button', { class: 'btn', type: 'button', onclick: addPerson }, 'Add')))) : null,
      h('div', { class: 'section-head' }, h('h2', null, 'Draw names')),
      drawCard,
      h('div', { class: 'card' }, h('div', { class: 'field' }, h('label', { for: 's-pass' }, 'New organizer passcode (at least 4 characters)'), newPass)),
      h('button', { class: 'btn primary big', type: 'button', onclick: async () => {
        if (await saveSettings()) { await reloadMine(); S.screen = S.mine ? 'home' : 'entry'; render(); toast('Settings saved.'); }
      } }, 'Save settings'));
  }

  function render() {
    const keep = document.activeElement && document.activeElement.id;
    const screen = S.screen === 'landing' || !S.event ? landingScreen()
      : S.screen === 'missing' || !S.data ? missingScreen()
      : S.screen === 'settings' && S.draft ? settingsScreen()
      : S.screen === 'home' && S.mine ? homeScreen() : entryScreen();
    $app.textContent = '';
    $app.append(screen);
    if (keep) { const el = document.getElementById(keep); if (el && $app.contains(el)) el.focus(); }
  }

  // ---------- start ----------

  async function start() {
    let cfg = { mode: 'demo' };
    try {
      const r = await fetch('/api/config', { cache: 'no-store' });
      if (r.ok) cfg = await r.json();
    } catch (e) { /* no server (for example, opened as a file): stay in demo mode */ }
    S.demo = !(cfg.mode === 'live' && cfg.supabaseUrl && cfg.supabaseAnonKey);
    S.store = S.demo ? demoStore() : liveStore(cfg);
    try {
      await loadEvent();
    } catch (e) {
      $app.textContent = '';
      $app.append(h('p', { class: 'empty' }, "Couldn't load. Refresh the page to try again."));
      return;
    }
    render();
    window.addEventListener('popstate', async () => { closeModal(); S.adminPass = null; try { await loadEvent(); } catch (e) { /* keep the current screen */ } render(); });
    // Pick up changes (a new draw, updated wishes) without a manual refresh.
    setInterval(async () => {
      if (S.screen !== 'home' || $modal.firstChild || document.hidden) return;
      if (document.activeElement && document.activeElement.tagName === 'INPUT') return;
      try { await refresh(); if (await reloadMine()) render(); else { S.screen = 'entry'; render(); } } catch (e) { /* try again next time */ }
    }, 30000);
  }
  start();
})();
