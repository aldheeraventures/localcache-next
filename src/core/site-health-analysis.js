const LIMITS = Object.freeze({
  lcpGoodMs: 2_500,
  lcpPoorMs: 4_000,
  inpGoodMs: 200,
  inpPoorMs: 500,
  clsGood: 0.1,
  clsPoor: 0.25
});

function pushFinding(findings, finding) {
  if (findings.length < 8) findings.push(Object.freeze(finding));
}

/**
 * Produce cautious, local review hints from coarse browser observations.
 * These are not root-cause diagnoses, official field scores or repair actions.
 */
export function analyzeSiteHealth(site) {
  const latest = site?.latest;
  if (!latest || typeof latest !== 'object') return [];

  const metrics = latest.metrics ?? {};
  const counts = latest.counts ?? {};
  const findings = [];

  const lcp = metrics.lcpMs;
  if (typeof lcp === 'number' && lcp > LIMITS.lcpGoodMs) {
    pushFinding(findings, {
      id: 'lcp',
      level: lcp > LIMITS.lcpPoorMs ? 'attention' : 'review',
      title: 'Largest visible content appeared slowly',
      evidence: `The early-session LCP sample was ${(lcp / 1_000).toFixed(2)} seconds.`,
      nextStep: 'Check server response time and the largest above-the-fold image or text block. LocalCache did not record resource URLs.'
    });
  }

  const inp = metrics.inpMs;
  if (typeof inp === 'number' && inp > LIMITS.inpGoodMs) {
    pushFinding(findings, {
      id: 'inp',
      level: inp > LIMITS.inpPoorMs ? 'attention' : 'review',
      title: 'A slow interaction was observed',
      evidence: `The early INP estimate was ${Math.round(inp)} ms for observed interactions of at least 40 ms.`,
      nextStep: 'Review heavy event handlers and main-thread work. This is an early estimate and can miss later interactions.'
    });
  }

  const cls = metrics.cls;
  if (typeof cls === 'number' && cls > LIMITS.clsGood) {
    pushFinding(findings, {
      id: 'cls',
      level: cls > LIMITS.clsPoor ? 'attention' : 'review',
      title: 'Unexpected layout movement was observed',
      evidence: `The early-session CLS sample was ${cls.toFixed(3)}.`,
      nextStep: 'Check whether images, embeds, fonts or banners reserve space before they appear. Later shifts may not be included.'
    });
  }

  if ((counts.failedResources ?? 0) > 0) {
    pushFinding(findings, {
      id: 'resources',
      level: 'review',
      title: 'Some page resources failed to load',
      evidence: `${counts.failedResources} resource error event(s) were observed.`,
      nextStep: 'Check the website’s network panel and whether a content blocker or temporary network issue prevented a request. LocalCache did not retain the resource URL.'
    });
  }

  if ((counts.scriptErrors ?? 0) > 0 || (counts.unhandledRejections ?? 0) > 0) {
    pushFinding(findings, {
      id: 'scripts',
      level: 'review',
      title: 'JavaScript errors were observed',
      evidence: `${counts.scriptErrors ?? 0} script error event(s) and ${counts.unhandledRejections ?? 0} unhandled rejection event(s) were observed.`,
      nextStep: 'Check the site’s developer console after reproducing the issue. Error text and stack traces are intentionally not collected.'
    });
  }

  if ((counts.longTasks ?? 0) > 0) {
    pushFinding(findings, {
      id: 'long-tasks',
      level: (counts.longTaskDurationMs ?? 0) >= 500 ? 'attention' : 'review',
      title: 'Main-thread long tasks were observed',
      evidence: `${counts.longTasks} long task(s) occupied about ${Math.round(counts.longTaskDurationMs ?? 0)} ms in the sample.`,
      nextStep: 'Look for expensive script execution, rendering work or large synchronous tasks. LocalCache does not rewrite or disable site scripts.'
    });
  }

  if (!findings.length) {
    return [{
      id: 'no-prominent-signals',
      level: 'neutral',
      title: 'No prominent issues appeared in this sample',
      evidence: 'The available early-session metrics and event counters did not cross LocalCache review thresholds.',
      nextStep: 'This is not a guarantee that the website is healthy; later interactions and issues outside the observation window may be missed.'
    }];
  }

  return findings;
}

export const SITE_HEALTH_REVIEW_LIMITS = LIMITS;
