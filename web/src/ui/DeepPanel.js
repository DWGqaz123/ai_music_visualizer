// Deep layer panel (desktop app; opened from the player's deep analysis button, show()): the user's own MVSEP key, the tier, keeping
// stems, the current song's analysis (start / progress / cancel / retry) and the cache.
// The first time a key is saved the notice below must be confirmed: audio goes to MVSEP and is
// processed with the user's own account and credits, at the user's own responsibility.

import { t } from '../i18n.js';

const NOTICE =
  'Deep analysis uploads this song\'s audio to MVSEP (mvsep.com), where it is separated with your own ' +
  'MVSEP account and credits (a free account has a daily allowance). You are responsible for having the ' +
  'right to process the audio you upload. Your key stays in this computer\'s keychain and is only sent ' +
  'to MVSEP.';

const STAGES = {
  waiting: 'Waiting for another song to finish',
  prepare: 'Preparing the audio',
  mvsep: 'MVSEP',
  detect: 'Finding the instruments',
  features: 'Computing the features',
};
// one MVSEP job (several can run at once with a premium account; SW and DrumSep in parts)
const PART = {
  waiting: 'waiting',
  split: 'splitting into parts',
  join: 'joining the parts',
  busy: 'waiting for your previous job',
  upload: 'uploading',
  queue: 'queued',
  separate: 'separating',
  download: 'downloading',
  done: 'done',
  skipped: 'not needed',
};

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const mb = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${(b / 1e6).toFixed(1)} MB`);

export function stageText(p) {
  if (!p) return '';
  if (p.state === 'queued') return t(STAGES.waiting);
  if (p.state === 'error') return t('Failed: {why}', { why: p.message });
  if (p.state === 'cancelled') return t('Cancelled');
  if (p.state === 'done') return t('Deep analysis ready');
  let s = STAGES[p.stage] ? t(STAGES[p.stage]) : p.stage;
  if (p.parts) {
    s += ': ' + p.parts.map((q) => {
      let line = `${q.job} ${PART[q.stage] ? t(PART[q.stage]) : q.stage}`;
      if (q.partsTotal && !['done', 'join', 'skipped'].includes(q.stage)) line += ` ${t('({done}/{total} parts done)', { done: q.partsDone, total: q.partsTotal })}`;
      else if (q.stage === 'queue' && q.position != null) line += ` (#${q.position}${q.queue != null ? ` ${t('of {n}', { n: q.queue })}` : ''})`;
      return line;
    }).join(' · ');
  }
  if (p.stage === 'features' && p.step) s += ` · ${p.step}`;
  return s;
}

// what the detection found (deep.json `routing`): one line, and per SW stem its numbers and verdict
export function routingHtml(r) {
  if (!r) return '';
  const rows = Object.entries(r.stems ?? {})
    .map(([k, m]) => `<tr class="${r.hidden?.[k] ? 'hidden' : m.verdict}"><td>${esc(k)}</td><td>${m.levelDb} dB</td><td>${Math.round(m.activeFrac * 100)}%</td><td>${esc(m.reason)}</td></tr>`)
    .join('');
  const skipped = r.skipped?.length ? `<div class="deep-note">${t('Not run')}: ${esc(r.skipped.join(', '))}</div>` : '';
  // two singers: why the gender split ran, and what it found
  const d = r.duet;
  const duet = d
    ? `<div class="deep-note">${t('Two singers')}${r.duetHint ? ` (${esc(r.duetHint)})` : ''}: ${d.duet ? `${t('a duet')} · ${esc(r.roles.vocals?.instrument)} → ${t('vocal ring')}, ${esc(r.roles.vocals2?.instrument)} → ${t('vocal ring 2')}` : `${t('not a duet')} · ${esc(d.reason)}`}</div>`
    : '';
  return `<div class="tune-section">${t('Instruments')}</div>
    <details class="deep-routing"><summary>${esc(r.summary ?? '')}</summary>
      <table><tr><th>${t('SW stem')}</th><th>${t('level')}</th><th>${t('heard')}</th><th></th></tr>${rows}</table>${skipped}${duet}
      ${r.jobsRun ? `<div class="deep-note">${t('MVSEP jobs: {jobs} · about {n} credits', { jobs: esc(r.jobsRun.join(', ')), n: r.creditsEstimate })}</div>` : ''}
    </details>`;
}

// "took 3 min 20 s · 12 credits" of a finished analysis
export function costText(p) {
  if (p?.state !== 'done' || p.seconds == null) return '';
  const m = Math.floor(p.seconds / 60);
  const time = m ? `${m} min ${Math.round(p.seconds % 60)} s` : `${Math.round(p.seconds)} s`;
  return `${t('took {time}', { time })}${p.credits != null ? ` · ${t('{n} credits', { n: p.credits })}` : ''}`;
}

export class DeepPanel {
  // song(): { key, source, id, title, analysis } of the current song
  constructor(container, desktop, { song, toast }) {
    this.desktop = desktop;
    this.song = song;
    this.toast = toast;
    this.progress = null;
    this.box = document.createElement('div');
    this.box.className = 'tune deep';
    this.box.hidden = true;
    container.append(this.box);
    desktop.deep.onProgress((p) => {
      if (p.state === 'done') this.routes?.delete(`${p.source}:${p.id}`); // (its routing may have changed)
      const cur = this.song();
      if (cur && p.source === cur.source && p.id === cur.id) this.progress = p;
      if (!this.box.hidden) this.render();
    });
  }

  // open (or close) the panel; the brightness panel opens in the same place, so it closes
  show(on = this.box.hidden) {
    this.box.hidden = !on;
    if (!on) return;
    for (const other of document.querySelectorAll('.tune:not(.deep)')) other.hidden = true;
    this.render();
  }

  // the current song changed (or its analysis did)
  async refresh() {
    const cur = this.song();
    this.progress = cur && cur.source !== 'curated' ? (await this.desktop.deep.status(cur.source, cur.id)).progress : null;
    if (!this.box.hidden) this.render();
  }

  async render() {
    let s;
    let cache;
    try {
      [s, cache] = await Promise.all([this.desktop.deep.settings(), this.desktop.deep.cache()]);
    } catch (err) {
      this.box.innerHTML = `<div class="tune-head"><span>${t('Deep analysis')}</span></div><div class="deep-note">${t('Cannot read the settings')}: ${esc(err.message)}</div>`;
      return;
    }
    // a redraw (progress) keeps what is being typed in the key field
    const typed = this.box.querySelector('.deep-key');
    const keep = typed ? { value: typed.value, focused: document.activeElement === typed } : null;
    const cur = this.song();
    const p = this.progress;
    const running = p && (p.state === 'running' || p.state === 'queued');
    let songPart;
    if (!cur || cur.source === 'curated') songPart = `<div class="deep-note">${t('Curated songs are already fully analysed.')}</div>`;
    else if (cur.analysis === 'deep') {
      // a song with vocals not split yet: its two singers can be split now (only that job runs)
      const r = await this.routing(cur);
      const canSplit = r?.roles?.vocals && !r.duet && !running;
      songPart = `<div class="deep-note ok">${t('Deep analysis in use')}${costText(p) ? ` · ${costText(p)}` : ''}.</div>
        ${running ? `<div class="deep-note">${esc(stageText(p))}</div><button class="deep-btn" data-act="cancel">${t('Cancel')}</button>` : ''}
        ${canSplit ? `<button class="deep-btn" data-act="splitSingers" title="${t('A duet of a man and a woman: one vocal ring each (MVSEP male / female split, about 1 credit per minute)')}">${t('Split two singers')}</button>` : ''}
        ${p?.state === 'error' ? `<div class="deep-note">${esc(stageText(p))}</div>` : ''}`;
    }
    else if (p?.state === 'done') songPart = `<div class="deep-note ok">${t('Deep analysis ready')}${costText(p) ? ` · ${costText(p)}` : ''}: ${t('“Switch now” in the note brings it in.')}</div>`;
    else {
      songPart = `<div class="deep-note">${esc(running || p?.state === 'error' ? stageText(p) : t('Instant layer (from the mix). A deep analysis separates the stems.'))}</div>
        ${running ? `<button class="deep-btn" data-act="cancel">${t('Cancel')}</button>` : `<button class="deep-btn primary" data-act="analyse" ${s.hasKey ? '' : 'disabled'}>${p?.state === 'error' ? t('Retry') : t('Analyse with MVSEP')}</button>`}
        ${s.hasKey ? '' : `<div class="deep-note">${t('Add your MVSEP key below first.')}</div>`}`;
    }
    this.box.innerHTML = `
      <div class="tune-head"><span>${t('Deep analysis')}</span></div>
      <div class="tune-section">${t('This song')}${cur ? ` · ${esc(cur.title)}` : ''}</div>
      ${songPart}
      ${routingHtml(await this.routing(cur))}
      <div class="tune-section">${t('MVSEP key')}</div>
      ${s.hasKey
        ? `<div class="deep-note ok">${t('Saved in the keychain.')}</div><button class="deep-btn" data-act="clearKey">${t('Remove key')}</button>`
        : `<div class="deep-row"><input class="deep-key" type="password" placeholder="${t('Your MVSEP API key')}" autocomplete="off"><button class="deep-btn primary" data-act="saveKey">${t('Save')}</button></div>
           <div class="deep-note">${t('From your account page on mvsep.com.')}${s.encryption ? '' : ` ${t('This system has no keychain encryption: the key cannot be stored.')}`}</div>`}
      <div class="tune-section">${t('Quality')}</div>
      <label class="deep-row"><input type="radio" name="tier" value="lite" ${s.tier === 'lite' ? 'checked' : ''}> ${t('Lite · about 12 credits for 4 min')}</label>
      <label class="deep-row"><input type="radio" name="tier" value="hq" ${s.tier === 'hq' ? 'checked' : ''}> ${t('High quality · about 24 credits')}</label>
      <label class="deep-row"><input type="checkbox" class="deep-stems" ${s.keepStems ? 'checked' : ''}> ${t('Keep stems of imported files (stem mute / solo)')}</label>
      ${cache.stores?.netease ? `<label class="deep-row"><input type="checkbox" class="deep-ne-stems" ${s.keepNeteaseStems ? 'checked' : ''}> ${t('Keep stems of NetEase songs (course project; kept in their own folder)')}</label>` : ''}
      <div class="tune-section">${t('Cache')}</div>
      <div class="deep-row"><span class="deep-note">${mb(cache.bytes)} · ${t('{n} songs', { n: cache.songs })}</span><button class="deep-btn" data-act="clearCache" ${cache.bytes ? '' : 'disabled'}>${t('Clear cache')}</button></div>
      ${cache.stores?.netease ? `<div class="deep-row"><span class="deep-note">${t('NetEase stems')}: ${mb(cache.stores.netease.bytes)} · ${t('{n} songs', { n: cache.stores.netease.songs })}</span><button class="deep-btn" data-act="clearStore" ${cache.stores.netease.bytes ? '' : 'disabled'}>${t('Delete')}</button></div>` : ''}
      <div class="deep-modal" hidden><div class="deep-modal-box"><p>${esc(t(NOTICE))}</p><div class="deep-row"><button class="deep-btn" data-act="noticeNo">${t('Cancel')}</button><button class="deep-btn primary" data-act="noticeYes">${t('I understand')}</button></div></div></div>`;
    const field = this.box.querySelector('.deep-key');
    if (field && keep) {
      field.value = keep.value;
      if (keep.focused) field.focus();
    }
    this.box.querySelectorAll('[name="tier"]').forEach((r) => r.addEventListener('change', () => this.desktop.deep.setSettings({ tier: r.value })));
    this.box.querySelector('.deep-stems').addEventListener('change', (e) => this.desktop.deep.setSettings({ keepStems: e.target.checked }));
    this.box.querySelector('.deep-ne-stems')?.addEventListener('change', (e) => this.desktop.deep.setSettings({ keepNeteaseStems: e.target.checked }));
    this.box.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', () => this.act(b.dataset.act, s)));
  }

  // the routing of the current song's deep analysis, when there is one (cached per song)
  async routing(cur) {
    if (!cur || cur.source === 'curated') return null;
    const key = `${cur.source}:${cur.id}`;
    this.routes ??= new Map();
    if (!this.routes.has(key) || (this.routes.get(key) === null && this.progress?.state === 'done')) {
      let r = null;
      try {
        r = JSON.parse(new TextDecoder().decode(await this.desktop.deep.file(cur.source, cur.id, 'features/deep.json'))).routing ?? null;
      } catch {
        // not analysed yet
      }
      this.routes.set(key, r);
    }
    return this.routes.get(key);
  }

  async act(what, s) {
    const cur = this.song();
    try {
      if (what === 'analyse') await this.desktop.deep.analyse(cur.source, cur.id);
      else if (what === 'splitSingers') {
        this.routes?.delete(`${cur.source}:${cur.id}`); // read again when it is done
        await this.desktop.deep.splitSingers(cur.source, cur.id);
      }
      else if (what === 'cancel') await this.desktop.deep.cancel(cur.source, cur.id);
      else if (what === 'clearKey') await this.desktop.deep.clearKey();
      else if (what === 'clearCache') {
        await this.desktop.deep.clearCache();
        this.routes?.clear();
        this.toast(t('Cache cleared'));
      } else if (what === 'clearStore') {
        await this.desktop.deep.clearStore('netease');
        this.toast(t('NetEase stems deleted'));
      } else if (what === 'saveKey') {
        if (!s.consented) {
          this.box.querySelector('.deep-modal').hidden = false; // the notice first
          return;
        }
        await this.saveKey();
      } else if (what === 'noticeYes') {
        await this.desktop.deep.setSettings({ consented: true });
        await this.saveKey();
      } else if (what === 'noticeNo') this.box.querySelector('.deep-modal').hidden = true;
    } catch (err) {
      this.toast(err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    }
    this.render();
  }

  async saveKey() {
    const input = this.box.querySelector('.deep-key');
    const account = await this.desktop.deep.setKey(input?.value ?? '');
    this.toast(`${t('MVSEP key saved')}${account.credits != null ? ` · ${t('{n} credits', { n: account.credits })}` : ''}`);
  }
}
