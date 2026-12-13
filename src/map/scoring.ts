import {
  COSTCO_ANALYSIS_RADIUS_MI,
  ER_ANALYSIS_RADIUS_MI,
  SUPERFUND_ANALYSIS_RADIUS_MI,
} from './analysisConfig'
import {
  FLOOD_ZONE_LABELS,
  floodSeverity,
} from '../map/flood'
import {
  wildfireSeverity,
} from '../map/wildfire'
import {
  seismicSeverity,
} from '../map/seismic'
import {
  tornadoSeverity,
} from '../map/tornado'
import {
  broadbandSeverity,
  formatBroadbandSpeed,
} from '../map/broadband'
import type {
  LocationGradeBreakdownItem,
  LocationGradeFactorLabel,
  LocationGradeInput,
  LocationGradeResult,
  LocationGradeSeverity,
  LocationGradeTier,
} from './analysisTypes'
import { CROWD_ANALYSIS_RADIUS_MI } from '../map/crowd'
import { DATA_CENTER_ANALYSIS_RADIUS_MI } from './datacenters'
import { summarizeReportQuality, type FactorEvidence } from './evidence'
import { RAILROAD_ANALYSIS_RADIUS_MI, railroadSeverity } from '../map/railroad'

const COSTCO_GREEN_RADIUS_MI = 30
const TIER_WEIGHTS: Record<LocationGradeTier, number> = {
  safety: 0.60,
  lifestyle: 0.30,
  convenience: 0.10,
}

export function getTopScoreDrivers(
  { breakdown, evidence }: LocationGradeResult,
  pending: readonly LocationGradeFactorLabel[] = [],
): LocationGradeBreakdownItem[] {
  const tierMax = { safety: 0, lifestyle: 0, convenience: 0 }
  for (const item of breakdown) tierMax[item.tier] += item.max
  const penalty = (item: LocationGradeBreakdownItem) =>
    TIER_WEIGHTS[item.tier] * item.score / tierMax[item.tier]
  return breakdown
    .filter((item) => item.score > 0 && evidence[item.label].state !== 'unavailable' && !pending.includes(item.label))
    .sort((a, b) => penalty(b) - penalty(a))
    .slice(0, 2)
}

export function getExpFlag(key: string, fallback: boolean): boolean {
  const v = localStorage.getItem(key)
  return v === null ? fallback : v === '1'
}

export function costcoSeverity(distMi: number): 'good' | 'warning' | 'danger' {
  if (distMi <= COSTCO_GREEN_RADIUS_MI) return 'good'
  if (distMi <= 50) return 'warning'
  return 'danger'
}

export function noiseSeverity(db: number): 'warning' | 'danger' {
  if (db < 65) return 'warning'
  return 'danger'
}

export function superfundSeverity(sites: { status: string }[]): 'clear' | 'warning' | 'danger' {
  if (sites.length === 0) return 'clear'
  const hasActive = sites.some(s => s.status !== 'Deleted')
  return hasActive ? 'danger' : 'warning'
}

export function dataCenterSeverity(count: number): 'clear' | 'warning' | 'danger' {
  if (count === 0) return 'clear'
  if (count <= 2) return 'warning'
  return 'danger'
}

export function crowdMagnetsSeverity(count: number): 'clear' | 'warning' | 'danger' {
  if (count === 0) return 'clear'
  if (count <= 2) return 'warning'
  return 'danger'
}

export function erSeverity(distMi: number | null): 'clear' | 'good' | 'warning' | 'danger' {
  if (distMi === null) return 'danger'
  if (distMi <= 10) return 'clear'
  if (distMi <= 15) return 'warning'
  return 'danger'
}

export type SeverityLevel = LocationGradeSeverity

function buildEvidence(
  state: FactorEvidence['state'],
  source: string,
  rule: string,
  whyItMatters: string,
  freshness?: string,
): FactorEvidence {
  return {
    state,
    source,
    rule,
    whyItMatters,
    ...(freshness ? { freshness } : {}),
  }
}

function evidenceState(unavailable: boolean, caution = false): FactorEvidence['state'] {
  if (unavailable) return 'unavailable'
  if (caution) return 'caution'
  return 'verified'
}

export function computeLocationGrade(results: LocationGradeInput): LocationGradeResult {
  const breakdown: LocationGradeBreakdownItem[] = []

  // Tiered weighting. Each tier contributes a FIXED share of the grade,
  // independent of how many checks it contains — so adding a new check (e.g.
  // Wildfire) refines its tier's sub-score rather than inflating that tier's
  // overall influence. Within a tier, items split the weight in proportion to
  // their per-item `max` (Safety items are equal at 3, Lifestyle at 2, etc.).
  //   Safety 60%  — Noise, Superfund, ER, Flood, Wildfire, Seismic, Tornado, Railroad
  //   Lifestyle 30% — Data Centers, Crowd, Broadband
  //   Convenience 10% — Costco
  // A tier whose items are all still loading drops out and its weight is
  // redistributed across the present tiers. A=≥90% / B=≥75% / C=≥50% / D=≥25%.

  // --- SAFETY (max 3) ---

  // Noise: 0 = none, 2 = moderate (<65), 3 = high (65+). Levels are BTS's
  // 24-hr LAeq, not DNL, so user-facing labels must not call them DNL.
  const noiseCaution = !!results.noiseLevel && results.noiseLevel < 65
  const noiseEvidence = buildEvidence(
    evidenceState(!!results.noiseLoading || !!results.noiseError, noiseCaution),
    'FAA/BTS Aviation Noise 2022',
    'Outside mapped contours is clear; under 65 dB (24-hr average) is moderate; 65+ dB is high.',
    'Aircraft noise affects sleep, outdoor comfort, and long-term livability.',
  )
  if (!results.noiseLoading && !results.noiseError) {
    let noiseScore = 0
    let noiseDetail = 'No airport noise detected'
    if (results.noiseLevel) {
      if (results.noiseLevel < 65) { noiseScore = 2; noiseDetail = `~${results.noiseLevel} dB LAeq (moderate)` }
      else { noiseScore = 3; noiseDetail = `~${results.noiseLevel} dB LAeq (high)` }
    }
    breakdown.push({ label: 'Airport Noise', icon: '✈️', score: noiseScore, max: 3, detail: noiseDetail, tier: 'safety' })
  }

  // Superfund: clear=0, warning=2, danger=3
  const sfSev = superfundSeverity(results.superfunds)
  const sfScore = sfSev === 'clear' ? 0 : sfSev === 'warning' ? 2 : 3
  const sfDetail = results.superfundError ? 'Superfund data unavailable'
    : results.superfunds.length === 0 ? `None listed within ${SUPERFUND_ANALYSIS_RADIUS_MI} mi`
    : `${results.superfunds.length} listed within ${SUPERFUND_ANALYSIS_RADIUS_MI} mi`
  const superfundEvidence = buildEvidence(
    evidenceState(!!results.superfundError, sfSev === 'warning'),
    'EPA Superfund Enterprise Management System',
    `The check looks for EPA-listed sites not marked deleted within ${SUPERFUND_ANALYSIS_RADIUS_MI} miles. Distance alone does not measure exposure.`,
    'Nearby Superfund sites can signal contamination risk and future cleanup activity.',
  )
  breakdown.push({ label: 'Superfund Sites', icon: '☢️', score: sfScore, max: 3, detail: sfDetail, tier: 'safety' })

  // Emergency Room: good/clear=0, warning=2, danger=3
  const erDist = results.nearestER?.distanceMi ?? null
  const erSev = erSeverity(erDist)
  const erScore = (erSev === 'clear' || erSev === 'good') ? 0 : erSev === 'warning' ? 2 : 3
  const erDetail = erDist !== null ? `${erDist} mi away` : 'None found within search area'
  const erEvidence = buildEvidence(
    evidenceState(!!results.erError, erSev === 'warning'),
    'Google Places',
    `ER within 10 mi is clear; 10-15 mi is warning; beyond ${ER_ANALYSIS_RADIUS_MI} mi or none found is danger.`,
    'ER access matters for time-sensitive emergencies when minutes count.',
  )
  breakdown.push({ label: 'Emergency Room', icon: '🏥', score: erScore, max: 3, detail: erDetail, tier: 'safety' })

  // Flood zone: clear=0, warning=2 (moderate / 0.2%), danger=3 (SFHA / coastal).
  // Skipped while still loading so the grade isn't penalized before the FEMA
  // point query resolves. On error, included as a neutral 0 with a note.
  const floodCaution = results.floodZone?.bucket === 'moderate'
  const floodEvidence = buildEvidence(
    evidenceState(!!results.floodLoading || !!results.floodError, floodCaution),
    'FEMA National Flood Hazard Layer',
    'Coastal and SFHA zones are danger; 0.2% annual-chance zones are warning.',
    'Flood maps help estimate insurance, resale, and stormwater risk.',
  )
  if (!results.floodLoading) {
    const floodSev = results.floodZone ? floodSeverity(results.floodZone.bucket) : 'clear'
    const floodScore = floodSev === 'danger' ? 3 : floodSev === 'warning' ? 2 : 0
    const floodDetail = results.floodError
      ? 'Flood data unavailable'
      : results.floodZone
        ? FLOOD_ZONE_LABELS[results.floodZone.bucket]
        : 'No mapped FEMA hazard'
    breakdown.push({ label: 'Flood Zone', icon: '🌊', score: floodScore, max: 3, detail: floodDetail, tier: 'safety' })
  }

  // Wildfire: clear=0, moderate (class 3)=2, danger=3 (high / very high).
  // Moderate no longer surfaces as a report flag (wildfireSeverity returns
  // 'clear' for it), but it still carries a grade penalty here. Same
  // loading/error contract as flood — skipped while loading, neutral 0 on
  // error so a flaky USFS lookup doesn't penalize the grade.
  const wildfireCaution = results.wildfireHazard?.value === 3
  const wildfireEvidence = buildEvidence(
    evidenceState(!!results.wildfireLoading || !!results.wildfireError || !results.wildfireHazard, wildfireCaution),
    'USFS Wildfire Hazard Potential',
    'High and Very high classes are danger; Moderate still lowers the score.',
    'Wildfire potential shapes defensible-space needs, smoke risk, and insurability.',
  )
  if (!results.wildfireLoading) {
    const wf = results.wildfireHazard
    const wfScore = wf ? (wildfireSeverity(wf.value) === 'danger' ? 3 : wf.value === 3 ? 2 : 0) : 0
    const wfDetail = results.wildfireError
      ? 'Wildfire data unavailable'
      : results.wildfireHazard
        ? `${results.wildfireHazard.label} wildfire hazard`
        : 'No mapped USFS hazard'
    breakdown.push({ label: 'Wildfire Hazard', icon: '🔥', score: wfScore, max: 3, detail: wfDetail, tier: 'safety' })
  }

  // Seismic: clear=0, moderate (band 3)=2, danger=3 (high / very high). Mirrors
  // wildfire — only High+ surfaces as a report flag (seismicSeverity returns
  // 'clear' for Moderate), but Moderate still carries a grade penalty here.
  // Same loading/error contract — skipped while loading, neutral 0 on error so
  // a flaky USGS lookup doesn't penalize the grade.
  const seismicCaution = results.seismicHazard?.value === 3
  const seismicEvidence = buildEvidence(
    evidenceState(!!results.seismicLoading || !!results.seismicError || !results.seismicHazard, seismicCaution),
    'USGS ASCE 7-16 Design Maps',
    'High and Very high PGA bands are danger; Moderate still lowers the score.',
    'Seismic hazard affects structural retrofit needs, insurance, and resilience costs.',
  )
  if (!results.seismicLoading) {
    const sq = results.seismicHazard
    const sqScore = sq ? (seismicSeverity(sq.value) === 'danger' ? 3 : sq.value === 3 ? 2 : 0) : 0
    const sqDetail = results.seismicError
      ? 'Seismic data unavailable'
      : results.seismicHazard
        ? `${results.seismicHazard.label} seismic hazard`
        : 'No mapped seismic hazard'
    breakdown.push({ label: 'Seismic Hazard', icon: '🌎', score: sqScore, max: 3, detail: sqDetail, tier: 'safety' })
  }

  // Tornado: clear=0, moderate (band 3)=2, danger=3 (high / very high). Mirrors
  // seismic — only High+ surfaces as a report flag (tornadoSeverity returns
  // 'clear' for Moderate), but Moderate still carries a grade penalty here.
  // Same loading/error contract — skipped while loading, neutral 0 on error so
  // a flaky FEMA NRI lookup doesn't penalize the grade.
  const tornadoCaution = results.tornadoHazard?.value === 3
  const tornadoEvidence = buildEvidence(
    evidenceState(!!results.tornadoLoading || !!results.tornadoError || !results.tornadoHazard, tornadoCaution),
    'FEMA National Risk Index',
    'High and Very high FEMA NRI bands are danger; Moderate still lowers the score.',
    'Tornado exposure can affect shelter planning, maintenance, and storm risk.',
  )
  if (!results.tornadoLoading) {
    const tn = results.tornadoHazard
    const tnScore = tn ? (tornadoSeverity(tn.value) === 'danger' ? 3 : tn.value === 3 ? 2 : 0) : 0
    const tnDetail = results.tornadoError
      ? 'Tornado data unavailable'
      : results.tornadoHazard
        ? `${results.tornadoHazard.label} tornado risk`
        : 'No mapped tornado risk'
    breakdown.push({ label: 'Tornado Risk', icon: '🌪️', score: tnScore, max: 3, detail: tnDetail, tier: 'safety' })
  }

  // Railroad: clear=0, advisory warning=2. A track within a quarter mile is a
  // horn-noise / vibration nuisance worth investigating in person — flagged as
  // a moderate (2) safety penalty rather than a hard danger, since how
  // disruptive it is depends on traffic frequency and time of day.
  const rr = results.nearestRailroad ?? null
  const rrScore = railroadSeverity(rr?.distanceMi ?? null) === 'warning' ? 2 : 0
  const rrDetail = rr
    ? `Track ${rr.distanceMi} mi away`
    : `None within ${RAILROAD_ANALYSIS_RADIUS_MI} mi`
  const railroadEvidence = buildEvidence(
    evidenceState(!!results.railroadError, rrScore > 0),
    'OpenStreetMap / Overpass',
    `A track within ${RAILROAD_ANALYSIS_RADIUS_MI} mi is flagged as a warning.`,
    'Rail lines can bring horn noise, vibration, and overnight freight traffic.',
  )
  breakdown.push({ label: 'Railroad', icon: '🚂', score: rrScore, max: 3, detail: rrDetail, tier: 'safety' })

  // --- LIFESTYLE (max 2) ---

  // Data centers: clear=0, warning=1, danger=2
  const dcSev = dataCenterSeverity(results.dataCenters.length)
  const dcScore = dcSev === 'clear' ? 0 : dcSev === 'warning' ? 1 : 2
  const dcDetail = results.dataCenterError ? 'Data center data unavailable'
    : results.dataCenters.length === 0 ? `None listed within ${DATA_CENTER_ANALYSIS_RADIUS_MI} mi`
    : `${results.dataCenters.length} listed within ${DATA_CENTER_ANALYSIS_RADIUS_MI} mi`
  const dataCenterEvidence = buildEvidence(
    evidenceState(!!results.dataCenterError, dcSev === 'warning'),
    'LandRecon data center dataset',
    `The check counts listed facilities within ${DATA_CENTER_ANALYSIS_RADIUS_MI} miles. One or two lower the score; three or more lower it further. It does not measure noise or traffic.`,
    'Clusters of data centers can correlate with traffic, utility demand, and industrial buildout.',
  )
  breakdown.push({ label: 'Data Centers', icon: '🏢', score: dcScore, max: 2, detail: dcDetail, tier: 'lifestyle' })

  // Crowd magnets: clear=0, warning=1, danger=2
  const cmCount = results.crowdMagnets.length
  const cmSev = crowdMagnetsSeverity(cmCount)
  const cmScore = cmSev === 'clear' ? 0 : cmSev === 'warning' ? 1 : 2
  const cmDetail = cmCount === 0
    ? `None within ${CROWD_ANALYSIS_RADIUS_MI} mi`
    : `${cmCount} within ${CROWD_ANALYSIS_RADIUS_MI} mi`
  const crowdEvidence = buildEvidence(
    evidenceState(!!results.crowdError, cmSev === 'warning'),
    'OpenStreetMap / Overpass',
    `0 nearby is clear; 1-2 within ${CROWD_ANALYSIS_RADIUS_MI} mi is warning; 3+ is danger.`,
    'Crowd-heavy venues can mean traffic spikes, parking pressure, and event noise.',
  )
  breakdown.push({ label: 'Crowd Magnets', icon: '🎟️', score: cmScore, max: 2, detail: cmDetail, tier: 'lifestyle' })

  // Broadband: good/clear=0, warning=1, danger=2
  // Skip entirely while still loading (so the grade isn't artificially
  // penalized before broadband resolves). If broadband resolved but returned
  // no summary (block-only fallback or no data), include it as 0 with a
  // "data not available" note so it stays neutral.
  const broadbandFreshness = results.broadband?.asOfDate ? `As of ${results.broadband.asOfDate}` : undefined
  const broadbandSummary = results.broadband?.summary ?? null
  const bbSev = broadbandSeverity(broadbandSummary?.speedTier)
  const broadbandEvidence = buildEvidence(
    evidenceState(!!results.broadbandLoading || !broadbandSummary, bbSev === 'warning' || bbSev === 'danger'),
    results.broadband?.source ?? 'FCC Broadband Data Collection',
    'Gig/fast service is clear; served is warning; underserved is danger.',
    'Home internet quality affects work-from-home reliability, streaming, and resale appeal.',
    broadbandFreshness,
  )
  if (!results.broadbandLoading) {
    const bbSummary = broadbandSummary
    const bbScore = (bbSev === 'clear' || bbSev === 'good') ? 0 : bbSev === 'warning' ? 1 : 2
    let bbDetail = 'No data available'
    if (bbSummary) {
      const speed = formatBroadbandSpeed(bbSummary.maxDownMbps)
      bbDetail = `${speed} down · ${bbSummary.providerCount} ${bbSummary.providerCount === 1 ? 'provider' : 'providers'}${bbSummary.hasFiber ? ' · fiber' : ''}`
    }
    breakdown.push({ label: 'Broadband', icon: '📶', score: bbScore, max: 2, detail: bbDetail, tier: 'lifestyle' })
  }

  // --- CONVENIENCE (max 1) ---

  // Costco: good=0, warning=0, danger=1. Only the worst case (no Costco
  // within range, or search timed out) costs a point. Skipped while loading
  // so the grade isn't artificially penalized.
  const costcoSev = results.costco ? costcoSeverity(results.costco.distanceMi) : 'danger'
  const costcoEvidence = buildEvidence(
    evidenceState(!!results.costcoLoading || (!!results.costcoError && !results.costco), costcoSev === 'warning'),
    'Google Places',
    `Within ${COSTCO_GREEN_RADIUS_MI} mi and you're basically Costco royalty; within 50 mi we'll grudgingly call it neutral; beyond 50 mi or none within ${COSTCO_ANALYSIS_RADIUS_MI} mi and yes, that costs you a whole point. Devastating.`,
    'Because nothing says "sound life decision" like ranking a home by its proximity to discounted bulk mayonnaise and a $1.50 hot dog. Weighted lightest, for reasons that should be obvious.',
  )
  if (!results.costcoLoading) {
    let costcoScore = 0
    let costcoDetail: string
    if (!results.costco) {
      costcoScore = 1
      costcoDetail = results.costcoError ? 'Search timed out' : 'None within range'
    } else {
      costcoScore = costcoSev === 'danger' ? 1 : 0
      costcoDetail = `${results.costco.distanceMi} mi away`
    }
    breakdown.push({ label: 'Nearest Costco', icon: '🛒', score: costcoScore, max: 1, detail: costcoDetail, tier: 'convenience' })
  }

  const evidence: LocationGradeResult['evidence'] = {
    'Airport Noise': noiseEvidence,
    'Superfund Sites': superfundEvidence,
    'Emergency Room': erEvidence,
    'Flood Zone': floodEvidence,
    'Wildfire Hazard': wildfireEvidence,
    'Seismic Hazard': seismicEvidence,
    'Tornado Risk': tornadoEvidence,
    Railroad: railroadEvidence,
    'Data Centers': dataCenterEvidence,
    'Crowd Magnets': crowdEvidence,
    Broadband: broadbandEvidence,
    'Nearest Costco': costcoEvidence,
  }

  // Combine tiers by their fixed weights. Each tier's penalty fraction is its
  // items' total score over their total max (0 = all clear, 1 = all maxed),
  // so the number of checks in a tier doesn't change the tier's clout. Tiers
  // with no scored items yet (everything still loading) are skipped and their
  // weight redistributed via the running weightSum.
  let weightedPenalty = 0
  let weightSum = 0
  for (const tier of ['safety', 'lifestyle', 'convenience'] as const) {
    const items = breakdown.filter((b) => b.tier === tier)
    const tierMax = items.reduce((a, b) => a + b.max, 0)
    if (tierMax <= 0) continue
    const tierScore = items.reduce((a, b) => a + b.score, 0)
    weightedPenalty += TIER_WEIGHTS[tier] * (tierScore / tierMax)
    weightSum += TIER_WEIGHTS[tier]
  }

  const pct = weightSum > 0 ? 1 - weightedPenalty / weightSum : 1
  let letter = 'F'
  let color = '#ef5350'
  let severity: SeverityLevel = 'danger'
  if (pct >= 0.9) {
    letter = 'A'
    color = '#4caf50'
    severity = 'clear'
  } else if (pct >= 0.75) {
    letter = 'B'
    color = '#8bc34a'
    severity = 'good'
  } else if (pct >= 0.5) {
    letter = 'C'
    color = '#ffb300'
    severity = 'warning'
  } else if (pct >= 0.25) {
    letter = 'D'
    color = '#ff7043'
    severity = 'warning'
  }
  return {
    letter,
    color,
    severity,
    pct,
    breakdown,
    evidence,
    quality: summarizeReportQuality(Object.values(evidence)),
  }
}
