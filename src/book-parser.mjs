/**
 * Pure parser for Cooknship's `cooknship/book` branch (`README.md` and `intents/<id>.md`).
 * Strictly read-only; extracts real machine output and pending owner decisions.
 */

export function parseBookReadme(markdown, repoMeta = {}) {
  const lines = String(markdown || '').split('\n');

  // Header metadata:
  // "From the verified ledger: 2517 entries, tip 11116a54660e, as of 2026-12-03 15:11 UTC."
  // "Machine minutes from GitHub Actions: alebairos/wealth-pwa-host, cooknship-land.yml: 24 h 11 min over 478 runs ...; 13 h 53 min of it in 373 runs that served no intent."
  const headerText = lines.slice(0, 12).join(' ');
  const ledgerMatch = headerText.match(/verified ledger:\s*(\d+)\s+entries,\s*tip\s+([0-9a-f]+),\s*as of\s+([^.]+)\./i);
  const ciTotalMatch = headerText.match(/over\s+(\d+)\s+runs/i);
  const ciUnusedMatch = headerText.match(/in\s+(\d+)\s+runs\s+that\s+served\s+no\s+intent/i);
  const slugMatch = headerText.match(/GitHub Actions:\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)/i);

  const entries = ledgerMatch ? Number(ledgerMatch[1]) : 0;
  const tip = ledgerMatch ? ledgerMatch[2] : 'unknown';
  const asOf = ledgerMatch ? ledgerMatch[3].trim() : '';
  const totalRuns = ciTotalMatch ? Number(ciTotalMatch[1]) : 0;
  const unusedRuns = ciUnusedMatch ? Number(ciUnusedMatch[1]) : 0;
  const usefulRuns = Math.max(0, totalRuns - unusedRuns);
  const usefulCiPct = totalRuns > 0 ? Math.round((usefulRuns / totalRuns) * 100) : 100;
  const githubSlug = repoMeta.githubSlug || (slugMatch ? slugMatch[1] : '');

  // Parse "## Waiting on you"
  const waiting = [];
  let section = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('## ')) {
      section = line.slice(3).trim().toLowerCase();
      continue;
    }
    if (section === 'waiting on you' && line.startsWith('- ')) {
      // Format: - [`intent-id`](intents/intent-id.md): Command:target...
      const m = line.match(/^-\s+\[`([^`]+)`\]\(([^)]+)\):\s*(.+)$/);
      if (m) {
        const intentId = m[1];
        const bookPath = m[2];
        const answer = m[3].trim();
        const type = answer.split(':')[0] || 'Decide';
        waiting.push({
          intentId,
          bookPath,
          answer,
          type,
          bookUrl: githubSlug ? `https://github.com/${githubSlug}/blob/cooknship/book/${bookPath}` : ''
        });
      }
    }
  }

  // Parse "## Intents" table
  const intents = [];
  section = '';
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('## ')) {
      section = line.slice(3).trim().toLowerCase();
      continue;
    }
    if (section === 'intents' && line.startsWith('| [`')) {
      const cells = line.split('|').slice(1, -1).map(c => c.trim());
      if (cells.length >= 6) {
        const idMatch = cells[0].match(/\[`([^`]+)`\]\(([^)]+)\)/);
        if (!idMatch) continue;
        const id = idMatch[1];
        const bookPath = idMatch[2];
        const stateText = cells[1];
        const loops = Number.parseInt(cells[2], 10) || 0;
        const leadTime = cells[3];
        const waste = cells[4];
        const size = cells[5];
        intents.push({
          id,
          bookPath,
          state: stateText,
          loops,
          leadTime,
          waste,
          size,
          bookUrl: githubSlug ? `https://github.com/${githubSlug}/blob/cooknship/book/${bookPath}` : ''
        });
      }
    }
  }

  // Aggregate real output metrics
  const metCount = intents.filter(i => i.state === 'Met').length;
  const partialCount = intents.filter(i => i.state.startsWith('PartiallyMet')).length;
  const inWork = intents.filter(i => i.state === 'in work' || i.state === 'admitted');
  const awaitingVerdict = intents.filter(i => i.state === 'awaiting the verdict');
  const certified = intents.filter(i => i.state === 'certified');
  const planned = intents.filter(i => i.state === 'planned');
  const parked = intents.filter(i => i.state === 'parked');

  return {
    entries,
    tip,
    asOf,
    githubSlug,
    ci: { totalRuns, unusedRuns, usefulRuns, usefulCiPct },
    waiting,
    intents,
    counts: {
      met: metCount,
      partial: partialCount,
      inWork: inWork.length,
      awaitingVerdict: awaitingVerdict.length,
      certified: certified.length,
      planned: planned.length,
      parked: parked.length,
      waiting: waiting.length
    }
  };
}

export function parseIntentPage(markdown) {
  const text = String(markdown || '');
  const getSection = (num) => {
    const re = new RegExp(`##\\s+${num}\\.\\s+[^\\n]+\\n([\\s\\S]*?)(?=\\n##\\s+\\d+\\.|$)`, 'i');
    const m = text.match(re);
    return m ? m[1].trim() : '';
  };

  const sec1 = getSection(1);
  const sec2 = getSection(2);
  const sec3 = getSection(3);
  const sec4 = getSection(4);
  const sec5 = getSection(5);

  const kindMatch = sec1.match(/Kind:\s*([^·\n]+)/i);
  const stateMatch = sec1.match(/State:\s*([^·\n]+)/i);
  const wiCountMatch = sec1.match(/(\d+)\s+work item/i);

  // Extract first clean paragraph of "What you will see"
  const whatLines = sec2.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('- '));
  const whatYouWillSee = whatLines[0] || sec1.replace(/^>\s*/gm, '').split('\n')[0] || '';

  // Evidence URL if linked in section 2
  const evMatch = sec2.match(/\[[^\]]*evidence[^\]]*\]\((https:\/\/[^)]+)\)/i);
  const evidenceUrl = evMatch ? evMatch[1] : '';

  // Approach first paragraph
  const approachLines = sec3.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('- '));
  const approach = approachLines[0] || '';

  // Work item titles + statuses
  const wis = [];
  const wiRe = /###\s+`([^`]+)`:\s*([^\n]+)\n([\s\S]*?)(?=\n###\s+`|\n\|\s*AC|\n\*\*Acceptance|$)/g;
  let wm;
  while ((wm = wiRe.exec(sec4)) !== null) {
    const statusMatch = wm[3].match(/Status:\s*([^\n]+)/i);
    wis.push({
      id: wm[1].trim(),
      title: wm[2].trim(),
      status: statusMatch ? statusMatch[1].trim() : 'planned'
    });
  }

  // Checks from AC table or Acceptance table
  const checks = [];
  for (const raw of sec4.split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('| `')) continue;
    const cols = line.split('|').slice(1, -1).map(c => c.trim());
    if (cols.length >= 5) {
      const acId = cols[0].replace(/`/g, '');
      const covers = cols[1];
      const redOnBase = cols[3].toLowerCase();
      const onProd = cols[4].toLowerCase();
      checks.push({
        id: acId,
        label: covers || acId,
        red: redOnBase === 'red',
        prod: onProd === 'pass' ? 'PASS' : redOnBase === 'judged' ? 'JUDGE' : onProd === 'fail' ? 'FAIL' : '—'
      });
    }
  }

  // First concise review note line
  const revMatch = sec4.match(/\*\*The passing review noted:\*\*\s*>?\s*([^\n]+)/i);
  const reviewNote = revMatch ? revMatch[1].replace(/^#+\s*/, '').trim().slice(0, 140) : '';

  // Path scope from section 5
  const scopeMatch = sec5.match(/\*\*Path scope:\*\*\s*([^\n]+)/i);
  const pathScope = scopeMatch ? scopeMatch[1].replace(/`/g, '').trim() : '';

  return {
    kind: kindMatch ? kindMatch[1].trim() : 'Feature',
    state: stateMatch ? stateMatch[1].trim() : '',
    wiCount: wiCountMatch ? Number(wiCountMatch[1]) : wis.length,
    whatYouWillSee: whatYouWillSee.slice(0, 260),
    approach: approach.slice(0, 260),
    evidenceUrl,
    wis,
    checks: checks.slice(0, 6),
    reviewNote,
    pathScope
  };
}

export function buildCliCommands(item) {
  const ans = item.answer;
  const quoted = /[\s'"]/.test(ans) ? `"${ans.replace(/"/g, '\\"')}"` : ans;
  switch (item.type) {
    case 'SpecAccept':
      return {
        approveLabel: '✓ SPEC ACCEPT',
        rejectLabel: '✕ REJECT',
        approve: `cooknship decide --answer ${quoted} --option accept`,
        reject: `cooknship decide --answer ${quoted} --option reject --text "reason"`
      };
    case 'HumanLand':
      return {
        approveLabel: '✓ APPROVE LAND',
        rejectLabel: '✕ BLOCK LAND',
        approve: `cooknship decide --answer ${quoted} --option yes`,
        reject: `cooknship decide --answer ${quoted} --option no --text "reason"`
      };
    case 'Verdict':
      return {
        approveLabel: '★ VERDICT: MET',
        rejectLabel: '🩹 PARTIAL (-gap-)',
        approve: `cooknship decide --answer ${quoted} --option Met`,
        reject: `cooknship decide --answer ${quoted} --option PartiallyMet --text "reason"`
      };
    case 'Judge':
      return {
        approveLabel: '✓ JUDGE PASS',
        rejectLabel: '✕ JUDGE FAIL',
        approve: `cooknship decide --answer ${quoted} --option pass`,
        reject: `cooknship decide --answer ${quoted} --option fail --text "reason"`
      };
    case 'ResolveBlocked':
      return {
        approveLabel: '✓ REPLACE DEP',
        rejectLabel: '✕ SHELVE',
        approve: `cooknship decide --answer ${quoted} --option replace --text "replaced:<id>"`,
        reject: `cooknship decide --answer ${quoted} --option shelve --text "superseded"`
      };
    case 'Unstick':
      return {
        approveLabel: '🧯 UNSTICK',
        rejectLabel: '✕ SHELVE',
        approve: `cooknship decide --answer ${quoted} --option unstick`,
        reject: `cooknship decide --answer ${quoted} --option shelve --text "reason"`
      };
    default:
      return {
        approveLabel: '✓ APPROVE',
        rejectLabel: '✕ REJECT',
        approve: `cooknship decide --answer ${quoted} --option yes`,
        reject: `cooknship decide --answer ${quoted} --option no --text "reason"`
      };
  }
}
