import fs from 'node:fs';
import path from 'node:path';

/**
 * Simple, ledger-grounded Season 0 Gamification state:
 * - Tracks Owner Elo, Approval Velocity Boost (1.1x -> 2.5x), Streak, and Approvals Cleared
 * - Automatically detects when pending items disappear from `cooknship/book` (real approvals!)
 *   and awards live Velocity Boost + Elo!
 * - Zero fake user-telemetry metrics; strictly Output + Owner Approvals.
 */

const DEFAULT_STATE = {
  elo: 1240,
  cleared: 0,
  streak: 0,
  firstSeenAt: {},      // key -> timestamp ms when a pending decision first appeared
  lastPendingKeys: [],  // previous poll's pending keys to detect real clearances
  lastMetByHost: {},    // hostId -> previous Met count to detect real Met ships
  history: []           // recent gamified ledger events
};

export class GamificationEngine {
  constructor(stateFilePath) {
    this.stateFile = stateFilePath;
    this.data = this._load();
  }

  _load() {
    try {
      if (fs.existsSync(this.stateFile)) {
        const raw = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
        return { ...DEFAULT_STATE, ...raw };
      }
    } catch (_) {}
    return structuredClone(DEFAULT_STATE);
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      fs.writeFileSync(this.stateFile, JSON.stringify(this.data, null, 2));
    } catch (_) {}
  }

  computeBoost(firstSeenMs) {
    const waitSec = firstSeenMs ? Math.max(0, (Date.now() - firstSeenMs) / 1000) : 0;
    const speedTier = waitSec < 60 ? 2.0 : waitSec < 300 ? 1.5 : 1.1;
    const streakBonus = Math.min(0.5, this.data.streak * 0.15);
    return Number(Math.min(2.5, speedTier + streakBonus).toFixed(1));
  }

  /**
   * Reconcile a fresh live snapshot of all hosts against prior state.
   * Detects real cleared approvals and newly Closed(Met) intents!
   */
  reconcile(hosts) {
    const now = Date.now();
    const currentKeys = new Set();
    const keyToInfo = new Map();

    for (const h of hosts) {
      for (const w of h.waiting) {
        const key = `${h.id}::${w.answer}`;
        currentKeys.add(key);
        if (!this.data.firstSeenAt[key]) {
          this.data.firstSeenAt[key] = now;
        }
        w.firstSeenAt = this.data.firstSeenAt[key];
        w.boost = this.computeBoost(w.firstSeenAt);
        keyToInfo.set(key, { hostId: h.id, w });
      }

      // Detect new Met intents shipped on real ledger
      const prevMet = this.data.lastMetByHost[h.id];
      if (typeof prevMet === 'number' && h.counts.met > prevMet) {
        const diff = h.counts.met - prevMet;
        const eloGain = diff * 30;
        this.data.elo += eloGain;
        this._pushHistory(h.id, 'IntentClosed(Met)', `+${diff} Met shipped on ledger (+${eloGain} ELO)`, 'ok');
      }
      this.data.lastMetByHost[h.id] = h.counts.met;
    }

    // Detect pending items that were CLEARED on the real ledger since last poll
    if (this.data.lastPendingKeys.length > 0) {
      for (const prevKey of this.data.lastPendingKeys) {
        if (!currentKeys.has(prevKey)) {
          const [hostId, ...rest] = prevKey.split('::');
          const answer = rest.join('::');
          const boost = this.computeBoost(this.data.firstSeenAt[prevKey]);
          const eloGain = Math.round(25 * boost);
          this.data.elo += eloGain;
          this.data.cleared += 1;
          this.data.streak += 1;
          delete this.data.firstSeenAt[prevKey];
          this._pushHistory(hostId, 'Approved (Live)', `${answer.slice(0, 64)} · +${eloGain} ELO (${boost}x)`, 'ok');
        }
      }
    }

    this.data.lastPendingKeys = Array.from(currentKeys);
    this._save();
  }

  /**
   * Record an immediate UI-triggered approval (e.g., CLI copied or executed).
   */
  recordUiAction(hostId, answer, action, isSalvage = false, isUnblock = false) {
    const key = `${hostId}::${answer}`;
    const boost = this.computeBoost(this.data.firstSeenAt[key] || Date.now());
    const bonus = (isSalvage ? 15 : 0) + (isUnblock ? 10 : 0);
    const eloGain = Math.round(18 * boost) + bonus;
    this.data.elo += eloGain;
    this.data.cleared += 1;
    this.data.streak += 1;
    this._pushHistory(hostId, `CLI Ready (${action})`, `${answer.slice(0, 56)} · +${eloGain} ELO (${boost}x)`, 'ok');
    this._save();
    return { eloGain, boost, elo: this.data.elo, streak: this.data.streak };
  }

  _pushHistory(host, ev, detail, tone = 'normal') {
    this.data.history.unshift({
      t: new Date().toTimeString().slice(0, 8),
      host,
      ev,
      detail,
      tone
    });
    if (this.data.history.length > 40) this.data.history.pop();
  }

  getSummary(hosts) {
    const totalMet = hosts.reduce((s, h) => s + (h.counts?.met || 0), 0);
    const totalKernelSaves = hosts.reduce((s, h) => s + (h.ci?.unusedRuns || 0), 0);
    const currentBoost = this.computeBoost(Date.now());
    return {
      elo: this.data.elo,
      cleared: this.data.cleared,
      streak: this.data.streak,
      boost: currentBoost,
      totalMet,
      totalKernelSaves,
      history: this.data.history
    };
  }
}
