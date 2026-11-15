// The large card on the right while the playing song has no deep analysis (desktop app; imported and NetEase
// songs): what a deep analysis adds, where it would run and its cost, and "Analyse now" (one click; it needs
// an MVSEP key unless the local models run every job: without one, "Set up MVSEP key" opens the Deep panel,
// where the key, its notice and the local models are). "Not now" hides it for that song until
// the app is opened again. While the analysis runs it shows the stage and Cancel; when it is done it goes (the
// "Switch now" note takes over).
// And the badge at the top right while the deep analysis is in use.

import { t } from '../i18n.js';
import { planText } from './DeepPanel.js';
import { esc } from './songList.js';

const COST = { lite: 'Lite · about 12 MVSEP credits for 4 min', hq: 'High quality · about 24 MVSEP credits for 4 min' };

export class DeepPrompt {
  // on: { analyse(), setUp(), cancel() }
  constructor(container, on) {
    this.on = on;
    this.dismissed = new Set(); // song keys ("Not now")
    this.card = document.createElement('div');
    this.card.className = 'deep-prompt';
    this.card.hidden = true;
    this.badge = document.createElement('div');
    this.badge.className = 'deep-badge';
    this.badge.hidden = true;
    container.append(this.card, this.badge);
    this.card.addEventListener('click', (e) => {
      e.stopPropagation();
      const act = e.target.closest('[data-dp]')?.dataset.dp;
      if (act === 'later') {
        this.dismissed.add(this.key);
        this.card.hidden = true;
      } else if (act) this.on[act]();
    });
  }

  // state: 'offer' (with settings: { hasKey, tier } and plan: DeepPipeline.preview()), 'running' (with stage text), or null (hidden); deep: the
  // deep analysis is in use (the badge)
  show(key, state, { settings = null, plan = null, stage = '', deep = false } = {}) {
    this.key = key;
    this.badge.hidden = !deep;
    this.badge.innerHTML = `<i></i><span><b>${t('Deep analysis complete')}</b> · ${t('Visuals at full power')}</span>`;
    if (!state || (state === 'offer' && this.dismissed.has(key))) {
      this.card.hidden = true;
      return;
    }
    this.card.hidden = false;
    this.card.innerHTML = state === 'running'
      ? `<div class="dp-title">${t('Deep analysis running')}</div>
        <div class="dp-text">${esc(stage)}</div>
        <div class="dp-btns"><button class="dp-btn" data-dp="cancel">${t('Cancel')}</button></div>`
      : `<div class="dp-title">${t('Deep analysis')}</div>
        <div class="dp-text">${t("Separate this song into its stems: every instrument gets its own visuals (bass peaks, drum beams, piano rings, vocal rings, guitar strings) instead of the instant layer's estimate from the mix.")}</div>
        <div class="dp-cost">${esc(plan?.local.length ? planText(plan) : t(COST[settings?.tier] ?? COST.lite))}</div>
        <div class="dp-btns">
          ${(plan ? !plan.needsKey : settings?.hasKey) ? `<button class="dp-btn primary" data-dp="analyse">${t('Analyse now')}</button>` : `<button class="dp-btn primary" data-dp="setUp">${t('Set up MVSEP key')}</button>`}
          <button class="dp-btn" data-dp="later">${t('Not now')}</button>
        </div>`;
  }
}
