// TrialScope: ClinicalTrials.gov (API v2) registry answers with NCT IDs, phase, status as of today,
// enrolment, countries, sponsor and primary outcomes.

import { tryJson, qs, todayUtc, sourceDown } from '../http.js';
import { keyTerms, detectNctId, detectPhases, detectStatuses, detectCountries, isCountryWord, clip } from '../text.js';
import { finish } from '../compose.js';
import { generalAnswer } from '../fallback.js';

const API = 'https://clinicaltrials.gov/api/v2/studies';
const FIELDS = [
  'NCTId', 'BriefTitle', 'OverallStatus', 'Phase', 'Condition', 'EnrollmentCount', 'StartDate', 'PrimaryCompletionDate',
  'LastUpdatePostDate', 'LeadSponsorName', 'LocationCountry', 'InterventionName', 'PrimaryOutcomeMeasure', 'StudyType',
].join(',');

const SOURCE = { host: 'clinicaltrials.gov', name: 'ClinicalTrials.gov' };

function studyUrl(id) { return `https://clinicaltrials.gov/study/${id}`; }

// Countries the question asked about come first, so a long list cannot hide them.
function simplify(s, asked = []) {
  const isAsked = c => asked.some(a => c.includes(a));
  const p = s.protocolSection || {};
  const id = p.identificationModule || {};
  const st = p.statusModule || {};
  const d = p.designModule || {};
  const c = p.conditionsModule || {};
  const sp = p.sponsorCollaboratorsModule || {};
  const loc = (p.contactsLocationsModule && p.contactsLocationsModule.locations) || [];
  const arms = (p.armsInterventionsModule && p.armsInterventionsModule.interventions) || [];
  const out = (p.outcomesModule && p.outcomesModule.primaryOutcomes) || [];
  return {
    nct_id: id.nctId,
    title: id.briefTitle,
    status: st.overallStatus,
    phases: d.phases || [],
    study_type: d.studyType,
    conditions: (c.conditions || []).slice(0, 4),
    interventions: [...new Set(arms.map(a => a.name))].slice(0, 4),
    enrollment: d.enrollmentInfo ? d.enrollmentInfo.count : null,
    start: st.startDateStruct && st.startDateStruct.date,
    primary_completion: st.primaryCompletionDateStruct && st.primaryCompletionDateStruct.date,
    last_update: st.lastUpdatePostDateStruct && st.lastUpdatePostDateStruct.date,
    sponsor: sp.leadSponsor && sp.leadSponsor.name,
    countries: [...new Set(loc.map(l => l.country).filter(Boolean))].sort((a, b) => isAsked(b) - isAsked(a)).slice(0, 8),
    primary_outcomes: out.map(o => o.measure).slice(0, 2),
    url: studyUrl(id.nctId),
  };
}

function phaseLabel(ph) {
  if (!ph || !ph.length || ph[0] === 'NA') return 'phase n/a';
  return ph.map(x => x.replace('EARLY_PHASE1', 'early phase 1').replace('PHASE', 'phase ')).join('/');
}
function statusLabel(s) { return (s || 'unknown').toLowerCase().replace(/_/g, ' '); }

function filterText(phases, statuses, countries) {
  return [
    phases.length ? phases.map(p => p.replace('PHASE', 'phase ')).join('/') : null,
    statuses.length ? statuses.map(statusLabel).join('/') : null,
    countries.length ? 'in ' + countries.join(' or ') : null,
  ].filter(Boolean).join(', ');
}

async function search({ terms, phases, statuses, countries, pageSize = 6 }) {
  const params = { format: 'json', pageSize, fields: FIELDS, countTotal: 'true', sort: '@relevance' };
  if (terms) params['query.term'] = terms;
  if (statuses.length) params['filter.overallStatus'] = statuses.join(',');
  const adv = [];
  if (phases.length) adv.push('(' + phases.map(p => `AREA[Phase]${p}`).join(' OR ') + ')');
  if (countries.length) adv.push('(' + countries.map(c => `AREA[LocationCountry]"${c}"`).join(' OR ') + ')');
  if (adv.length) params['filter.advanced'] = adv.join(' AND ');
  return tryJson(API + '?' + qs(params));
}

export async function answer(question) {
  const asOf = todayUtc();
  const nct = detectNctId(question);
  if (nct) {
    const s = await tryJson(`${API}/${nct}?` + qs({ format: 'json', fields: FIELDS }));
    if (s && s.protocolSection) {
      const t = simplify(s);
      const text = `${t.nct_id} ("${clip(t.title, 150)}") is a ${phaseLabel(t.phases)} ${t.study_type ? t.study_type.toLowerCase().replace(/_/g, ' ') + ' ' : ''}study sponsored by ${t.sponsor || 'an unnamed sponsor'}; ` +
        `its registry status is ${statusLabel(t.status)} as of ${asOf} (record last updated ${t.last_update || 'n/a'}). ` +
        `Conditions: ${t.conditions.join(', ') || 'n/a'}. Interventions: ${t.interventions.join(', ') || 'n/a'}. ` +
        `Enrolment: ${t.enrollment ?? 'n/a'}. Countries: ${t.countries.join(', ') || 'not listed'}. ` +
        (t.primary_outcomes.length ? `Primary outcome: ${clip(t.primary_outcomes[0], 160)}. ` : '') +
        'Registry status is self-reported by the sponsor and may lag reality.';
      return finish({
        question, miner: 'lablens-trials', answer: text,
        brief: `${t.nct_id}: ${statusLabel(t.status)}, ${phaseLabel(t.phases)}`,
        sources: [{ title: `ClinicalTrials.gov ${t.nct_id}`, url: t.url }],
        data: { query: { nct_id: nct }, as_of: asOf, trials: [t] },
      });
    }
    if (!sourceDown(SOURCE.host)) {
      return finish({
        question, miner: 'lablens-trials',
        answer: `As of ${asOf}, ClinicalTrials.gov has no study registered under ${nct}. Check the number: an NCT ID is "NCT" followed by eight digits, and a study may instead be listed in another registry (for example EU CTIS, ISRCTN or CTRI).`,
        brief: `${nct}: not found on ClinicalTrials.gov`,
        sources: [{ title: `ClinicalTrials.gov ${nct}`, url: studyUrl(nct) }],
        data: { query: { nct_id: nct }, as_of: asOf, total_matches: 0, trials: [] },
      });
    }
  }

  let phases = detectPhases(question);
  let statuses = detectStatuses(question);
  let countries = detectCountries(question);
  const terms = keyTerms(question, { max: 6 }).filter(w => !isCountryWord(w, countries));
  const asksForTrials = /\b(trials?|stud(y|ies)|nct|recruit\w*|enrol\w*|phase|placebo|randomi[sz]ed|registry|registered)\b/i.test(question);

  // Progressive relaxation: drop the least specific term until the registry returns something.
  let r = null; let used = [];
  const relax = async filters => {
    for (let n = terms.length; n >= 1; n--) {
      used = terms.slice(0, n);
      r = await search({ terms: used.join(' '), ...filters });
      if ((r && r.studies && r.studies.length) || sourceDown(SOURCE.host)) return;
    }
  };
  await relax({ phases, statuses, countries });
  let dropped = '';
  if (!(r && r.studies && r.studies.length) && !sourceDown(SOURCE.host) && terms.length && (phases.length || countries.length || statuses.length)) {
    dropped = filterText(phases, statuses, countries);
    phases = []; statuses = []; countries = [];
    await relax({ phases, statuses, countries });
  }
  // Without any trial wording, accept the registry's match only if most studies really are about the question.
  const about = t => [t.title, ...t.conditions, ...t.interventions].join(' ').toLowerCase();
  const onTopic = asksForTrials || (used.length === terms.length && r && (r.studies || []).map(s => simplify(s)).filter(t => used.every(w => about(t).includes(w.toLowerCase()))).length * 2 >= (r.studies || []).length);
  if (!r || !r.studies || !r.studies.length || !onTopic) {
    return generalAnswer(question, 'lablens-trials', 'ClinicalTrials.gov returned no registered studies for this question.', SOURCE);
  }

  const trials = r.studies.map(s => simplify(s, countries));
  const total = r.totalCount ?? trials.length;
  const filt = filterText(phases, statuses, countries);
  const top = trials.slice(0, 4).map((t, i) => `[${i + 1}] ${t.nct_id} "${clip(t.title, 90)}" (${phaseLabel(t.phases)}, ${statusLabel(t.status)}, n=${t.enrollment ?? '?'}${t.countries.length ? ', ' + t.countries.slice(0, 3).join('/') : ''})`).join('; ');
  const text = (dropped ? `As of ${asOf}, no registered studies match "${terms.join(' ')}" with the requested filters (${dropped}). Without those filters, ` : `As of ${asOf}, `) + `ClinicalTrials.gov lists ${total.toLocaleString('en-US')} registered stud${total === 1 ? 'y' : 'ies'} matching "${used.join(' ')}"${filt ? ' (' + filt + ')' : ''}. ` +
    `Most relevant: ${top}. Status, phase and enrolment are sponsor-reported registry fields; listing does not mean a trial is open to a given person.`;

  return finish({
    question, miner: 'lablens-trials', answer: text,
    brief: `${total} matching trial${total === 1 ? '' : 's'} on ClinicalTrials.gov; top ${trials[0].nct_id}`,
    sources: trials.slice(0, 6).map(t => ({ title: `ClinicalTrials.gov ${t.nct_id}: ${t.title}`, url: t.url })),
    data: { query: { terms: used.join(' '), phases, statuses, countries }, as_of: asOf, total_matches: total, trials },
    limitations: [
      ...(used.length < terms.length ? [`Search relaxed to "${used.join(' ')}" to find matches.`] : []),
      ...(dropped ? [`No study matched the requested filters (${dropped}); they were removed.`] : []),
    ],
  });
}
