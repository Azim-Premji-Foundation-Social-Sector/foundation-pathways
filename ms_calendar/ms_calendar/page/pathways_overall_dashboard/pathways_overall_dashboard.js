// Pathways Overall Dashboard — /app/pathways-overall-dashboard
//
// The four hiring programmes in one place (Field, Health, Philanthropy,
// Scholarship): registrations → application forms →
// interviews → feedback → outcome.
//
// Filters (application date, programme, units, sub-units, location, job
// code, role, stage — Apply button + one-click date presets) → headline KPIs
// → the hiring-pipeline board (screening → interviews → feedback → offer →
// onboarding, as pairs like Offer Accepted | Declined) → stage mix →
// programme funnel → weekly trend → running tables (upcoming interviews,
// latest feedback, status breakdown, latest registrations).
//
// Every card / number opens a centred drilldown. There is NO row cap: every
// table pages, sorts and searches on the server, and "Export all (CSV)"
// streams every matching row (works for 10 lakh+ records);
// clicking an applicant there opens their full detail (profile, forms,
// interview journey, every feedback in full).
//
// All numbers come from permission-scoped server calls (aggregated in SQL,
// cached 90 s per user), so nothing here can show more than the user may
// read. Every value rendered into HTML goes through esc().

const POD_API = 'ms_calendar.ms_calendar.page.pathways_overall_dashboard.pathways_overall_dashboard.';
const POD_HC_API = 'ms_calendar.ms_calendar.page.pathways_overall_dashboard.headcount.';

// Voice command text → what to do (2026-12-01). Pure function: `units` = the unit names
// this user can filter on. Returns {ok, tab, units, all_units, preset, fy, cmp_fy, refresh,
// expand, excel, scroll, ask, help, close}; ok = false when nothing was recognised.
function pod_voice_parse(text, units = []) {
	const t = ' ' + String(text || '').toLowerCase()
		.replace(/(\d)\s*(?:-|–|to|and|\/)\s*(\d)/g, '$1-$2')       // "2024 to 25" → "2024-25"
		.replace(/[^a-z0-9\- ]+/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
	const has = (...w) => w.some(x => t.includes(' ' + x + ' ') || t.includes(' ' + x + 's '));
	const out = { ok: false, tab: null, units: [], all_units: false, preset: null, fy: null, cmp_fy: null, refresh: false,
		expand: null, excel: null, scroll: null, ask: null, help: false, close: false, card: null, list: false };

	// "ask …" goes to Ask AI as it is (checked first: the question may contain tab or unit words).
	const ask = t.match(/^ (?:please )?(?:ask|question)(?: ai| the ai)?(?: about)? (.+?) $/);
	if (ask && !/^(ai|the ai)$/.test(ask[1])) { out.ask = ask[1]; out.ok = true; return out; }
	if (has('ask ai', 'open ai', 'open ask ai', 'chat', 'ai chat')) { out.ask = ''; out.ok = true; return out; }
	if (has('what can i say', 'voice help', 'voice commands', 'commands', 'help me', 'help')) { out.help = true; out.ok = true; return out; }
	if (/^ (close|close it|close this|close popup|close the popup|close chat|cancel|band karo) $/.test(t)) { out.close = true; out.ok = true; return out; }
	// A question ("how many…", "which unit…", "tell me…") goes to Ask AI even when it names a card or tab.
	if (/^ (how|what|which|why|when|who|whom|whose|where|is|are|was|were|does|do|did|can|could|should|will|tell me|give me|explain|kitne|kitna|kaun|kya) /.test(t)
		|| /\?\s*$/.test(String(text || ''))) { out.ask = String(text).trim(); out.ok = true; return out; }

	// Financial years: "2024-25", "2024", "fy 24-25".
	const fy_of = (s) => {
		let m = s.match(/(20\d\d)(?:-(\d{2,4}))?/) || s.match(/\b(\d{2})-(\d{2})\b/);
		if (!m) return null;
		let y = +m[1];
		if (y < 100) y += 2000;
		return `${y}-${String(y + 1).slice(-2)}`;
	};
	const cmp = t.match(/ (?:compare|comparison|compared|vs|versus)(?: it)?(?: with| to| against)? (.*)$/);
	if (cmp) {
		out.cmp_fy = fy_of(cmp[1]) || (/(last|previous|pichle) year/.test(cmp[1]) || !cmp[1].trim() ? 'last' : null);
		if (!out.cmp_fy && /(last|previous) year/.test(t)) out.cmp_fy = 'last';
	}
	const before = cmp ? t.slice(0, cmp.index + 1) : t;
	if (/(financial year|fy|year|headcount|head count|plan)/.test(before)) {
		const y = fy_of(before);
		if (y) out.fy = y;
	}

	// Tabs (headcount before dashboard: "headcount dashboard" means Headcount).
	const TABS = [
		['headcount', ['headcount', 'head count', 'head counts', 'headcount plan', 'hc plan', 'hc', 'head-count', 'hedcount']],
		['insights', ['recruitment analytics', 'offer stage analytics', 'offer analytics', 'hiring funnel', 'funnel', 'analytics', 'analytic', 'analysis']],
		['timeline', ['timeline', 'time line', 'timelines']],
		['guide', ['guide', 'user guide']],
		['dash', ['dashboard', 'main dashboard', 'home', 'overview', 'main page', 'first page']]
	];
	for (const [k, words] of TABS) if (has(...words)) { out.tab = k; break; }

	// Units: words of each unit name (minus "Azim Premji"), plus a few spoken names.
	const SYN = { grants: ['philanthropy', 'grant'], enablers: ['enabler', 'finance fellowship'], 'azim premji university': ['university', 'apu'],
		'azim premji scholarship': ['scholarship', 'scholarships'] };
	if (has('all units', 'all unit', 'every unit', 'clear filter', 'clear filters', 'reset filter', 'reset filters', 'remove filter')) out.all_units = true;
	else {
		units.forEach(u => {
			const key = String(u).toLowerCase();
			const words = [key, key.replace(/^azim premji /, ''), ...(SYN[key] || [])].filter(Boolean);
			if (has(...words)) out.units.push(u);
		});
		// "health field" — a department name, not two units: keep only Field when "health - field" is said as one.
		if (out.units.length > 1 && /health field/.test(t)) out.units = out.units.filter(u => u.toLowerCase() !== 'health');
	}

	// Date presets (page filters).
	const PRESETS = [['month', ['this month', 'current month']], ['last30', ['last 30 days', 'last thirty days', '30 days']],
		['last90', ['last 90 days', 'last ninety days', '90 days', 'last 3 months', 'last three months']],
		['year', ['this year', 'current year']], ['all', ['all time', 'all dates', 'all data', 'everything']]];
	for (const [k, words] of PRESETS) if (has(...words)) { out.preset = k; break; }
	if (out.preset === 'year' && (out.fy || out.cmp_fy || out.tab === 'headcount')) out.preset = null;   // "this year" in a headcount sentence

	if (has('refresh', 'reload', 'update numbers', 'fresh numbers')) out.refresh = true;
	if (has('collapse all', 'collapse', 'close all')) out.expand = 'collapse';
	else if (has('expand all', 'expand', 'open all')) out.expand = 'expand';
	if (has('excel', 'download', 'export', 'xl', 'spreadsheet')) {
		out.excel = cmp || has('comparison', 'compare', 'last year') ? 'compare' : has('plan table', 'plan by unit', 'summary') ? 'plan' : 'applicants';
		if (out.excel === 'compare') out.cmp_fy = null;
	}
	if (!out.excel && !out.cmp_fy && has('applicants by department')) { out.tab = 'headcount'; out.scroll = 'applicants'; }

	// Dashboard top cards: "open total select", "show rejected", "in process", "offer process list"…
	if (!out.scroll && !out.excel && !out.fy && !out.cmp_fy && out.tab !== 'headcount') {
		const CARDS = [
			['all', ['total applicants', 'total applicant', 'all applicants', 'total applications']],
			['new', ['total new applicants', 'new applicants', 'new applicant', 'total new', 'new applications']],
			['select', ['total select', 'total selected', 'total selection', 'selected', 'selects', 'select card', 'selection']],
			['reject', ['total reject', 'total rejected', 'total rejection', 'rejected', 'rejects', 'reject', 'rejection', 'rejections']],
			['process', ['total in process', 'in process', 'in progress', 'under process', 'interviews', 'interview']],
			['offer', ['total offer process', 'offer process', 'offers', 'offer']],
			['joined', ['total joined', 'joined', 'joining', 'joinees', 'joiners']]
		];
		for (const [k, words] of CARDS) if (has(...words)) { out.card = k; break; }
		// Bare "select" is a card only when it is not choosing a unit ("select Field").
		if (!out.card && has('select') && !out.units.length) out.card = 'select';
		if (out.card) {
			out.list = has('list', 'names', 'applicants list', 'who are', 'show all of them', 'details');
			if (!out.tab) out.tab = 'dash';
		}
	}
	if (!out.excel && out.cmp_fy) out.scroll = 'compare';

	out.ok = !!(out.tab || out.card || out.units.length || out.all_units || out.preset || out.fy || out.cmp_fy || out.refresh
		|| out.expand || out.excel || out.scroll);
	return out;
}
const POD_STORE_KEY = 'pod-filters-v2';
// Multi-select filters (all sent as JSON lists, all remembered between visits).
// No Programme filter (the user asked): Units covers the same split — each
// programme's Unit field holds one value (Field / Health / Grants /
// Azim Premji Scholarship). Programme is still sent as [] = all.
const POD_LIST_FILTERS = ['units', 'subunits', 'locations', 'job_codes', 'job_openings', 'roles', 'stages'];

// Programme identity colours (categorical slots, fixed order) — always shown
// with the programme name, never colour alone.
const POD_PROGRAM_COLORS = {
	'Field': '#2a78d6', 'Health': '#eb6834', 'Philanthropy': '#1baf7a',
	'Scholarship': '#eda100', 'Enablers': '#7c5cc4'
};
// Stage = status meaning (reserved status colours + label).
// Registration form route per programme (Applicant ID links).
const POD_REG_ROUTE = {
	'Field': 'field-registration-form', 'Health': 'health-registration-form',
	'Philanthropy': 'phil-registration-form', 'Scholarship': 'scholarship-recruitment-form',
	'Enablers': 'enablers-registration-form'
};
const POD_STAGE_COLORS = {
	'New': '#8A96A3', 'In process': '#2C5F8A', 'On hold': '#B7791F',
	'Offer / Selected': '#2F7D4F', 'Not selected': '#B83232'
};

// Line icons (24px grid, stroke = currentColor) for the KPI cards.
const POD_ICONS = {
	users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
	file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M16 13H8"/><path d="M16 17H8"/>',
	hourglass: '<path d="M5 22h14"/><path d="M5 2h14"/><path d="M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22"/><path d="M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2"/>',
	mic: '<path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><path d="M12 19v3"/>',
	calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 18h.01M12 18h.01"/>',
	message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
	alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
	award: '<circle cx="12" cy="8" r="6"/><path d="M15.48 12.89 17 22l-5-3-5 3 1.52-9.11"/>',
	xcircle: '<circle cx="12" cy="12" r="10"/><path d="m15 9-6 6M9 9l6 6"/>',
	calx: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M10 14l4 4M14 14l-4 4"/>',
	arrow: '<path d="M5 12h14M13 6l6 6-6 6"/>',
	check: '<path d="M20 6 9 17l-5-5"/>',
	filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54z"/>',
	clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
	pen: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
	coins: '<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/>',
	send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
	handshake: '<path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/>',
	filesign: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m9 15 2 2 4-4"/>',
	mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 5L2 7"/>',
	door: '<path d="M13 4h3a2 2 0 0 1 2 2v14"/><path d="M2 20h3"/><path d="M13 20h9"/><path d="M10 12v.01"/><path d="M13 4.56v16.88a.5.5 0 0 1-.6.49l-6.4-1.28A1 1 0 0 1 5 19.67V5.78a2 2 0 0 1 1.6-1.96l5.2-1.04a1 1 0 0 1 1.2.98z"/>',
	idcard: '<rect x="2" y="5" width="20" height="14" rx="2"/><circle cx="8" cy="12" r="2"/><path d="M14 10h4M14 14h4"/>',
	ruler: '<path d="M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.7 8.7a2.41 2.41 0 0 1 0-3.4l2.6-2.6a2.41 2.41 0 0 1 3.4 0Z"/><path d="m14.5 12.5 2-2M11.5 9.5l2-2M8.5 6.5l2-2M17.5 15.5l2-2"/>',
	crown: '<path d="m2 4 3 12h14l3-12-6 7-4-7-4 7-6-7z"/><path d="M5 20h14"/>',
	clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'
};

// Tone = what the colour means (same everywhere on the page). Muted,
// print-safe steps: colour marks meaning, never decoration.
const POD_TONES = {
	good: '#2F7D4F', bad: '#B83232', action: '#B7651B', info: '#2C5F8A', neutral: '#6B7A8A', time: '#A16207'
};
// Board tiles: title + icon for each pair / single (keyed by its first card).
const POD_TILES = {
	new: ['New Applicant', 'users'], cv_shortlist: ['CV screening', 'filter'], test_select: ['Test', 'pen'],
	recruiter: ['Recruiter Round', 'mic'], functional: ['Functional Round', 'mic'], leadership: ['Leadership Round', 'crown'],
	iv_today: ['Interviews Today', 'clock'], iv_next7: ['Next 7 Days', 'calendar'],
	fb_done: ['Feedback', 'message'], doc_collection: ['Document Collection', 'clipboard'], fitment: ['Fitment', 'ruler'],
	comp_approved: ['Compensation', 'coins'], offer_sent: ['Offer letter', 'send'], offer_accepted: ['Offer response', 'handshake'],
	addendum_accepted: ['Addendum', 'filesign'], prejoin_done: ['Pre-joining form', 'clipboard'], it_sent: ['IT email', 'mail'],
	joined: ['Joining', 'door'], erp_created: ['ERP ID', 'idcard']
};
// Which board cards each top card shows when clicked (all = every card).
// Select and Reject have their own step-wise view (POD_STEP_VIEWS).
const POD_VIEWS = {
	new: ['new'],
	interviews: ['recruiter', 'functional', 'leadership', 'iv_today', 'iv_next7', 'fb_done', 'fb_pending'],
	offer: ['doc_collection', 'fitment', 'comp_approved', 'comp_due', 'offer_sent', 'offer_not_sent',
		'offer_accepted', 'addendum_accepted', 'prejoin_done', 'prejoin_pending', 'it_sent', 'it_not_sent'],
	joined: ['joined', 'erp_created', 'erp_not_created']
};
// Timeline tab cards → which applicants the list below shows.
const POD_TL_VIEWS = {
	all: {},
	new: { step_group: 'tally:new' },
	select: { step_group: 'tally:select' },
	process: { step_group: 'tally:process' },
	offer: { step_group: 'tally:offer' },
	joined: { step_group: 'tally:joined' },
	reject: { step_group: 'tally:reject' }
};
// Top cards that open a step-wise view (server STEP_SETS) instead of filtering the board.
const POD_STEP_VIEWS = {
	select: { cols: 5, title: __('Select'), by_unit: __('Select by round and unit'),
		sections: { result: __('Selected at each round — next step not started yet'), process: '' },
		of_all: __('of Select'), pct_col: __('% of Select'), total: __('Total Select'),
		empty: __('No selected applicants for these filters.') },
	process: { cols: 6, title: __('In Process'), by_unit: __('In Process by step and unit'),
		sections: { result: '', process: __('In a round or step — no result yet') },
		of_all: __('of In Process'), pct_col: __('% of In Process'), total: __('Total In Process'),
		empty: __('No applicants in process for these filters.'), hide_empty: true },
	reject: { cols: 5, title: __('Rejected'), by_unit: __('Rejected by step and unit'),
		sections: { result: __('Reject at each round — all units'), process: __('Other rejects') },
		of_all: __('of all rejects'), pct_col: __('% of rejects'), total: __('Total rejected'),
		empty: __('No rejected applicants for these filters.') }
};
// Days-in-pipeline filter choices ("min-max", empty max = no upper limit).
const POD_DAY_RANGES = [
	['0-7', '0–7 days'], ['8-15', '8–15 days'], ['16-30', '16–30 days'], ['31-60', '31–60 days'],
	['61-90', '61–90 days'], ['91-', '90+ days'], ['31-', 'Over 30 days']
];
// India state shapes (DataMeet, Survey of India boundaries), loaded once on
// first use from the app's public folder and shared by every redraw.
const POD_INDIA_URL = '/assets/ms_calendar/data/india_states.json';
let POD_INDIA_MAP = null;
const POD_GROUP_COLORS = {
	screening: '#4F46E5', interviews: '#0891B2', selection: '#0D9488', offer: '#16A34A', onboarding: '#7C3AED'
};
const pod_icon = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${POD_ICONS[k] || ''}</svg>`;

frappe.pages['pathways-overall-dashboard'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __('Pathways Overall Dashboard'),
		single_column: true
	});
	wrapper.pod = new PathwaysOverallDashboard(page, wrapper);
	// Leaving the page stops the Guide read-aloud.
	$(wrapper).on('hide', () => { if (wrapper.pod && wrapper.pod.tts) wrapper.pod.tts.stop(); });
};

// Arriving from an applicant profile opened in a registration list / form
// ("View timeline" there routes here with the applicant in route_options).
frappe.pages['pathways-overall-dashboard'].on_page_show = function (wrapper) {
	const ro = frappe.route_options || {};
	if (ro.pod_timeline && ro.pod_program && wrapper.pod) {
		frappe.route_options = null;
		wrapper.pod.open_timeline(ro.pod_program, ro.pod_timeline);
	}
};

class PathwaysOverallDashboard {
	constructor(page, wrapper) {
		this.page = page;
		this.$root = $(wrapper).find('.page-content');
		this.data = null;
		this.filters = null;
		this.ms = {};
		this.render_shell();
		const saved = this.read_saved() || {};
		const [from_date, to_date] = this.preset_range('year');
		this.load(Object.assign(this.empty_filters(), saved, { from_date, to_date }));
	}

	// ── helpers ────────────────────────────────────────────────────────────
	esc(v) { return frappe.utils.escape_html(v === null || v === undefined ? '' : String(v)); }
	fmt_date(d) { return d ? frappe.datetime.str_to_user(d) : ''; }
	// 'YYYY-MM-DD HH:MM' → user format, without the ':00' seconds.
	fmt_dt(d) { return d ? frappe.datetime.str_to_user(d).replace(/(\d{1,2}:\d{2}):\d{2}$/, '$1') : ''; }
	n(v) { return v === null || v === undefined ? '—' : Number(v).toLocaleString('en-IN'); }
	pct(a, b) { return b ? Math.round((a / b) * 1000) / 10 : 0; }
	sum(key) { return (this.data.funnel || []).reduce((s, f) => s + (f[key] || 0), 0); }
	has(key) { return (this.data.funnel || []).some(f => f[key] !== null && f[key] !== undefined); }

	read_saved() {
		let saved = null;
		try { saved = JSON.parse(localStorage.getItem(POD_STORE_KEY) || 'null'); } catch (e) { return null; }
		// A Programme choice saved before the filter was removed would filter
		// the page invisibly — drop it.
		if (saved) delete saved.programs;
		return saved;
	}
	// Dates are deliberately not remembered: the page always opens on "This year".
	save_filters(f) {
		try {
			const keep = {};
			POD_LIST_FILTERS.forEach(k => { keep[k] = f[k] || []; });
			localStorage.setItem(POD_STORE_KEY, JSON.stringify(keep));
		} catch (e) { /* private mode etc. */ }
	}

	program_pill(p) {
		return `<span class="pod-pill" style="--c:${POD_PROGRAM_COLORS[p] || '#64748B'}">${this.esc(p)}</span>`;
	}
	stage_pill(s) {
		return s ? `<span class="pod-pill" style="--c:${POD_STAGE_COLORS[s] || '#64748B'}">${this.esc(s)}</span>` : '';
	}
	result_pill(v) {
		if (!v) return '';
		const s = String(v).toLowerCase();
		const c = /reject|regret/.test(s) ? '#d03b3b' : /hold/.test(s) ? '#c98500' : /select/.test(s) ? '#0ca30c' : '#64748B';
		return `<span class="pod-pill" style="--c:${c}">${this.esc(v)}</span>`;
	}
	cand_link(r) {
		return `<a class="pod-cand" data-prog="${this.esc(r.program)}" data-id="${this.esc(r.id)}">${this.esc(r.name || r.id)}</a>`;
	}
	slug(dt) { return String(dt || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''); }
	// Applicant ID → the applicant's full detail page (open_candidate), which
	// has the "Open in Frappe" button. Ctrl/Cmd-click or middle-click still
	// opens the registration record in a new tab via the href.
	id_col() {
		return { key: 'id', label: __('Applicant ID'), nw: true,
			render: (r) => r.id ? `<a class="pod-idlink pod-cand" data-prog="${this.esc(r.program)}" data-id="${this.esc(r.id)}"
				href="/app/${POD_REG_ROUTE[r.program] || 'field-registration-form'}/${encodeURIComponent(r.id)}"
				title="${this.esc(__('View applicant details'))}">${this.esc(r.id)}</a>` : '' };
	}

	doc_link(dt, name) {
		return `<a target="_blank" href="/app/${this.slug(dt)}/${encodeURIComponent(name)}">${this.esc(name)} ↗</a>`;
	}

	// ── layout ─────────────────────────────────────────────────────────────
	render_shell() {
		this.$root.html(`
			<style>${POD_CSS}</style>
			<div class="pod-root">
				<div class="pod-tabbar">
				<div class="pod-tabs" role="tablist">
					<button class="pod-tab is-on" data-tab="dash" role="tab" aria-selected="true">${__('Dashboard')}</button>
					<button class="pod-tab" data-tab="headcount" role="tab" aria-selected="false" hidden>${__('Headcount')}</button>
					<button class="pod-tab" data-tab="insights" role="tab" aria-selected="false">${__('Recruitment Analytics')}</button>
					<button class="pod-tab" data-tab="timeline" role="tab" aria-selected="false">${__('Timeline')}</button>
					<button class="pod-tab pod-tab-guide" data-tab="guide" role="tab" aria-selected="false">${__('Guide')}</button>
				</div>
				<div class="pod-voice-tools">
					<button class="pod-voice-btn" id="pod-voice" type="button" aria-pressed="false"
						title="${this.esc(__('Voice commands — click and say e.g. "open headcount"'))}">
						<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path fill="currentColor" d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6-3.5a1 1 0 1 0-2 0 4 4 0 0 1-8 0 1 1 0 1 0-2 0 6 6 0 0 0 5 5.91V20H8.5a1 1 0 1 0 0 2h7a1 1 0 1 0 0-2H13v-2.59a6 6 0 0 0 5-5.91Z"/></svg>
						<span class="pod-voice-label">${__('Voice')}</span>
					</button>
					<button class="pod-voice-help" id="pod-voice-help" type="button" title="${this.esc(__('What can I say?'))}">?</button>
				</div>
				</div>
				<div class="pod-voice-bar" id="pod-voice-bar" hidden>
					<span class="pod-voice-state" id="pod-voice-state" aria-live="polite"></span>
					<span class="pod-voice-meterbox" title="${this.esc(__('Microphone level'))}"><i id="pod-voice-meter"></i></span>
					<input type="text" id="pod-voice-text" autocomplete="off" spellcheck="false"
						placeholder="${this.esc(__('Speak, or type a command and press Enter — e.g. open headcount'))}" aria-label="${this.esc(__('Command'))}">
					<button class="btn btn-primary btn-sm" id="pod-voice-go">${__('Go')}</button>
					<button class="btn btn-default btn-sm" id="pod-voice-close" aria-label="${this.esc(__('Close'))}">✕</button>
				</div>
				<div class="pod-voice-bubble" id="pod-voice-bubble" role="status" aria-live="polite" hidden></div>
				<div class="pod-filters">
					<div class="pod-topbar">
						<div class="pod-presets">
							${[['month', __('This month')], ['last30', __('Last 30 days')], ['last90', __('Last 90 days')],
								['year', __('This year')], ['all', __('All time')]]
								.map(([k, l]) => `<button class="pod-preset" data-p="${k}">${l}</button>`).join('')}
						</div>
						<div class="pod-topbar-right">
							<span class="pod-muted" id="pod-alltime" title="${__('Ignores every filter')}">${__('All-time registrations')}: <b class="v">—</b></span>
							<span class="pod-muted" id="pod-sub"></span>
							<button class="btn btn-default btn-xs" id="pod-guide" title="${__('What each number means')}">ⓘ ${__('Card guide')}</button>
							<button class="btn btn-default btn-xs" id="pod-refresh" title="${__('Fetch fresh numbers')}">⟳ ${__('Refresh')}</button>
							<button class="btn btn-primary btn-xs" id="pod-ai-open" title="${__('Ask a question about these numbers')}">${__('Ask AI')}</button>
						</div>
					</div>
					<div class="pod-filter-row">
						<div class="pod-f"><label title="${__('Application date from')}">${__('Applied from')}</label><input type="date" id="pod-from"></div>
						<div class="pod-f"><label>${__('To')}</label><input type="date" id="pod-to"></div>
						<div class="pod-f"><label>${__('Units')}</label><div class="pod-ms" id="pod-ms-units" data-placeholder="${__('All units')}"></div></div>
						<div class="pod-f"><label>${__('Sub-units')}</label><div class="pod-ms" id="pod-ms-subunits" data-placeholder="${__('All sub-units')}"></div></div>
						<div class="pod-f"><label>${__('Location')}</label><div class="pod-ms" id="pod-ms-locations" data-placeholder="${__('All locations')}"></div></div>
						<div class="pod-f"><label>${__('Job code')}</label><div class="pod-ms" id="pod-ms-job_codes" data-placeholder="${__('All job codes')}"></div></div>
						<div class="pod-f"><label title="${__('Applicants of the chosen Job Openings (Job Opening link, job code, or role + unit)')}">${__('Job opening')}</label><div class="pod-ms" id="pod-ms-job_openings" data-placeholder="${__('All job openings')}"></div></div>
						<div class="pod-f"><label>${__('Role')}</label><div class="pod-ms" id="pod-ms-roles" data-placeholder="${__('All roles')}"></div></div>
						<div class="pod-f"><label>${__('Stage')}</label><div class="pod-ms" id="pod-ms-stages" data-placeholder="${__('All stages')}"></div></div>
						<div class="pod-f pod-f-btns">
							<button class="btn btn-primary btn-sm" id="pod-apply">${__('Apply')}</button>
							<button class="btn btn-default btn-sm" id="pod-reset">${__('Reset')}</button>
						</div>
					</div>
				</div>

				<div class="pod-pane" data-pane="timeline" hidden>
					<div class="pod-cards pod-tl-cards" id="pod-tl-cards"></div>
					<div class="pod-panel pod-tl-list">
						<div class="pod-panel-head"><div>
							<div class="pod-panel-title">${__('Applicant timeline')}</div>
							<div class="pod-panel-sub">${__('Everyone matching the filters above · search, then click a name to open their timeline, start to end')}</div>
						</div></div>
						<div class="pod-tl-tools" id="pod-tl-tools"></div>
						<div id="pod-tl-list"></div>
					</div>
				</div>

				<div class="pod-pane" data-pane="funnel" hidden>
					<div class="pod-panel">
						<div class="pod-panel-head"><div>
							<div class="pod-panel-title">${__('Hiring funnel')}</div>
							<div class="pod-panel-sub">${__('How many people reach each step · bar length = share of all registrations · hover for detail, click a step for its list')}</div>
						</div></div>
						<div class="pod-panel-body" id="pod-funbars"></div>
					</div>
					<div class="pod-panel">
						<div class="pod-panel-head"><div>
							<div class="pod-panel-title">${__('Funnel by unit')}</div>
							<div class="pod-panel-sub">${__('The same steps for each unit · % = share of the step before · click a number for its list')}</div>
						</div></div>
						<div class="pod-table-scroll pod-short" id="pod-fununits"></div>
					</div>
					<div class="pod-panel">
						<div class="pod-panel-head"><div>
							<div class="pod-panel-title">${__('Pipeline & offers')}</div>
							<div class="pod-panel-sub">${__('How long applicants have been in the process, and where offers stand · for the filters above · click any number or bar for its list')}</div>
						</div></div>
						<div class="pod-tl-charts" id="pod-tl-charts"></div>
						<div class="pod-tl-charts pod-offers" id="pod-tl-offers"></div>
					</div>

					<div class="pod-panel">
						<div class="pod-panel-head">
							<div>
								<div class="pod-panel-title">${__('Programme funnel')}</div>
								<div class="pod-panel-sub">${__('Registration → application → interview → feedback → outcome · every number opens its list')}</div>
							</div>
							<div class="pod-panel-tools"><button class="btn btn-default btn-xs" id="pod-export-funnel">${__('Export CSV')}</button></div>
						</div>
						<div class="pod-table-scroll pod-short" id="pod-funnel"></div>
					</div>

					<div class="pod-stack">
						<div class="pod-panel">
							<div class="pod-panel-head">
								<div>
									<div class="pod-panel-title">${__('Interviews')}</div>
									<div class="pod-panel-sub">${__('Every interview — past, upcoming and cancelled · filtered by interview date')}</div>
								</div>
								${this.range_tools('iv')}
							</div>
							<div id="pod-upcoming"></div>
						</div>
						<div class="pod-panel">
							<div class="pod-panel-head">
								<div>
									<div class="pod-panel-title">${__('Feedback forms')}</div>
									<div class="pod-panel-sub">${__('Every feedback form submitted, newest first · filtered by submitted date · click an applicant to read it in full')}</div>
								</div>
								${this.range_tools('fb')}
							</div>
							<div id="pod-feedback"></div>
						</div>
					</div>


					<div class="pod-panel">
						<div class="pod-panel-head">
							<div>
								<div class="pod-panel-title">${__('All registrations')}</div>
								<div class="pod-panel-sub">${__('Every registration in scope, newest first · page, sort, search and export all of them')}</div>
							</div>
						</div>
						<div id="pod-reg"></div>
					</div>
					<div class="pod-panel" id="pod-log-panel" style="display:none">
						<div class="pod-panel-head">
							<div>
								<div class="pod-panel-title">${__('Status change log')}</div>
								<div class="pod-panel-sub">${__('Every application-status change (from → to, who, when, why) for applicants in scope')}</div>
							</div>
						</div>
						<div id="pod-log"></div>
					</div>

					<div class="pod-grid-2">
						<div class="pod-panel">
							<div class="pod-panel-head"><div>
								<div class="pod-panel-title">${__('Where applicants are')}</div>
								<div class="pod-panel-sub">${__('Current stage of every registration in scope · click a bar for the list')}</div>
							</div></div>
							<div class="pod-panel-body" id="pod-stages"></div>
						</div>
						<div class="pod-panel">
							<div class="pod-panel-head"><div>
								<div class="pod-panel-title">${__('Registrations per week')}</div>
								<div class="pod-panel-sub">${__('Week starting Monday · hover for numbers · click a bar for that week')}</div>
							</div></div>
							<div class="pod-panel-body" id="pod-trend"></div>
						</div>
					</div>
				</div>

				<div class="pod-pane" data-pane="analytics" hidden>
					<div class="pod-an" id="pod-an"></div>
				</div>

				<div class="pod-pane" data-pane="headcount" hidden>
					<div class="pod-hc-tab" id="pod-hc-tab"></div>
				</div>

				<div class="pod-pane" data-pane="insights" hidden>
					<div id="pod-ins"></div>
				</div>

				<div class="pod-pane" data-pane="guide" hidden>
					<div class="pod-guide-tab" id="pod-guide-tab"></div>
				</div>

				<div class="pod-pane" data-pane="dash">
				<div class="pod-cards" id="pod-cards"></div>
				<div class="pod-board" id="pod-board"></div>
				</div>
				<div class="pod-tip" id="pod-tip"></div>
				<aside class="pod-ai" id="pod-ai" aria-label="${__('Ask AI')}" hidden>
					<div class="pod-ai-head">
						<div>
							<div class="pod-ai-title">${__('Ask AI')}</div>
							<div class="pod-ai-sub">${__('Answers from the dashboard numbers for the filters applied above. Counts only — no names or contact details are sent.')}</div>
						</div>
						<button class="btn btn-default btn-xs" id="pod-ai-clear" title="${__('Start a new chat')}">${__('Clear')}</button>
						<button class="btn btn-default btn-xs" id="pod-ai-close" aria-label="${__('Close')}">✕</button>
					</div>
					<div class="pod-ai-log" id="pod-ai-log" aria-live="polite"></div>
					<div class="pod-ai-input">
						<textarea id="pod-ai-q" rows="2" maxlength="2000" placeholder="${__('Ask about the numbers… e.g. How many Test Select in each unit?')}"></textarea>
						<button class="btn btn-primary btn-sm" id="pod-ai-send">${__('Send')}</button>
					</div>
				</aside>
			</div>
		`);

		const $c = this.$root;
		POD_LIST_FILTERS.forEach(k => {
			this.ms[k] = this.make_multiselect($c.find(`#pod-ms-${k}`), { on_change: () => this.cascade(k) });
		});

		$c.find('#pod-apply').on('click', () => this.load(this.current_filters()));
		$c.find('#pod-refresh').on('click', () => this.load(this.filters || this.current_filters(), true));
		$c.find('#pod-reset').on('click', () => {
			Object.values(this.ms).forEach(m => m.clear());
			const [f, t] = this.preset_range('year');
			this.load(Object.assign(this.empty_filters(), { from_date: f, to_date: t }));
		});
		// A date preset is a single click = the user is done choosing → apply at once.
		$c.find('.pod-preset:not(.pod-rpreset)').on('click', (e) => {
			const [f, t] = this.preset_range($(e.currentTarget).data('p'));
			$c.find('#pod-from').val(f || '');
			$c.find('#pod-to').val(t || '');
			this.load(this.current_filters());
		});
		$c.find('#pod-guide').on('click', () => this.open_guide());
		this.bind_ai($c);
		this.bind_voice($c);
		$c.find('.pod-tab').on('click', (e) => this.show_tab(String($(e.currentTarget).data('tab'))));
		$(document).on('click.pod', (e) => { if (!$(e.target).closest('.pod-ms').length) $('.pod-ms.open').removeClass('open'); });
		this.bind_candidate_links($c);
	}

	preset_range(p) {
		const today = frappe.datetime.get_today();
		const d = (n) => frappe.datetime.add_days(today, n);
		switch (p) {
			case 'month': return [frappe.datetime.month_start(), today];
			case 'last30': return [d(-29), today];
			case 'last90': return [d(-89), today];
			case 'year': return [today.slice(0, 4) + '-01-01', today];
			default: return [null, null];
		}
	}

	current_filters() {
		const $c = this.$root;
		return {
			from_date: $c.find('#pod-from').val() || null,
			to_date: $c.find('#pod-to').val() || null,
			...Object.fromEntries(POD_LIST_FILTERS.map(k => [k, this.ms[k].val()]))
		};
	}

	empty_filters() {
		return Object.fromEntries(POD_LIST_FILTERS.map(k => [k, []]));
	}

	// Cascading OPTIONS (never gating): Units narrow the Sub-unit list, and
	// Units + Sub-units narrow the Job-code list. Every filter stays usable
	// on its own — pick a job code directly without choosing a unit first.
	cascade(changed) {
		if (!['units', 'subunits'].includes(changed) || !this.data) return;
		const combos = (this.data.options || {}).combos || [];
		const units = this.ms.units.val();
		const subs = this.ms.subunits.val();
		const uniq = (a) => [...new Set(a.filter(Boolean))].sort();
		if (changed === 'units') {
			this.ms.subunits.setOptions(uniq(combos.filter(c => !units.length || units.includes(c[0])).map(c => c[1])));
		}
		this.ms.job_codes.setOptions(uniq(combos
			.filter(c => (!units.length || units.includes(c[0])) && (!this.ms.subunits.val().length || this.ms.subunits.val().includes(c[1])))
			.map(c => c[2])));
		// Job openings of the chosen units (an opening with no unit stays listed).
		this.ms.job_openings.setOptions(((this.data.options || {}).job_openings || [])
			.filter(o => !units.length || !o.unit || units.includes(o.unit)));
	}

	args(f, extra = {}) {
		return Object.assign({
			from_date: f.from_date || null,
			to_date: f.to_date || null,
			programs: JSON.stringify(f.programs || []),
			...Object.fromEntries(POD_LIST_FILTERS.filter(k => k !== 'programs').map(k => [k, JSON.stringify(f[k] || [])]))
		}, extra);
	}

	// Same chip multiselect as the Field dashboards (search, Select all /
	// Clear, checkbox list) so filters look and behave alike everywhere.
	make_multiselect($el, cfg = {}) {
		const changed = () => { if (cfg.on_change) cfg.on_change(); };
		const esc = (v) => this.esc(v);
		const placeholder = $el.data('placeholder') || __('All');
		let options = [];
		let selected = [];
		const labels = {};          // value → label (options given as {value, label})
		const lab = (v) => labels[v] || v;
		$el.html(`
			<div class="pod-ms-box"></div>
			<div class="pod-ms-panel">
				<div class="pod-ms-search"><input type="text" placeholder="${__('Search…')}"></div>
				<div class="pod-ms-actions"><a class="pod-ms-all">${__('Select all')}</a><a class="pod-ms-none">${__('Clear')}</a></div>
				<div class="pod-ms-list"></div>
			</div>`);
		const $box = $el.find('.pod-ms-box');
		const $search = $el.find('.pod-ms-search input');
		const $list = $el.find('.pod-ms-list');
		const render_box = () => {
			$box.empty();
			if (!selected.length) { $box.append(`<span class="pod-ms-ph">${esc(placeholder)}</span>`); return; }
			selected.slice(0, 2).forEach(v => $box.append(
				`<span class="pod-ms-chip" title="${esc(lab(v))}"><span class="txt">${esc(lab(v))}</span><span class="x" data-v="${esc(v)}">&times;</span></span>`));
			if (selected.length > 2) $box.append(`<span class="pod-ms-more">+${selected.length - 2}</span>`);
		};
		const render_list = () => {
			const q = ($search.val() || '').toLowerCase();
			const matches = options.filter(v => lab(v).toLowerCase().includes(q) || v.toLowerCase().includes(q));
			$list.html(matches.length ? matches.map(v => `
				<label class="pod-ms-opt"><input type="checkbox" data-v="${esc(v)}" ${selected.includes(v) ? 'checked' : ''}>
				<span>${esc(lab(v))}</span></label>`).join('') : `<div class="pod-ms-empty">${__('No matches')}</div>`);
		};
		$box.on('click', (e) => {
			if ($(e.target).hasClass('x')) return;
			const open = $el.hasClass('open');
			$('.pod-ms.open').removeClass('open');
			if (!open) { $el.addClass('open'); $search.val(''); render_list(); $search.trigger('focus'); }
		});
		$box.on('click', '.x', (e) => {
			e.stopPropagation();
			const v = String($(e.currentTarget).data('v'));
			selected = selected.filter(s => s !== v);
			render_box(); render_list(); changed();
		});
		$search.on('input', render_list);
		$list.on('change', 'input', (e) => {
			const v = String($(e.currentTarget).data('v'));
			selected = e.currentTarget.checked ? [...new Set([...selected, v])] : selected.filter(s => s !== v);
			render_box(); changed();
		});
		$el.find('.pod-ms-all').on('click', (e) => {
			e.stopPropagation();
			const q = ($search.val() || '').toLowerCase();
			selected = [...new Set([...selected, ...options.filter(v => lab(v).toLowerCase().includes(q) || v.toLowerCase().includes(q))])];
			render_box(); render_list(); changed();
		});
		$el.find('.pod-ms-none').on('click', (e) => { e.stopPropagation(); selected = []; render_box(); render_list(); changed(); });
		render_box();
		return {
			setOptions(opts) {
				options = (opts || []).map(o => {
					if (o && typeof o === 'object') { labels[o.value] = o.label || o.value; return String(o.value); }
					return o;
				});
				render_box();
			},
			setVal(vals) { selected = (vals || []).slice(); render_box(); },
			val() { return selected.slice(); },
			clear() { selected = []; render_box(); }
		};
	}

	// ── data ───────────────────────────────────────────────────────────────
	load(filters, refresh = false) {
		const $c = this.$root;
		$c.find('#pod-apply').prop('disabled', true).text(__('Loading…'));
		$c.addClass('pod-loading');
		frappe.call({
			method: POD_API + 'get_dashboard_data',
			args: this.args(filters, { refresh: refresh ? 1 : 0 }),
			callback: (r) => {
				// Refresh also bypasses the Analytics tab's 10-minute cache (now, or when it is next opened).
				if (refresh) this.an_refresh = this.hc_refresh = true;
				this.data = r.message || {};
				this.filters = Object.assign({}, filters, this.data.filters || {});
				this.save_filters(this.filters);
				const f = this.filters;
				$c.find('#pod-from').val(f.from_date || '');
				$c.find('#pod-to').val(f.to_date || '');
				const o = this.data.options || {};
				this.ms.units.setOptions(o.units || []);
				this.ms.locations.setOptions(o.locations || []);
				this.ms.roles.setOptions(o.roles || []);
				this.ms.stages.setOptions(this.data.stages || []);
				['units', 'locations', 'roles', 'stages'].forEach(k => this.ms[k].setVal(f[k]));
				// Sub-unit / job-code lists depend on the chosen units.
				this.ms.subunits.setVal(f.subunits);
				this.ms.job_codes.setVal(f.job_codes);
				this.ms.job_openings.setVal(f.job_openings);
				this.cascade('units');
				this.render_all();
			},
			always: () => {
				$c.find('#pod-apply').prop('disabled', false).text(__('Apply'));
				$c.removeClass('pod-loading');
			}
		});
	}

	render_all() {
		const f = this.filters;
		const range = f.from_date || f.to_date
			? `${f.from_date ? this.fmt_date(f.from_date) : '…'} – ${f.to_date ? this.fmt_date(f.to_date) : '…'}`
			: __('All time');
		const extra = [];
		[['units', __('unit(s)')], ['subunits', __('sub-unit(s)')], ['locations', __('location(s)')],
			['job_codes', __('job code(s)')], ['job_openings', __('job opening(s)')], ['roles', __('role(s)')]].forEach(([k, l]) => {
			if ((f[k] || []).length) extra.push(f[k].length === 1 ? f[k][0] : `${f[k].length} ${l}`);
		});
		if ((f.stages || []).length) extra.push(f.stages.join(', '));
		this.$root.find('#pod-sub').text(
			`${__('Updated')} ${String(this.data.generated_at || '').slice(11, 16)}`);
		this.$root.find('#pod-alltime .v').text(this.n(this.data.all_time_registrations));
		this.mark_preset();
		this.render_cards();
		this.render_stages();
		this.render_trend();
		this.render_funnel();
		// The Hiring Funnel tab's lists and charts each need their own server
		// calls, and the Timeline list too — load them only when their tab is
		// open (now, or the next time it is opened), so the Dashboard tab
		// comes up with a single call.
		this.fun_dirty = true;
		if (this.tab === 'funnel') this.render_funnel_tab();
		this.tl_dirty = true;
		if (this.tab === 'timeline') this.render_tl_list();
		this.an_dirty = true;
		if (this.tab === 'analytics') this.render_analytics();
		// Headcount tab: shown only to users who can read the plans of at least one unit.
		// It ignores the page filters, so it reloads only on Refresh (or the first time it opens).
		const has_hc = !!this.data.headcount;
		this.$root.find('.pod-tab[data-tab="headcount"]').prop('hidden', !has_hc);
		if (!has_hc && this.tab === 'headcount') this.show_tab('dash');
		if (this.hc_refresh) {
			this.hc_dirty = true;
			if (this.tab === 'headcount') this.render_hc_tab();
		}
	}

	render_funnel_tab() {
		this.fun_dirty = false;
		this.render_upcoming();
		this.render_feedback();
		this.render_reg_table();
		this.render_status_log();
		this.render_tl_charts({});
	}

	render_status_log() {
		const $p = this.$root.find('#pod-log-panel');
		$p.toggle(!!this.data.has_status_log);
		if (!this.data.has_status_log) return;
		this.server_table(this.$root.find('#pod-log'), 'status_log', {},
			{ columns: this.log_columns(), title: 'status_change_log', page_size: 50, compact: true,
				empty: __('No status changes recorded for applicants in scope yet.') });
	}

	// ── cards ──────────────────────────────────────────────────────────────
	stage_total(stage) {
		return (this.data.funnel || []).reduce((s, f) => s + ((f.stages || {})[stage] || 0), 0);
	}

	// Headline row — the hiring funnel, left to right: Registrations →
	// CV shortlisted → Leadership round → Offer accepted → Joined. Each step
	// counts everyone who got at least that far, so the row only narrows.
	// Every % on the cards is the share of Total registrations (as on all
	// other cards). The step-to-step % ("300 leader round = 50% of the 600
	// CV shortlisted") is kept as `step` for the (i) and the Hiring funnel
	// bars. The board below shows where people are now.
	card_defs() {
		const regs = this.sum('registrations');
		const fc = Object.fromEntries((this.data.funnel_cards || []).map(c => [c.key, c]));
		const defs = [
			{ k: 'registrations', tone: 'info', label: __('Total registrations'), v: regs,
				share: regs ? 100 : null, share_of: __('of total registrations'),
				units: this.headline_units(f => f.registrations),
				hint: __('in the selected period'),
				desc: __('Every registration whose application date is in the selected range, after all the filters above.') }
		];
		['reach_cv', 'reach_leader', 'reach_accepted', 'reach_joined'].forEach(k => {
			const c = fc[k];
			if (!c) return;
			const prev = defs[defs.length - 1];
			const v = c.value || 0;
			defs.push({ k: 'card:' + k, tone: c.tone, label: __(c.label), v: c.value, units: c.by_unit,
				share: regs ? this.pct(v, regs) : null, share_of: __('of total registrations'),
				step: prev.v ? this.pct(v, prev.v) : null,
				of_reg: regs ? this.pct(v, regs) : null, prev_v: prev.v, prev_label: prev.label,
				hint: prev.v ? __('{0}% of {1}', [this.pct(v, prev.v), prev.label]) : '',
				desc: c.desc });
		});
		// Set apart from the funnel (no arrow into it): everyone rejected at
		// any step, with where they dropped out.
		const rej = this.stage_total('Not selected');
		const where = this.reject_breakdown();
		defs.push({ k: 'stage:Not selected', tone: 'bad', label: __('All rejected'), v: rej, aside: true,
			share: regs ? this.pct(rej, regs) : null, share_of: __('of total registrations'),
			units: this.headline_units(f => f.stages['Not selected']),
			hint: where.slice(0, 3).map(w => `${w.label} ${this.n(w.n)}`).join(' · '),
			desc: __('Everyone whose journey ended without selection: any Reject / Regret / No Show status, Not Selected, Offer declined, Not joined, Duplicated or Blocklisted.')
				+ (where.length ? '\n\n' + __('Where they dropped out') + ':\n' + where.map(w => `${w.label}: ${this.n(w.n)} (${this.pct(w.n, rej)}%)`).join('\n') : '') });
		return defs;
	}

	// Top row (2026-11-26): Total Applicants = 100%, then six cards that do not
	// overlap and add up to it — New, Select, Reject, In Process, Offer Process,
	// Joined (server STEP_SETS["tally"]: every status in exactly one of them).
	// The %s use largest-remainder rounding so the six always show 100.0 in all.
	// Clicking a card shows its cards / steps on the board below.
	top_defs() {
		const regs = this.sum('registrations');
		const of_reg = __('of total applicants');
		const groups = Object.fromEntries(((this.data.step_groups || {}).tally || []).map(g => [g.key, g]));
		// Order asked for (2026-11-26): Total, New, Select, Reject, In Process, Offer Process, Joined.
		const order = ['new', 'select', 'reject', 'process', 'offer', 'joined'];
		const shares = this.tally_shares(order.map(k => (groups[k] || {}).value || 0), regs);
		const where = this.reject_breakdown();
		const rej = (groups.reject || {}).value || 0;
		const META = {
			new: { view: 'new', tone: 'neutral', label: __('Total New Applicants'), tip: __('Click to show the New Applicant card.') },
			select: { view: 'select', tone: 'good', label: __('Total Select'), tip: __('Click to see the round each one was selected at.') },
			process: { view: 'process', tone: 'info', label: __('Total In Process'), tip: __('Click to see the round each one is in, with the interviews and feedback.') },
			offer: { view: 'offer', tone: 'good', label: __('Total Offer Process'), tip: __('Click to show the offer cards.') },
			joined: { view: 'joined', tone: 'good', label: __('Total Joined'), tip: __('Click to show the joining cards.') },
			reject: { view: 'reject', tone: 'bad', label: __('Total Reject'), tip: __('Click to see where they dropped out.') }
		};
		const defs = [
			{ k: 'registrations', view: 'all', tone: 'info', label: __('Total Applicants'), v: regs,
				share: regs ? 100 : null, share_of: of_reg, sub: __('= the six cards added up'),
				units: this.headline_units(f => f.registrations),
				desc: __('Every registration whose application date is in the selected range, after all the filters above. New + Select + Reject + In Process + Offer Process + Joined split exactly these applicants — each one is counted in one card only, so they add up to this number (100%). Click to show all cards.') }
		];
		order.forEach((k, i) => {
			const g = groups[k];
			if (!g) return;
			const m = META[k];
			const iv = k === 'process' ? this.iv_top_def() : null;
			const iv_on = iv && iv.v !== null && iv.v !== undefined;
			defs.push({ k: 'tally:' + k, view: m.view, tone: m.tone, label: m.label, v: g.value,
				share: regs ? shares[i] : null, share_of: of_reg,
				// In Process carries the interview numbers (no separate Interviews card).
				sub: iv_on ? __('{0} interviews · {1} no feedback yet', [this.n(iv.v), this.n(this.sum('pending'))]) : __(g.hint),
				units: (g.by_unit || []).map(u => ({ program: u.program, unit: u.unit, value: u.value })),
				desc: `${__(g.desc)} ${m.tip}` + (iv_on ? '\n\n' + __('Interviews: {0} scheduled for these applicants (cancelled left out); {1} already held with no feedback form yet. Click to see the rounds, today / next 7 days, feedback and the table per unit.', [this.n(iv.v), this.n(this.sum('pending'))]) : '') + (k === 'reject' && where.length
					? '\n\n' + __('Where they dropped out') + ':\n' + where.map(w => `${w.label}: ${this.n(w.n)} (${this.pct(w.n, rej)}%)`).join('\n') : '') });
		});
		return defs;
	}

	// Shares in % (one decimal) that add up to exactly 100.0: floor every share,
	// then give the leftover tenths to the largest remainders.
	tally_shares(values, total) {
		if (!total) return values.map(() => 0);
		const raw = values.map(v => (v * 1000) / total);
		const fl = raw.map(Math.floor);
		let left = 1000 - fl.reduce((a, b) => a + b, 0);
		raw.map((r, i) => [r - fl[i], i]).sort((a, b) => b[0] - a[0]).forEach(([, i]) => { if (left > 0 && values[i]) { fl[i]++; left--; } });
		return fl.map(x => (x / 10).toFixed(1));   // "6.0", "72.4" — same look on every card
	}

	// Rejected applicants grouped by the step they dropped out at, from the
	// status counts already loaded (same scope + filters as the cards).
	reject_breakdown() {
		const phase = (s) => {
			const x = String(s || '').toLowerCase();
			if (/no.?show/.test(x)) return __('No show');
			if (/\bcv\b|application reject/.test(x)) return __('CV');
			if (/test/.test(x)) return __('Test');
			if (/offer|join|addendum/.test(x)) return __('Offer / joining');
			if (/round|r\d|recruiter|leader|calibration|fitment|interview|document/.test(x)) return __('Interview');
			return __('Other');
		};
		const out = {};
		(this.data.status_rows || []).filter(r => r.stage === 'Not selected').forEach(r => {
			const p = phase(r.status);
			out[p] = (out[p] || 0) + r.count;
		});
		return Object.entries(out).map(([label, n]) => ({ label, n })).sort((a, b) => b.n - a.n);
	}

	unit_of(program) {
		const u = (this.data.units_in_scope || []).find(x => x.program === program);
		return u ? u.unit : program;
	}

	headline_units(fn) {
		return (this.data.funnel || []).map(f => ({ program: f.program, unit: this.unit_of(f.program), value: fn(f) }))
			.filter(u => u.value !== null && u.value !== undefined);
	}

	info_html(text) {
		return text ? `<span class="pod-info" tabindex="0" role="note" aria-label="${this.esc(text)}" data-tip="${this.esc(text)}">i</span>` : '';
	}

	// ── animation helpers ─────────────────────────────────────────────────
	// A number that counts up from 0 when the cards appear (the final value
	// is already in the markup, so it is correct even without animation).
	count_html(v) {
		const zero = v !== null && v !== undefined && Number(v) === 0;
		return `<span class="pod-count ${zero ? 'is-zero' : ''}" data-v="${v === null || v === undefined ? '' : Number(v)}">${this.n(v)}</span>`;
	}

	count_up($scope) {
		if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
		const els = $scope.find('.pod-count').toArray().filter(el => el.dataset.v !== '' && +el.dataset.v > 0);
		if (!els.length) return;
		const t0 = performance.now(), dur = 700;
		const ease = (t) => 1 - Math.pow(1 - t, 3);
		const step = (now) => {
			const t = Math.min(1, (now - t0) / dur);
			els.forEach(el => { el.textContent = this.n(Math.round(+el.dataset.v * ease(t))); });
			if (t < 1) requestAnimationFrame(step);
		};
		requestAnimationFrame(step);
	}

	// A card shows only its name, the count and the percentage. What the %
	// is "of", the unit split and the extra notes live in the (i) and in the
	// popup (which opens with one card per unit).
	card_html(d, i, active = this.view) {
		const col = POD_TONES[d.tone] || POD_TONES.neutral;
		// `always`: clickable even at 0 (Headcount Plan — the view is where a plan gets created).
		const click = d.v || d.always ? 'is-click' : '';
		const has_share = d.share !== null && d.share !== undefined;
		const desc = [d.desc, has_share && d.share_of ? `${d.share}% = ${d.share_of}` : '', d.hint ? `${d.hint}` : '']
			.filter(Boolean).join('\n\n');
		return `
			<div class="pod-kpi ${click} ${d.aside ? 'is-aside' : ''} ${d.view && d.view === active ? 'is-on' : ''}" style="--c:${col};--i:${i}" data-i="${i}" data-k="${this.esc(d.k)}" data-l="${this.esc(d.label)}"
				${d.v || d.always ? `role="button" tabindex="0"${d.view ? ` aria-pressed="${d.view === active}"` : ''}` : ''}>
				<div class="pod-kpi-top">
					<span class="pod-kpi-label">${d.tone !== 'info' ? `<i class="pod-dot" style="--c:${col}"></i>` : ''}${this.esc(d.label)}</span>
					${this.info_html(desc)}
				</div>
				<div class="pod-kpi-value">${this.count_html(d.v)}${has_share
					? `<span class="pod-share" title="${this.esc(d.share_of || '')}">${d.share}%</span>` : ''}</div>
				<div class="pod-kpi-sub">${this.esc(d.sub || (d.k === 'registrations' ? __('in the selected period') : (d.share_of || '')))}</div>
			</div>`;
	}

	bind_click($els, open) {
		const own = (e) => $(e.target).closest('.pod-info, .pod-u').length;
		$els.on('click', (e) => { if (!own(e)) open(e.currentTarget); })
			.on('keydown', (e) => {
				if ((e.key === 'Enter' || e.key === ' ') && !own(e)) { e.preventDefault(); open(e.currentTarget); }
			});
	}

	// 6th top card (2026-11-25): Interviews & Feedback. The number counts interviews
	// (not people), so it has no "% of registrations"; the line under it gives the
	// feedback still pending. Clicking it shows the interview + feedback cards and
	// a per-unit table of interviews, upcoming, cancelled, feedback and pending.
	iv_top_def() {
		const f = this.data.funnel || [];
		const sum = (k) => f.reduce((a, r) => a + (r[k] || 0), 0);
		const has = f.some(r => r.interviews !== null && r.interviews !== undefined);
		const pending = sum('pending');
		return { k: 'interviews', view: 'interviews', tone: 'info', label: __('Interviews & Feedback'),
			v: has ? sum('interviews') : null, share: null,
			sub: has ? __('{0} with no feedback form yet', [this.n(pending)]) : __('not tracked for these units'),
			units: f.filter(r => r.interviews !== null && r.interviews !== undefined)
				.map(r => ({ program: r.program, unit: this.unit_of(r.program), value: r.interviews })),
			desc: __('Interviews scheduled for applicants in the selected period (cancelled ones left out), from the Interview Schedules. "No feedback form yet" = interviews already held with no feedback form submitted after them (different from the Feedback Pending card, which goes by Application Status). Click to see the interview rounds, today / next 7 days, feedback, and a table per unit.') };
	}

	iv_units_html() {
		const f = (this.data.funnel || []).filter(r => r.interviews !== null && r.interviews !== undefined);
		if (!f.length) return '';
		const cols = [['interviews', 'interviews', __('Interviews')], ['interviewed', 'interviews', __('People interviewed')],
			['upcoming', 'upcoming', __('Upcoming (7 days)')], ['cancelled', 'cancelled', __('Cancelled')],
			['feedback', 'feedback', __('Feedback forms')], ['pending', 'pending', __('No feedback form yet')]];
		const cell = (r, [k, kind, label]) => {
			const v = r[k];
			if (v === null || v === undefined) return '<td class="is-num"><span class="pod-muted">—</span></td>';
			return `<td class="is-num">${v ? `<a class="pod-num pod-iv-num ${k === 'pending' ? 'is-red' : ''}" data-kind="${kind}" data-prog="${this.esc(r.program)}"
				data-l="${this.esc(`${label} · ${this.unit_of(r.program)}`)}">${this.n(v)}</a>` : '<span class="pod-zero">0</span>'}</td>`;
		};
		const tot = (k) => f.reduce((a, r) => a + (r[k] || 0), 0);
		return `<section class="pod-bgroup">
			<div class="pod-group-title">${__('Interviews & feedback by unit')}</div>
			<div class="pod-rej-table-wrap"><table class="pod-table pod-rej-table">
				<thead><tr><th>${__('Unit')}</th>${cols.map(c => `<th class="is-num">${this.esc(c[2])}</th>`).join('')}</tr></thead>
				<tbody>${f.map(r => `<tr><td><b>${this.esc(this.unit_of(r.program))}</b></td>${cols.map(c => cell(r, c)).join('')}</tr>`).join('')}</tbody>
				<tfoot><tr><td>${__('All units')}</td>${cols.map(([k]) => `<td class="is-num">${this.n(tot(k))}</td>`).join('')}</tr></tfoot>
			</table></div>
			<div class="pod-view-hint">${__('Interviews and Upcoming count interview slots; People interviewed counts applicants. No feedback form yet = interviews already held with no feedback form submitted after them — the Feedback Pending card above goes by Application Status instead.')}</div>
		</section>`;
	}

	// ── Headcount tab (2026-11-26; server: headcount.py) ────────────────────
	// Department-wise Headcount Plans for one financial year, next to the
	// offers / declines / joining so far. Own filters (year, units,
	// departments) — the page filters don't apply here. Layout: filters →
	// six cards → "Plan vs joined" chart + "Biggest gaps" → the unit /
	// department table. Every count opens its applicant list.
	render_hc_tab() {
		const $t = this.$root.find('#pod-hc-tab');
		if (!this.hc_ms) {
			$t.html(`
				<div class="pod-hc-filters">
					<div class="pod-topbar">
						<div class="pod-hc-title">${__('Headcount plan')}
							<span class="pod-muted" id="pod-hc-period"></span></div>
						<div class="pod-topbar-right">
							<span class="pod-muted" id="pod-hc-updated"></span>
							<button class="btn btn-default btn-xs" id="pod-hc-plans">${__('All plans')}</button>
							<button class="btn btn-default btn-xs" id="pod-hc-new" hidden>+ ${__('New plan')}</button>
							<button class="btn btn-default btn-xs" id="pod-hc-refresh" title="${__('Fetch fresh numbers')}">⟳ ${__('Refresh')}</button>
						</div>
					</div>
					<div class="pod-filter-row">
						<div class="pod-f"><label>${__('Financial year')}</label><select class="pod-hc-fy" id="pod-hc-fy"></select></div>
						<div class="pod-f"><label>${__('Units')}</label><div class="pod-ms" id="pod-hc-ms-units" data-placeholder="${__('All units')}"></div></div>
						<div class="pod-f"><label>${__('Departments')}</label><div class="pod-ms" id="pod-hc-ms-depts" data-placeholder="${__('All departments')}"></div></div>
						<div class="pod-f pod-f-btns">
							<button class="btn btn-primary btn-sm" id="pod-hc-apply">${__('Apply')}</button>
							<button class="btn btn-default btn-sm" id="pod-hc-reset">${__('Reset')}</button>
						</div>
					</div>
				</div>
				<div id="pod-hc-body"><div class="pod-empty">${__('Loading the headcount plan…')}</div></div>`);
			this.hc_ms = {
				units: this.make_multiselect($t.find('#pod-hc-ms-units'), { on_change: () => this.hc_cascade() }),
				depts: this.make_multiselect($t.find('#pod-hc-ms-depts'))
			};
			this.hc_state = { fy: (this.data.headcount || {}).fy || '', units: [], depts: [] };
			this.hc_view = 'all';
			this.hc_closed = new Set();
			const apply = () => {
				this.hc_state.units = this.hc_ms.units.val();
				this.hc_state.depts = this.hc_ms.depts.val();
				this.load_hc();
			};
			$t.find('#pod-hc-apply').on('click', apply);
			// A single value: one pick means the user is done choosing, so the year applies at once.
			$t.find('#pod-hc-fy').on('change', (e) => { this.hc_state.fy = e.currentTarget.value; this.hc_cmp_fy = null; apply(); });
			$t.find('#pod-hc-reset').on('click', () => {
				this.hc_ms.units.clear(); this.hc_ms.depts.clear();
				this.hc_state = { fy: (this.data.headcount || {}).fy || '', units: [], depts: [] };
				this.hc_view = 'all';
				this.hc_cmp_fy = null;
				this.load_hc();
			});
			$t.find('#pod-hc-refresh').on('click', () => this.load_hc(true));
			$t.find('#pod-hc-plans').on('click', () => frappe.set_route('List', 'Headcount Plan', { financial_year: this.hc_state.fy }));
			$t.find('#pod-hc-new').on('click', () => frappe.new_doc('Headcount Plan', { financial_year: this.hc_state.fy }));
		}
		const refresh = !!this.hc_refresh;
		this.hc_refresh = false;
		this.load_hc(refresh);
	}

	// Department options follow the chosen units (pruning only — departments stay pickable on their own).
	hc_cascade() {
		const h = this.hc;
		if (!h) return;
		const units = this.hc_ms.units.val();
		const opts = (h.options.depts || []).filter(([, u]) => !units.length || units.includes(u))
			.map(([d, u]) => ({ value: d, label: units.length === 1 ? d : `${d} · ${u}` }));
		const keep = this.hc_ms.depts.val().filter(v => opts.some(o => o.value === v));
		this.hc_ms.depts.setOptions(opts);
		this.hc_ms.depts.setVal(keep);
	}

	load_hc(refresh = false) {
		const $t = this.$root.find('#pod-hc-tab');
		const s = this.hc_state;
		this.hc_dirty = false;
		// Only the latest request draws (a voice command can start a second load right after the first).
		const req = this.hc_req = (this.hc_req || 0) + 1;
		$t.find('#pod-hc-apply').prop('disabled', true).text(__('Loading…'));
		$t.addClass('pod-loading');
		frappe.call({
			method: POD_HC_API + 'get_headcount',
			args: { fy: s.fy, units: JSON.stringify(s.units || []), depts: JSON.stringify(s.depts || []), refresh: refresh ? 1 : 0 },
			callback: (r) => {
				const h = r.message;
				if (!h || req !== this.hc_req) return;
				// No creating Headcount Plans from the dashboard (2026-12-01): hides "+ New plan",
				// every "+ Create" / "+ Create plan" link and "+ Create a FY … plan".
				h.can_create = false;
				this.hc = h;
				s.fy = h.fy;
				$t.find('#pod-hc-fy').html(h.years.map(y => `<option value="${this.esc(y)}" ${y === h.fy ? 'selected' : ''}>${this.esc(y)}</option>`).join(''));
				$t.find('#pod-hc-period').text(`${this.fmt_date(h.from_date)} – ${this.fmt_date(h.to_date)}`);
				$t.find('#pod-hc-updated').text(`${__('Updated')} ${String(h.generated_at || '').slice(11, 16)}`);
				$t.find('#pod-hc-new').prop('hidden', !h.can_create);
				this.hc_ms.units.setOptions(h.options.units || []);
				this.hc_ms.units.setVal(h.filters.units);
				this.hc_cascade();
				this.hc_ms.depts.setVal(h.filters.depts.filter(d => (h.options.depts || []).some(([x]) => x === d)));
				this.draw_hc();
				this.load_hc_cmp(refresh);
			},
			error: () => { if (req === this.hc_req) $t.find('#pod-hc-body').html(`<div class="pod-empty">${__('Could not load the headcount plan.')}</div>`); },
			always: () => {
				if (req !== this.hc_req) return;
				$t.find('#pod-hc-apply').prop('disabled', false).text(__('Apply'));
				$t.removeClass('pod-loading');
			}
		});
	}

	draw_hc() {
		const h = this.hc;
		const t = h.total;
		const $b = this.$root.find('#pod-hc-body');
		const share = (a, b) => (b ? this.pct(a || 0, b) : null);
		const plan_only = t.plan_only_units.length
			? __('{0} show the plan only — their applicants are not on this dashboard yet.', [t.plan_only_units.join(', ')]) : '';
		const vs_plan = __('of the plan (units with applicant data)');
		const cards = [
			{ k: 'hc:plan', tone: 'info', label: __('Planned'), v: t.hc, share: null, always: true,
				sub: __('{0} departments · {1} of {2} units planned', [this.n(t.depts), t.units_planned, h.units.length]),
				desc: __('Sum of the Headcount Plan rows for {0}, for the units and departments chosen above.', [h.fy])
					+ (t.units_no_plan.length ? '\n\n' + __('No plan yet: {0}', [t.units_no_plan.join(', ')]) : '') },
			{ k: 'hc:offers', tone: 'info', label: __('Offers YTD'), v: t.offers, share: share(t.offers, t.hc_tracked), share_of: vs_plan,
				sub: __('reached the offer stage'),
				desc: __('Applicants with an application date in {0} who reached the offer stage (offer sent, accepted, declined, onboarding or joined). Click to see them.', [h.fy]) + (plan_only ? '\n\n' + plan_only : '') },
			{ k: 'hc:joined', tone: 'good', label: __('Joined YTD'), v: t.joined, share: share(t.joined, t.hc_tracked), share_of: vs_plan,
				sub: __('of the plan filled'),
				desc: __('Applicants with an application date in {0} whose status is Joined (or the ERP ID stage). Click to see them.', [h.fy]) + (plan_only ? '\n\n' + plan_only : '') },
			{ k: 'hc:declines', tone: 'bad', label: __('Declines YTD'), v: t.declines, share: share(t.declines, t.offers), share_of: __('of offers'),
				sub: __('offer declined or did not join'),
				desc: __('Applicants with an application date in {0} who declined the offer or did not join. The % is of Offers YTD. Click to see them.', [h.fy]) },
			{ k: 'hc:open', view: 'behind', tone: 'action', label: __('Open positions'), v: t.open, share: share(t.open, t.hc_tracked), share_of: vs_plan,
				sub: __('still to fill (plan − joined)'), always: true,
				desc: __('For every department: planned headcount minus joined, never below 0 — so a department that joined more than planned does not hide the gap of another. Units without applicant data are left out. Click to list the departments that are behind.') },
			{ k: 'hc:not_started', view: 'not_started', tone: 'action', label: __('Not started'), v: t.not_started, share: null, always: true,
				sub: __('departments planned, no offer yet'),
				desc: __('Departments with a planned headcount above 0 and no offer yet this year. Click to list them.') }
		];
		const views = { all: __('All departments'), not_started: __('Not started'), behind: __('Behind plan'), done: __('Filled / over plan') };
		let guide_closed = false;
		try { guide_closed = localStorage.getItem('pod_hc_guide') === 'closed'; } catch (e) { /* storage blocked */ }
		const step = (n, title, text) => `<div class="pod-hc-step"><span class="pod-hc-step-n">${n}</span><div><b>${title}</b><p>${text}</p></div></div>`;
		const tag = (label, tone, text) => `<li><span class="pod-pill" style="--c:${POD_TONES[tone]}">${label}</span>${text}</li>`;
		// "Applicants by department" comes first on the tab (user, 2026-11-26).
		$b.html(`
			<section class="pod-panel" id="pod-hc-apps-panel">
				<div class="pod-panel-head">
					<div>
						<div class="pod-panel-title">${__('Applicants by department')}
							${this.info_html(__('For each department: its planned headcount, how many applied this year (Total Applicants), and where those applicants are now (New, Select, Reject, In Process — same rules as the top cards of the Dashboard tab), then Offer Accepted, Offer Declined and Total Joined. Applicants in the offer process (documents → onboarding) have no column of their own. Pending = HC Plan − Total Joined for each department (never below 0): how many are still to be hired. Click any blue number to see the applicants.'))}</div>
						<div class="pod-hc-apps-sub">${__('FY {0} · applications {1} – {2} · status as of today', [this.esc(h.fy), this.fmt_date(h.from_date), this.fmt_date(h.to_date)])}</div>
					</div>
					<div class="pod-hc-tools">
						<button class="btn btn-xs btn-default" id="pod-hc-apps-expand">${this.hc_closed.size ? __('Expand all') : __('Collapse all')}</button>
						<button class="btn btn-xs btn-default" id="pod-hc-apps-xlsx" title="${this.esc(__('This table as an Excel sheet (same year, units and departments)'))}">⬇ ${__('Download Excel')}</button>
					</div>
				</div>
				<div class="pod-hc-sum" id="pod-hc-apps-sum"></div>
				<div class="pod-hc-table-wrap" id="pod-hc-apps"></div>
			</section>
			<section class="pod-panel" id="pod-hc-cmp-panel">
				<div class="pod-panel-head">
					<div>
						<div class="pod-panel-title">${__('This year vs last year')}
							${this.info_html(__('The same numbers as "Applicants by department" for two financial years side by side: HC Plan, Total Applicants, Offer Accepted, Offer Declined, Total Joined and Pending, with the change. Each year counts applicants whose application date is in that year, by their status today. Both years place applicants under departments by the same rule, so every line compares like with like. A year with no Headcount Plan shows — for HC Plan and Pending. Pick any other year in "Compare with". Click a blue number to see the applicants.'))}</div>
						<div class="pod-hc-apps-sub" id="pod-hc-cmp-sub"></div>
					</div>
					<div class="pod-hc-tools">
						<label class="pod-hc-cmp-pick">${__('Compare FY {0} with', [this.esc(h.fy)])}
							<select class="pod-hc-fy" id="pod-hc-cmp-fy"></select></label>
						<button class="btn btn-xs btn-default" id="pod-hc-cmp-expand">${this.hc_closed.size ? __('Expand all') : __('Collapse all')}</button>
						<button class="btn btn-xs btn-default" id="pod-hc-cmp-xlsx" title="${this.esc(__('This comparison as an Excel sheet (same years, units and departments)'))}">⬇ ${__('Download Excel')}</button>
					</div>
				</div>
				<div class="pod-hc-sum pod-hc-cmp-sum" id="pod-hc-cmp-sum"></div>
				<div class="pod-hc-cmp-note" id="pod-hc-cmp-note" hidden></div>
				<div class="pod-hc-table-wrap" id="pod-hc-cmp"><div class="pod-empty">${__('Loading last year…')}</div></div>
			</section>
			<section class="pod-hc-guide ${guide_closed ? 'is-closed' : ''}">
				<div class="pod-hc-guide-head">
					<span class="pod-hc-guide-title">${__('How to read this page')}</span>
					<span class="pod-muted pod-hc-guide-sum">${__('Plan {0} → offers → joined → what is still open', [this.esc(h.fy)])}</span>
					<button class="btn btn-xs btn-default pod-hc-guide-toggle">${guide_closed ? __('Show') : __('Hide')}</button>
				</div>
				<div class="pod-hc-guide-body">
					${step(1, __('Planned'), __('The number each unit plans to hire this year, typed per department in the <b>Headcount Plan</b> form. Change it with <b>Edit plan</b> in the table.'))}
					${step(2, __('Offers · Joined · Declines (YTD)'), __('Applicants whose application date falls in {0} – {1}, by their status today. Offers = reached the offer stage; Joined = joined; Declines = declined the offer or did not join.', [this.fmt_date(h.from_date), this.fmt_date(h.to_date)]))}
					${step(3, __('Open · % Filled'), __('Open = planned − joined for each department (never below 0), so one department joining extra does not hide another one\'s gap. % Filled = joined ÷ planned.'))}
					<div class="pod-hc-step"><span class="pod-hc-step-n">4</span><div><b>${__('Status of each department')}</b>
						<ul class="pod-hc-tags">
							${tag(__('Not started'), 'action', __('planned, no offer yet'))}
							${tag(__('In progress'), 'info', __('offers made, not filled'))}
							${tag(__('Filled'), 'good', __('joined = planned'))}
							${tag(__('Over plan'), 'bad', __('more joined than planned'))}
							${tag(__('Plan only'), 'neutral', __('this unit\'s applicants are not on this dashboard yet'))}
						</ul></div></div>
				</div>
				<div class="pod-hc-guide-foot">${__('Click any blue number to see the applicants behind it (sortable, CSV download). Roles come from Job Openings: a new role appears under its department automatically.')}</div>
			</section>
			<div class="pod-headline is-six pod-hc-cards">${cards.map((d, i) => this.card_html(d, i, this.hc_view)).join('')}</div>
			<div class="pod-hc-grid">
				<section class="pod-panel">
					<div class="pod-panel-head"><div>
						<div class="pod-panel-title">${h.units.length === 1 ? __('Plan vs joined by department') : __('Plan vs joined by unit')}
							${this.info_html(__('The light bar is the planned headcount; the dark bar is how many joined. A dark bar longer than the light one = more joined than planned. Click a unit to narrow the tab to it; click a department to see who joined.'))}</div>
					</div>
					<div class="pod-hc-legend"><span><i class="pod-hc-sw is-plan"></i>${__('Planned')}</span><span><i class="pod-hc-sw is-join"></i>${__('Joined')}</span></div></div>
					<div class="pod-hc-chart" id="pod-hc-chart"></div>
				</section>
				<section class="pod-panel">
					<div class="pod-panel-head"><div>
						<div class="pod-panel-title">${__('Biggest gaps')}
							${this.info_html(__('Departments with the most positions still open (planned − joined), largest first. Click one to find it in the table below.'))}</div>
					</div></div>
					<div class="pod-hc-gaps" id="pod-hc-gaps"></div>
				</section>
			</div>
			<section class="pod-panel" id="pod-hc-table-panel">
				<div class="pod-panel-head">
					<div class="pod-panel-title">${__('Plan by unit and department')}</div>
					<div class="pod-hc-tools">
						<div class="pod-hc-seg" role="group">${Object.entries(views).map(([k, l]) =>
							`<button class="${this.hc_view === k ? 'is-on' : ''}" data-v="${k}">${l}</button>`).join('')}</div>
						<button class="btn btn-xs btn-default" id="pod-hc-expand">${this.hc_closed.size ? __('Expand all') : __('Collapse all')}</button>
						<button class="btn btn-xs btn-default" id="pod-hc-xlsx" title="${this.esc(__('This table as an Excel sheet (same year, units and departments)'))}">⬇ ${__('Download Excel')}</button>
					</div>
				</div>
				<div class="pod-hc-table-wrap" id="pod-hc-table"></div>
			</section>
			<div class="pod-view-hint">${__('Offers / Declines / Joined count applicants whose application date is between {0} and {1}, by the Application Status they have now. Each applicant counts under the department on their registration; when that is empty, under the plan\'s only department, or the department their role is used under on Job Openings. Applicants whose department is not in the plan show as "Not in the plan".',
				[this.fmt_date(h.from_date), this.fmt_date(h.to_date)])}</div>`);
		$b.find('.pod-hc-guide-toggle').on('click', (e) => {
			const $g = $b.find('.pod-hc-guide').toggleClass('is-closed');
			const closed = $g.hasClass('is-closed');
			$(e.currentTarget).text(closed ? __('Show') : __('Hide'));
			try { localStorage.setItem('pod_hc_guide', closed ? 'closed' : 'open'); } catch (err) { /* storage blocked */ }
		});
		this.draw_hc_chart();
		this.draw_hc_gaps();
		this.draw_hc_table();
		const $cards = $b.find('.pod-hc-cards');
		this.bind_click($cards.find('.pod-kpi.is-click'), (el) => {
			const d = cards[+$(el).data('i')];
			const m = d.k.slice(3);
			if (['offers', 'joined', 'declines'].includes(m)) { this.hc_drill(m, 'all'); return; }
			this.hc_view = d.view && d.view !== this.hc_view ? d.view : 'all';
			$cards.find('.pod-kpi').each((i, k) => $(k).toggleClass('is-on', cards[i].view === this.hc_view));
			$b.find('.pod-hc-seg button').each((_, x) => $(x).toggleClass('is-on', $(x).data('v') === this.hc_view));
			this.draw_hc_table();
			if (this.hc_view !== 'all') $b.find('#pod-hc-table-panel')[0].scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
		$b.find('.pod-hc-seg button').on('click', (e) => {
			this.hc_view = String($(e.currentTarget).data('v'));
			$b.find('.pod-hc-seg button').each((_, x) => $(x).toggleClass('is-on', $(x).data('v') === this.hc_view));
			$cards.find('.pod-kpi').each((i, k) => $(k).toggleClass('is-on', !!cards[i].view && cards[i].view === this.hc_view));
			this.draw_hc_table();
		});
		// Excel in the team's "Summary of <year>" layout — built on the server with the same
		// filters and permission scope as this table (headcount.download_headcount_xlsx).
		const xlsx = (sheet) => {
			const q = new URLSearchParams({ fy: h.fy, units: JSON.stringify(h.filters.units || []), depts: JSON.stringify(h.filters.depts || []), sheet });
			window.open(`/api/method/${POD_HC_API}download_headcount_xlsx?${q.toString()}`, '_blank', 'noopener');
		};
		$b.find('#pod-hc-xlsx').on('click', () => xlsx('summary'));
		$b.find('#pod-hc-apps-xlsx').on('click', () => xlsx('applicants'));
		this.draw_hc_apps();
		// All three tables share one open / closed state, so their buttons stay in step.
		$b.find('#pod-hc-expand, #pod-hc-apps-expand, #pod-hc-cmp-expand').on('click', () => {
			if (this.hc_closed.size) this.hc_closed.clear();
			else h.units.forEach(u => this.hc_closed.add(u.unit));
			this.hc_redraw();
		});
		// "This year vs last year": another year reloads only this panel.
		$b.find('#pod-hc-cmp-fy').on('change', (e) => { this.hc_cmp_fy = e.currentTarget.value; this.load_hc_cmp(); });
		$b.find('#pod-hc-cmp-xlsx').on('click', () => {
			const c = this.hc_cmp;
			if (!c) return;
			const q = new URLSearchParams({ fy: c.fy, cmp_fy: c.cmp_fy, units: JSON.stringify(c.filters.units || []), depts: JSON.stringify(c.filters.depts || []) });
			window.open(`/api/method/${POD_HC_API}download_headcount_compare_xlsx?${q.toString()}`, '_blank', 'noopener');
		});
		this.count_up($cards);
	}

	// Every table's Expand / Collapse button shows the same label (one shared state).
	hc_sync_expand() {
		this.$root.find('#pod-hc-expand, #pod-hc-apps-expand, #pod-hc-cmp-expand').text(this.hc_closed.size ? __('Expand all') : __('Collapse all'));
	}

	// A unit opened / closed in one table: redraw all three.
	hc_redraw() {
		this.hc_sync_expand();
		this.draw_hc_table();
		this.draw_hc_apps();
		this.draw_hc_cmp();
	}

	// ── This year vs last year (2026-12-01; server: headcount.get_headcount_compare) ──
	// Loaded after the rest of the tab (one more scan per unit), with the tab's own filters.
	load_hc_cmp(refresh = false) {
		const h = this.hc;
		const $p = this.$root.find('#pod-hc-cmp-panel');
		if (!h || !$p.length) return;
		const req = this.hc_cmp_req = (this.hc_cmp_req || 0) + 1;
		$p.addClass('pod-loading');
		frappe.call({
			method: POD_HC_API + 'get_headcount_compare',
			args: { fy: h.fy, cmp_fy: this.hc_cmp_fy || '', units: JSON.stringify(h.filters.units || []),
				depts: JSON.stringify(h.filters.depts || []), refresh: refresh ? 1 : 0 },
			callback: (r) => {
				if (req !== this.hc_cmp_req || !r.message) return;
				this.hc_cmp = r.message;
				this.draw_hc_cmp();
			},
			error: () => { if (req === this.hc_cmp_req) $p.find('#pod-hc-cmp').html(`<div class="pod-empty">${__('Could not load the comparison.')}</div>`); },
			always: () => { if (req === this.hc_cmp_req) $p.removeClass('pod-loading'); }
		});
	}

	draw_hc_cmp() {
		const c = this.hc_cmp;
		const h = this.hc;
		const $p = this.$root.find('#pod-hc-cmp-panel');
		if (!c || !h || !$p.length || c.fy !== h.fy) return;
		// Older year on the left; Change = newer − older (also when the other year is later).
		const [A, B] = c.cmp_fy < c.fy ? ['prev', 'cur'] : ['cur', 'prev'];
		const T = c.total;
		const fa = T[A].fy, fb = T[B].fy;
		const COUNT = ['applicants', 'o_accepted', 'o_declined', 't_joined'];
		const is_count = (k) => COUNT.includes(k);
		$p.find('#pod-hc-cmp-fy').html(c.years.filter(y => y !== c.fy)
			.map(y => `<option value="${this.esc(y)}" ${y === c.cmp_fy ? 'selected' : ''}>${this.esc(y)}${y === this.hc_prev_fy(c.fy) ? ` (${__('last year')})` : ''}</option>`).join(''));
		$p.find('#pod-hc-cmp-sub').text(__('FY {0} ({1} – {2}) vs FY {3} ({4} – {5}) · applications by application date in each year · status as of today',
			[fa, this.fmt_date(T[A].from_date), this.fmt_date(T[A].to_date), fb, this.fmt_date(T[B].from_date), this.fmt_date(T[B].to_date)]));

		// Change cell: arrow, amount, % of the older year. Green / red only where one way is clearly better.
		const delta = (a, b, better) => {
			if (a === null || a === undefined || b === null || b === undefined) return '<span class="pod-muted">—</span>';
			const d = b - a;
			if (!d) return '<span class="pod-hc-chg is-flat">0</span>';
			const pct = a ? Math.round((Math.abs(d) / a) * 1000) / 10 : null;
			const tone = !better ? '' : ((d > 0) === (better === 'up') ? ' is-good' : ' is-bad');
			const tip = __('FY {0}: {1} → FY {2}: {3}', [fa, this.n(a), fb, this.n(b)]);
			return `<span class="pod-hc-chg${tone}" title="${this.esc(tip)}">${d > 0 ? '▲' : '▼'} ${d > 0 ? '+' : '−'}${this.n(Math.abs(d))}${pct !== null ? `<small>${d > 0 ? '+' : '−'}${pct}%</small>` : ''}</span>`;
		};
		const val = (v) => (v === null || v === undefined ? '—' : this.n(v));

		// Summary strip: the newer year big, the older year and the change under it.
		$p.find('#pod-hc-cmp-sum').html(c.cols.map(col => {
			const a = T[A][col.key], b = T[B][col.key];
			return `<div class="pod-hc-sum-i pod-hc-cmp-i${col.key === 'pending' ? ' is-pend' : ''}" title="${this.esc(__(col.desc))}">
				<span>${this.esc(__(col.label))}</span>
				<b>${val(b)}<em>FY ${this.esc(fb)}</em></b>
				<div class="pod-hc-cmp-line"><span class="pod-muted">FY ${this.esc(fa)}: ${val(a)}</span>${a === null || a === undefined || b === null || b === undefined ? '' : delta(a, b, col.better)}</div>
			</div>`;
		}).join(''));

		// Years without a plan: say so once (and offer to create it when that year can have one).
		const notes = [A, B].filter(s => T[s].units_no_plan.length).map(s => {
			const y = T[s].fy, list = T[s].units_no_plan;
			const can = h.can_create && (h.years || []).includes(y);
			return `<div>${list.length === c.n_units
				? __('No unit has a Headcount Plan for FY {0} yet, so HC Plan and Pending show — for that year.', [this.esc(y)])
				: __('No Headcount Plan for FY {0}: {1}. HC Plan and Pending show — for them in that year.', [this.esc(y), this.esc(list.join(', '))])}${can ? ` <a class="pod-hc-cmp-new" data-fy="${this.esc(y)}">+ ${__('Create a FY {0} plan', [this.esc(y)])}</a>` : ''}</div>`;
		});
		$p.find('#pod-hc-cmp-note').html(notes.join('')).prop('hidden', !notes.length);

		const span = c.cols.filter(col => is_count(col.key)).length * 3;
		// "+ Create" only on the unit line (a plan is one per unit and year).
		const plan_cell = (u, s, v, is_unit) => {
			if (v === null || v === undefined) {
				const y = T[s].fy;
				return is_unit && !u.plan[s] && h.can_create && (h.years || []).includes(y)
					? `<td class="is-num pod-hc-plan"><a class="pod-hc-planlink is-new" data-new="${this.esc(u.unit)}" data-fy="${this.esc(y)}" title="${this.esc(__('Create the {0} Headcount Plan for {1}', [u.unit, y]))}">+ ${__('Create')}</a></td>`
					: '<td class="is-num pod-hc-plan"><span class="pod-muted">—</span></td>';
			}
			return u && u.plan[s]
				? `<td class="is-num pod-hc-plan"><a class="pod-hc-planlink${v ? '' : ' is-zero'}" data-plan="${this.esc(u.plan[s])}" title="${this.esc(__('Open Headcount Plan {0}', [u.plan[s]]))}">${this.n(v)}</a></td>`
				: `<td class="is-num pod-hc-plan">${v ? this.n(v) : '<span class="pod-zero">0</span>'}</td>`;
		};
		const count_cell = (o, s, k, at) => {
			const v = o[s][k] || 0;
			return `<td class="is-num">${v && at ? `<a class="pod-num pod-hc-cnum" ${at} data-m="${k}" data-s="${s}">${this.n(v)}</a>` : (v ? this.n(v) : '<span class="pod-zero">0</span>')}</td>`;
		};
		const pend_cell = (o, s) => {
			const v = o[s].pending;
			return `<td class="is-num pod-hc-pendcell">${v === null || v === undefined ? '<span class="pod-muted">—</span>' : (v ? `<b class="pod-hc-pend">${this.n(v)}</b>` : '<span class="pod-zero">0</span>')}</td>`;
		};
		// One line: for every column group FY older | FY newer | Change.
		const cells = (o, u, tracked, at, has_hc = true) => c.cols.map((col, i) => {
			const k = col.key;
			// One merged, muted cell instead of a row of zeros / dashes (as in "Applicants by department").
			if (is_count(k) && !tracked) return i === 1 ? `<td class="pod-hc-note pod-hc-cmp-g" colspan="${span}">${__('Plan only — this unit\'s applicants are not on the dashboard yet')}</td>` : '';
			if (is_count(k) && !o[A].applicants && !o[B].applicants) return i === 1 ? `<td class="pod-hc-note pod-hc-cmp-g" colspan="${span}">${__('No applicants in FY {0} or FY {1}', [this.esc(fa), this.esc(fb)])}</td>` : '';
			const g = i ? ' pod-hc-cmp-g' : '';
			let a, b;
			if (k === 'hc') {
				if (!has_hc) return `<td class="is-num pod-hc-plan${g}"><span class="pod-muted">—</span></td><td class="is-num pod-hc-plan"><span class="pod-muted">—</span></td><td class="is-num pod-hc-chgcell"><span class="pod-muted">—</span></td>`;
				a = plan_cell(u, A, o[A].hc, o === u); b = plan_cell(u, B, o[B].hc, o === u);
			} else if (k === 'pending') {
				if (!has_hc) return `<td class="is-num pod-hc-pendcell${g}"><span class="pod-muted">—</span></td><td class="is-num pod-hc-pendcell"><span class="pod-muted">—</span></td><td class="is-num pod-hc-chgcell"><span class="pod-muted">—</span></td>`;
				a = pend_cell(o, A); b = pend_cell(o, B);
			} else {
				a = count_cell(o, A, k, at); b = count_cell(o, B, k, at);
			}
			return a.replace('<td class="', `<td class="${g.trim()} `) + b + `<td class="is-num pod-hc-chgcell">${delta(o[A][k], o[B][k], col.better)}</td>`;
		}).join('');

		let body = '';
		c.units.forEach((u) => {
			const closed = this.hc_closed.has(u.unit);
			const at = u.tracked ? `data-part="all" data-u="${this.esc(u.unit)}"` : '';
			body += `<tr class="pod-hc-unit" data-u="${this.esc(u.unit)}">
				<td><span class="pod-hc-caret ${closed ? '' : 'is-open'}" aria-hidden="true">›</span><b>${this.esc(u.unit)}</b>
					<span class="pod-muted pod-hc-cnt">${u.depts.length === 1 ? __('1 department') : __('{0} departments', [u.depts.length])}</span></td>
				${cells(u, u, u.tracked, at)}</tr>`;
			if (closed) return;
			u.depts.forEach(d => {
				const dat = u.tracked ? `data-part="dept" data-u="${this.esc(u.unit)}" data-d="${this.esc(d.dept)}"` : '';
				body += `<tr class="pod-hc-dept"><td><div class="pod-hc-dname">${this.esc(d.dept)}</div></td>${cells(d, u, u.tracked, dat)}</tr>`;
			});
			if (u.none) {
				body += `<tr class="pod-hc-dept pod-hc-none"><td><i>${__('Not in the plan')}</i>
					${this.info_html(__("Applicants whose department is not one of this unit's plan departments (in either year), or whose department is empty and could not be placed by role."))}</td>
					${cells(u.none, null, true, `data-part="none" data-u="${this.esc(u.unit)}"`, false)}</tr>`;
			}
		});
		const $w = $p.find('#pod-hc-cmp');
		if (!body) { $w.html(`<div class="pod-empty">${__('Nothing planned for these filters.')}</div>`); return; }
		const foot = c.cols.map((col, i) => {
			const k = col.key, g = i ? ' pod-hc-cmp-g' : '';
			const cls = k === 'pending' ? ' pod-hc-pendcell' : '';
			return `<td class="is-num${g}${cls}">${val(T[A][k])}</td><td class="is-num${cls}">${val(T[B][k])}</td><td class="is-num pod-hc-chgcell">${delta(T[A][k], T[B][k], col.better)}</td>`;
		}).join('');
		$w.html(`<table class="pod-table pod-hc-table pod-hc-apps pod-hc-cmp">
			<colgroup><col class="pod-hc-c-name">${c.cols.map(() => '<col><col><col class="pod-hc-c-chg">').join('')}</colgroup>
			<thead>
				<tr class="pod-hc-grp">
					<th rowspan="2" class="pod-hc-th-name">${__('Unit / Department')}</th>
					${c.cols.map((col, i) => `<th colspan="3" class="${i ? 'pod-hc-cmp-g' : ''}" title="${this.esc(__(col.desc))}">${this.esc(__(col.label))}</th>`).join('')}
				</tr>
				<tr>${c.cols.map((_, i) => `<th class="is-num${i ? ' pod-hc-cmp-g' : ''}">FY ${this.esc(fa)}</th><th class="is-num">FY ${this.esc(fb)}</th>
					<th class="is-num pod-hc-chgcell" title="${this.esc(__('FY {0} − FY {1}', [fb, fa]))}">${__('Change')}</th>`).join('')}</tr>
			</thead>
			<tbody>${body}</tbody>
			<tfoot><tr><td>${__('Total')}</td>${foot}</tr></tfoot>
		</table>`);
		$w.find('.pod-hc-unit').on('click', (e) => {
			if ($(e.target).closest('a, .pod-info').length) return;
			const u = String($(e.currentTarget).data('u'));
			this.hc_closed.has(u) ? this.hc_closed.delete(u) : this.hc_closed.add(u);
			this.hc_redraw();
		});
		$w.find('.pod-hc-cnum').on('click', (e) => {
			const $a = $(e.currentTarget);
			const s = String($a.data('s'));
			const yr = { fy: T[s].fy, with: T[s === 'cur' ? 'prev' : 'cur'].fy, from_date: T[s].from_date, to_date: T[s].to_date };
			this.hc_drill(String($a.data('m')), String($a.data('part')), String($a.data('u')), $a.data('d') !== undefined ? String($a.data('d')) : null, yr);
		});
		$p.find('.pod-hc-planlink, .pod-hc-cmp-new').off('click').on('click', (e) => {
			const $a = $(e.currentTarget);
			if ($a.data('plan')) frappe.set_route('Form', 'Headcount Plan', String($a.data('plan')));
			else frappe.new_doc('Headcount Plan', Object.assign({ financial_year: String($a.data('fy')) }, $a.data('new') ? { unit: String($a.data('new')) } : {}));
		});
	}

	// '2025-26' → '2024-25'
	hc_prev_fy(fy) {
		const y = parseInt(String(fy).slice(0, 4), 10) - 1;
		return `${y}-${String(y + 1).slice(-2)}`;
	}

	// "Applicants by department" — first panel of the Headcount tab. Department | HC Plan |
	// Total Applicants | the six top-row cards (same _tally split, so they add up to Total
	// Applicants) | Pending (plan − joined). Units open / close together with the plan table.
	draw_hc_apps() {
		const h = this.hc;
		// 2026-11-27 (user): no Total Offer Process column; Total Joined moved to the end of the
		// "Offers" group → New | Select | Reject | In Process ‖ Offer Accepted | Offer Declined | Total Joined.
		const all_tally = h.tally_cols || [];
		const cols = all_tally.filter(c => c.key !== 't_offer' && c.key !== 't_joined');
		const ocols = [...(h.offer_cols || []), ...all_tally.filter(c => c.key === 't_joined')];
		const keys = ['applicants', ...cols.map(c => c.key), ...ocols.map(c => c.key)];
		const span = keys.length;
		const first_offer = ocols.length ? ocols[0].key : null;
		const cls = (k) => (k === 'applicants' ? ' pod-hc-apptot' : '') + (k === first_offer ? ' pod-hc-offcol' : '');
		const $w = this.$root.find('#pod-hc-apps');
		const t = h.total;
		const pct = (v, tot) => (tot ? ` (${this.pct(v || 0, tot)}%)` : '');

		// Summary strip: the table's own totals, read left to right.
		const filled = t.hc_tracked ? this.pct(t.t_joined || 0, t.hc_tracked) : null;
		const stat = (label, value, tip, cls = '') =>
			`<div class="pod-hc-sum-i ${cls}" title="${this.esc(tip)}"><span>${label}</span><b>${value}</b></div>`;
		this.$root.find('#pod-hc-apps-sum').html(
			stat(__('Planned'), this.n(t.hc), __('Headcount Plan total for the units and departments chosen above.'))
			+ stat(__('Total Applicants'), this.n(t.applicants || 0), __('Applied in FY {0} (units with applicant data).', [h.fy]))
			+ (h.offer_cols || []).map(c => stat(__(c.label), this.n(t[c.key] || 0), __(c.desc))).join('')
			+ stat(__('Joined'), this.n(t.t_joined || 0), __('Joined, or at the ERP ID stage.'))
			+ stat(__('Pending to hire'), this.n(t.pending || 0), __('HC Plan − Joined per department, never below 0 (units with applicant data).'), 'is-pend')
			+ stat(__('Filled'), filled === null ? '—' : `${filled}%`, __('Joined ÷ planned, for units with applicant data.')));

		const num = (o, k, at) => {
			const v = o[k] || 0;
			const tip = k === 'applicants' ? '' : ` title="${this.esc(this.n(v) + pct(v, o.applicants))}"`;
			return `<td class="is-num${cls(k)}">${v ? `<a class="pod-num pod-hc-anum" ${at} data-m="${k}"${tip}>${this.n(v)}</a>` : '<span class="pod-zero">0</span>'}</td>`;
		};
		// One merged, muted cell instead of a row of zeros / dashes.
		const note = (text) => `<td class="pod-hc-note" colspan="${span}">${text}</td>`;
		const applicants = (o, tracked, at, msg_untracked) => {
			if (!tracked) return note(msg_untracked);
			if (!o.applicants) return note(__('No applicants in FY {0}', [this.esc(h.fy)]));
			return keys.map(k => num(o, k, at)).join('');
		};
		// Pending = HC Plan − Total Joined per department (never below 0); a unit = sum of its departments.
		const pend = (o, tracked, has_hc) => {
			if (!tracked || !has_hc || o.pending === null || o.pending === undefined) return '<td class="is-num pod-hc-pendcell"><span class="pod-muted">—</span></td>';
			return `<td class="is-num pod-hc-pendcell" title="${this.esc(__('{0} planned − {1} joined', [this.n(o.hc || 0), this.n(o.t_joined || 0)]))}">${o.pending ? `<b class="pod-hc-pend">${this.n(o.pending)}</b>` : (o.hc ? `<span class="pod-hc-done" title="${this.esc(__('Plan filled'))}">✓ 0</span>` : '<span class="pod-zero">0</span>')}</td>`;
		};
		// HC Plan opens that unit's Headcount Plan (or starts one for this year when there is none).
		const plan = (o, has_hc, u = null) => {
			if (!has_hc) {
				return u && !u.plan && h.can_create
					? `<td class="is-num pod-hc-plan"><a class="pod-hc-planlink is-new" data-new="${this.esc(u.unit)}" title="${this.esc(__('Create the {0} Headcount Plan for {1}', [u.unit, h.fy]))}">+ ${__('Create')}</a></td>`
					: '<td class="is-num pod-hc-plan"><span class="pod-muted">—</span></td>';
			}
			const v = o.hc ? this.n(o.hc) : '0';
			return u && u.plan
				? `<td class="is-num pod-hc-plan"><a class="pod-hc-planlink${o.hc ? '' : ' is-zero'}" data-plan="${this.esc(u.plan)}" title="${this.esc(__('Open Headcount Plan {0}', [u.plan]))}">${v}</a></td>`
				: `<td class="is-num pod-hc-plan">${o.hc ? v : '<span class="pod-zero">0</span>'}</td>`;
		};
		// Roles of a department (from its plan row + Job Openings): first few, the rest on hover.
		const roles = (list) => {
			list = list || [];
			if (!list.length) return '<td class="pod-hc-rolecell"><span class="pod-muted">—</span></td>';
			const shown = list.slice(0, 3).map(r => this.esc(r)).join(', ');
			const more = list.length > 3 ? ` <span class="pod-hc-more-roles">+${list.length - 3} ${__('more')}</span>` : '';
			return `<td class="pod-hc-rolecell" title="${this.esc(list.join('\n'))}">${shown}${more}</td>`;
		};

		let body = '';
		h.units.forEach((u) => {
			const closed = this.hc_closed.has(u.unit);
			const at = `data-part="all" data-u="${this.esc(u.unit)}"`;
			body += `<tr class="pod-hc-unit" data-u="${this.esc(u.unit)}">
				<td><span class="pod-hc-caret ${closed ? '' : 'is-open'}" aria-hidden="true">›</span><b>${this.esc(u.unit)}</b>
					<span class="pod-muted pod-hc-cnt">${u.depts.length === 1 ? __('1 department') : __('{0} departments', [u.depts.length])}</span></td>
				<td class="pod-hc-rolecell pod-muted">${(() => { const n = new Set(u.depts.flatMap(d => d.roles || [])).size; return n ? (n === 1 ? __('1 role') : __('{0} roles', [n])) : ''; })()}</td>
				${plan(u, !!u.plan, u)}${applicants(u, u.tracked, at, __('Plan only — this unit\'s applicants are not on the dashboard yet'))}${pend(u, u.tracked, !!u.plan)}</tr>`;
			if (closed) return;
			u.depts.forEach(d => {
				const dat = `data-part="dept" data-u="${this.esc(u.unit)}" data-d="${this.esc(d.dept)}"`;
				body += `<tr class="pod-hc-dept"><td><div class="pod-hc-dname">${this.esc(d.dept)}</div></td>
					${roles(d.roles)}${plan(d, true, u)}${applicants(d, u.tracked, dat, '')}${pend(d, u.tracked, true)}</tr>`;
			});
			if (u.none && u.none.applicants) {
				body += `<tr class="pod-hc-dept pod-hc-none"><td><i>${__('Not in the plan')}</i>
					${this.info_html(__("Applicants whose department is not one of this unit's plan departments, or whose department is empty and could not be placed by role."))}</td>
					<td class="pod-hc-rolecell"></td>${plan(u.none, false)}${applicants(u.none, true, `data-part="none" data-u="${this.esc(u.unit)}"`, '')}${pend(u.none, true, false)}</tr>`;
			}
		});
		if (!body) { $w.html(`<div class="pod-empty">${__('Nothing planned for these filters.')}</div>`); return; }
		$w.html(`<table class="pod-table pod-hc-table pod-hc-apps">
			<colgroup><col class="pod-hc-c-name"><col class="pod-hc-c-roles"><col>${keys.map(() => '<col>').join('')}<col></colgroup>
			<thead>
				<tr class="pod-hc-grp">
					<th rowspan="2" class="pod-hc-th-name">${__('Unit / Department')}</th>
					<th rowspan="2" class="pod-hc-th-name pod-hc-th-roles" title="${this.esc(__('Roles under each department: from its Headcount Plan row and the unit\'s Job Openings (a new role appears automatically).'))}">${__('Roles')}</th>
					<th>${__('Plan')}</th>
					<th colspan="${span - ocols.length}" class="pod-hc-grp-apps">${__('Applicants in FY {0} — by status today', [this.esc(h.fy)])}</th>
					${ocols.length ? `<th colspan="${ocols.length}" class="pod-hc-grp-apps" title="${this.esc(__('Offer Accepted includes people who have joined; Offer Declined is also counted in Total Reject.'))}">${__('Offers & joining')}</th>` : ''}
					<th class="pod-hc-pendcell">${__('Hiring')}</th>
				</tr>
				<tr>
					<th class="is-num">${__('HC Plan')}</th>
					<th class="is-num pod-hc-apptot">${__('Total Applicants')}</th>
					${cols.map(c => `<th class="is-num" title="${this.esc(__(c.desc))}">${this.esc(__(c.label))}</th>`).join('')}
					${ocols.map(c => `<th class="is-num${cls(c.key)}" title="${this.esc(__(c.desc))}">${this.esc(__(c.label))}</th>`).join('')}
					<th class="is-num pod-hc-pendcell" title="${this.esc(__('HC Plan − Total Joined for each department (never below 0): how many are still to be hired. Units without applicant data are left out.'))}">${__('Pending')}<small>${__('to hire')}</small></th>
				</tr>
			</thead>
			<tbody>${body}</tbody>
			<tfoot><tr><td>${__('Total')}</td><td></td><td class="is-num">${this.n(t.hc)}</td>
				${keys.map(k => `<td class="is-num${cls(k)}" title="${this.esc(k === 'applicants' ? '' : this.n(t[k] || 0) + pct(t[k], t.applicants))}">${this.n(t[k] || 0)}</td>`).join('')}
				<td class="is-num pod-hc-pendcell"><b class="pod-hc-pend">${this.n(t.pending || 0)}</b></td></tr></tfoot>
		</table>`);
		$w.find('.pod-hc-unit').on('click', (e) => {
			if ($(e.target).closest('a, .pod-info').length) return;
			const u = String($(e.currentTarget).data('u'));
			this.hc_closed.has(u) ? this.hc_closed.delete(u) : this.hc_closed.add(u);
			this.hc_redraw();
		});
		$w.find('.pod-hc-anum').on('click', (e) => {
			const $a = $(e.currentTarget);
			this.hc_drill(String($a.data('m')), String($a.data('part')), String($a.data('u')), $a.data('d') !== undefined ? String($a.data('d')) : null);
		});
		$w.find('.pod-hc-planlink').on('click', (e) => {
			const $a = $(e.currentTarget);
			if ($a.data('plan')) frappe.set_route('Form', 'Headcount Plan', String($a.data('plan')));
			else frappe.new_doc('Headcount Plan', { financial_year: h.fy, unit: String($a.data('new')) });
		});
	}

	// Bullet bars: planned (light track) with joined (dark bar) on one scale.
	draw_hc_chart() {
		const h = this.hc;
		const one = h.units.length === 1 ? h.units[0] : null;
		const rows = one
			? one.depts.map(d => ({ label: d.dept, hc: d.hc, joined: d.joined, offers: d.offers, open: d.open, tracked: one.tracked, unit: one.unit, dept: d.dept }))
			: h.units.map(u => ({ label: u.unit, hc: u.hc, joined: u.joined, offers: u.offers, open: u.open, tracked: u.tracked, unit: u.unit, has_plan: !!u.plan }));
		const $c = this.$root.find('#pod-hc-chart');
		if (!rows.length) { $c.html(`<div class="pod-empty">${__('Nothing planned for these filters.')}</div>`); return; }
		const max = Math.max(1, ...rows.map(r => Math.max(r.hc || 0, r.tracked ? r.joined || 0 : 0)));
		$c.html(rows.map((r, i) => {
			const pw = ((r.hc || 0) / max) * 100;
			const jw = r.tracked ? ((r.joined || 0) / max) * 100 : 0;
			const right = !r.tracked ? `<span class="pod-muted">${r.hc ? this.n(r.hc) + ' · ' : ''}${__('plan only')}</span>`
				: (r.hc ? `<b>${this.n(r.joined)}</b><span class="pod-muted"> / ${this.n(r.hc)}</span> <span class="pod-hc-pct ${r.joined > r.hc ? 'is-over' : ''}">${this.pct(r.joined, r.hc)}%</span>`
					: `<b>${this.n(r.joined)}</b><span class="pod-muted"> · ${r.has_plan === false ? __('no plan') : __('no number')}</span>`);
			return `<div class="pod-hc-bar ${(one && r.joined && r.tracked) || (!one) ? 'is-click' : ''}" data-i="${i}" role="button" tabindex="0">
				<div class="pod-hc-bar-label" title="${this.esc(r.label)}">${this.esc(r.label)}</div>
				<div class="pod-hc-track">${pw ? `<div class="pod-hc-planbar" style="width:${pw}%"></div>` : ''}${jw ? `<div class="pod-hc-joinbar" style="width:${Math.max(jw, 0.8)}%"></div>` : ''}</div>
				<div class="pod-hc-bar-val">${right}</div>
			</div>`;
		}).join(''));
		const $tip = this.$root.find('#pod-tip');
		$c.find('.pod-hc-bar').on('mousemove', (e) => {
			const r = rows[+$(e.currentTarget).data('i')];
			$tip.html(`<b>${this.esc(r.label)}</b><br>${this.esc(__('Planned'))}: ${this.n(r.hc)}${r.tracked
				? `<br>${this.esc(__('Offers YTD'))}: ${this.n(r.offers)}<br>${this.esc(__('Joined YTD'))}: ${this.n(r.joined)}<br>${this.esc(__('Open'))}: ${this.n(r.open)}`
				: `<br><span class="pod-muted">${this.esc(__('Applicants not on this dashboard'))}</span>`}`)
				.css({ display: 'block', left: e.clientX + 14, top: e.clientY + 14 });
		}).on('mouseleave', () => $tip.hide());
		this.bind_click($c.find('.pod-hc-bar.is-click'), (el) => {
			$tip.hide();
			const r = rows[+$(el).data('i')];
			if (one) { this.hc_drill('joined', 'dept', r.unit, r.dept); return; }
			// Drill into one unit: narrow the tab's own Units filter to it.
			this.hc_ms.units.setVal([r.unit]);
			this.hc_ms.depts.clear();
			this.hc_state.units = [r.unit];
			this.hc_state.depts = [];
			this.load_hc();
		});
	}

	draw_hc_gaps() {
		const h = this.hc;
		const $g = this.$root.find('#pod-hc-gaps');
		const gaps = [];
		h.units.forEach(u => u.tracked && u.depts.forEach(d => { if (d.open > 0) gaps.push({ u, d }); }));
		gaps.sort((a, b) => b.d.open - a.d.open || a.d.dept.localeCompare(b.d.dept));
		if (!gaps.length) {
			$g.html(`<div class="pod-empty">${h.total.hc_tracked ? __('No open positions — every planned department has filled its number.') : __('No plan numbers yet for units with applicant data.')}</div>`);
			return;
		}
		$g.html(gaps.slice(0, 8).map(({ u, d }, i) => `
			<div class="pod-hc-gap" role="button" tabindex="0" data-u="${this.esc(u.unit)}" data-d="${this.esc(d.dept)}">
				<span class="pod-rej-step">${String(i + 1).padStart(2, '0')}</span>
				<span class="pod-hc-gap-name"><b>${this.esc(d.dept)}</b><small>${this.esc(u.unit)} · ${this.n(d.joined)} ${__('of')} ${this.n(d.hc)} ${__('joined')} · ${this.n(d.offers)} ${__('offers')}</small></span>
				<span class="pod-hc-gap-n">${this.n(d.open)}<small>${__('open')}</small></span>
			</div>`).join('') + (gaps.length > 8 ? `<div class="pod-hc-more pod-muted">${__('+ {0} more departments behind plan', [gaps.length - 8])}</div>` : ''));
		this.bind_click($g.find('.pod-hc-gap'), (el) => {
			const unit = String($(el).data('u')), dept = String($(el).data('d'));
			this.hc_closed.delete(unit);
			if (this.hc_view === 'not_started' || this.hc_view === 'done') this.hc_view = 'all';
			this.draw_hc_table();
			const $row = this.$root.find('#pod-hc-table tr.pod-hc-dept').filter((_, tr) => $(tr).data('u') === unit && $(tr).data('d') === dept).first();
			if ($row.length) {
				$row[0].scrollIntoView({ behavior: 'smooth', block: 'center' });
				$row.addClass('is-flash');
				setTimeout(() => $row.removeClass('is-flash'), 1600);
			}
		});
	}

	draw_hc_table() {
		const h = this.hc;
		const view = this.hc_view;
		const mkeys = h.measures.map(m => m.key);
		const STATUS = {
			not_started: [__('Not started'), POD_TONES.action], in_progress: [__('In progress'), POD_TONES.info],
			filled: [__('Filled'), POD_TONES.good], over: [__('Over plan'), POD_TONES.bad],
			unplanned: [__('Not planned'), POD_TONES.action], zero: [__('No number'), POD_TONES.neutral],
			plan_only: [__('Plan only'), POD_TONES.neutral]
		};
		const keep = (d) => view === 'all' || (view === 'not_started' && d.status === 'not_started')
			|| (view === 'behind' && d.open > 0) || (view === 'done' && (d.status === 'filled' || d.status === 'over'));
		const pill = (s) => STATUS[s] ? `<span class="pod-pill" style="--c:${STATUS[s][1]}">${this.esc(STATUS[s][0])}</span>` : '';
		const num = (v, tracked, at) => {
			if (!tracked) return `<span class="pod-muted" title="${this.esc(__('Applicants of this unit are not on this dashboard yet'))}">—</span>`;
			return v ? `<a class="pod-num pod-hc-num" ${at}>${this.n(v)}</a>` : '<span class="pod-zero">0</span>';
		};
		const cells = (o, tracked, at, has_hc = true) => {
			const fill = tracked && has_hc && o.hc ? `<span class="pod-hc-pct ${o.joined > o.hc ? 'is-over' : ''}">${this.pct(o.joined || 0, o.hc)}%</span>` : '<span class="pod-muted">—</span>';
			return `<td class="is-num pod-hc-plan">${has_hc ? (o.hc ? this.n(o.hc) : '<span class="pod-zero">0</span>') : '<span class="pod-muted">—</span>'}</td>`
				+ mkeys.map(m => `<td class="is-num">${num(o[m], tracked, `${at} data-m="${m}"`)}</td>`).join('')
				+ `<td class="is-num">${tracked && has_hc && o.open !== null && o.open !== undefined ? (o.open ? `<b>${this.n(o.open)}</b>` : '<span class="pod-zero">0</span>') : '<span class="pod-muted">—</span>'}</td>`
				+ `<td class="is-num">${fill}</td>`;
		};
		let body = '';
		h.units.forEach((u) => {
			const depts = u.depts.filter(keep);
			if (view !== 'all' && !depts.length) return;
			const closed = this.hc_closed.has(u.unit);
			const link = u.plan ? `<a class="pod-hc-link" data-plan="${this.esc(u.plan)}">${__('Edit plan')}</a>`
				: (h.can_create ? `<a class="pod-hc-link" data-new="${this.esc(u.unit)}">+ ${__('Create plan')}</a>` : '');
			const ustatus = !u.plan ? `<span class="pod-pill" style="--c:${POD_TONES.neutral}">${__('No plan')}</span>` : (u.tracked ? '' : pill('plan_only'));
			body += `<tr class="pod-hc-unit" data-u="${this.esc(u.unit)}">
				<td><span class="pod-hc-caret ${closed ? '' : 'is-open'}" aria-hidden="true">›</span><b>${this.esc(u.unit)}</b>
					<span class="pod-muted pod-hc-cnt">${u.depts.length === 1 ? __('1 department') : __('{0} departments', [u.depts.length])}</span>${link}</td>
				<td>${ustatus}</td>${cells(u, u.tracked, `data-part="all" data-u="${this.esc(u.unit)}"`, !!u.plan)}</tr>`;
			if (closed) return;
			depts.forEach(d => {
				body += `<tr class="pod-hc-dept" data-u="${this.esc(u.unit)}" data-d="${this.esc(d.dept)}">
					<td><div class="pod-hc-dname">${this.esc(d.dept)}${d.remarks ? ` <span class="pod-muted pod-hc-rem" title="${this.esc(d.remarks)}">· ${this.esc(d.remarks)}</span>` : ''}</div>
						${(d.roles || []).length ? `<div class="pod-hc-roles" title="${this.esc(d.roles.join('\n'))}">${this.esc(`${d.roles.length === 1 ? __('1 role') : `${d.roles.length} ${__('roles')}`}: ${d.roles.join(', ')}`)}</div>` : ''}</td>
					<td>${pill(d.status)}</td>${cells(d, u.tracked, `data-part="dept" data-u="${this.esc(u.unit)}" data-d="${this.esc(d.dept)}"`)}</tr>`;
			});
			if (view === 'all' && u.none && mkeys.some(m => u.none[m])) {
				body += `<tr class="pod-hc-dept pod-hc-none"><td><i>${__('Not in the plan')}</i>
					${this.info_html(__("Applicants whose department is not one of this unit's plan departments, or whose department is empty and could not be placed by role."))}</td>
					<td></td>${cells(u.none, true, `data-part="none" data-u="${this.esc(u.unit)}"`, false)}</tr>`;
			}
		});
		const t = h.total;
		const $w = this.$root.find('#pod-hc-table');
		if (!body) { $w.html(`<div class="pod-empty">${__('No departments match "{0}".', [this.esc(this.$root.find('.pod-hc-seg .is-on').text())])}</div>`); return; }
		$w.html(`<table class="pod-table pod-hc-table">
			<thead><tr><th>${__('Unit / Department')}</th><th>${__('Status')}</th><th class="is-num">${__('HC Plan')}</th>
				${h.measures.map(m => `<th class="is-num">${this.esc(__(m.label))}</th>`).join('')}
				<th class="is-num">${__('Open')}</th><th class="is-num">${__('% Filled')}</th></tr></thead>
			<tbody>${body}</tbody>
			<tfoot><tr><td>${__('Total')}</td><td></td><td class="is-num">${this.n(t.hc)}</td>${mkeys.map(m => `<td class="is-num">${this.n(t[m])}</td>`).join('')}
				<td class="is-num">${this.n(t.open)}</td><td class="is-num">${t.hc_tracked ? this.pct(t.joined, t.hc_tracked) + '%' : '—'}</td></tr></tfoot>
		</table>`);
		$w.find('.pod-hc-unit').on('click', (e) => {
			if ($(e.target).closest('a, .pod-info').length) return;
			const u = String($(e.currentTarget).data('u'));
			this.hc_closed.has(u) ? this.hc_closed.delete(u) : this.hc_closed.add(u);
			this.hc_redraw();
		});
		$w.find('.pod-hc-link').on('click', (e) => {
			const $a = $(e.currentTarget);
			if ($a.data('plan')) frappe.set_route('Form', 'Headcount Plan', String($a.data('plan')));
			else frappe.new_doc('Headcount Plan', { financial_year: h.fy, unit: String($a.data('new')) });
		});
		$w.find('.pod-hc-num').on('click', (e) => {
			const $a = $(e.currentTarget);
			const part = String($a.data('part'));
			this.hc_drill(String($a.data('m')), part, String($a.data('u')), $a.data('d') !== undefined ? String($a.data('d')) : null);
		});
	}

	// One headcount number → its applicants (popup with sort, search, CSV). Only the financial
	// year and this plan line apply — the page filters are cleared for the list.
	// `yr` (This year vs last year): {fy, with, from_date, to_date} of the number's own year.
	hc_drill(measure, part, unit = null, dept = null, yr = null) {
		const h = this.hc;
		const y = yr || { fy: h.fy, from_date: h.from_date, to_date: h.to_date };
		const ml = measure === 'applicants' ? __('Total Applicants')
			: ([...h.measures, ...(h.tally_cols || []), ...(h.offer_cols || [])].find(x => x.key === measure) || {}).label || measure;
		const units = part === 'all' ? (unit ? [unit] : h.filters.units) : [unit];
		const scope = h.units.filter(u => u.tracked && (!unit || u.unit === unit));
		const where = part === 'all' ? (unit || (h.filters.units.length ? h.filters.units.join(', ') : __('All units')))
			: part === 'none' ? `${unit} · ${__('Not in the plan')}` : `${unit} · ${dept}`;
		this.drill('registrations', `${__(ml)} · ${where} · FY ${y.fy}`, Object.assign(
			Object.fromEntries(POD_LIST_FILTERS.map(k => [k, []])),
			{ programs: scope.map(u => u.program), from_date: y.from_date, to_date: y.to_date,
				units: part === 'all' && !unit && !yr ? scope.map(u => ({ program: u.program, unit: u.unit, value: u[measure] })) : [],
				hc: JSON.stringify({ fy: y.fy, with: y.with || undefined, measure, part, units, depts: part === 'all' ? h.filters.depts : [], dept }) }));
	}

	render_cards() {
		const $el = this.$root.find('#pod-cards');
		// Seven cards (2026-11-26): Total + the six that add up to it. The interview
		// numbers live inside In Process (its sub-line and its view).
		const defs = this.top_defs();
		this.view = this.view || 'none';
		if (this.view === 'interviews') this.view = 'process';
		this.top_by_view = Object.fromEntries(defs.map(d => [d.view, d]));
		$el.html(`<div class="pod-headline is-six is-seven">${defs.map((d, i) => this.card_html(d, i)).join('')}</div>`);
		// Every list opens in the popup, which starts with one card per unit.
		const open = (k, label, extra = {}) => {
			if (k.startsWith('tally:')) this.drill('registrations', label, Object.assign({ step_group: k }, extra));
			else if (k.startsWith('card:')) this.drill('card', label, Object.assign({ card: k.slice(5) }, extra));
			else if (k.startsWith('stage:')) this.drill('registrations', label, Object.assign({ stage: k.slice(6) }, extra));
			else if (k.startsWith('stages:')) {
				// Several stages: narrow the page's own Stage filter (if any) to them.
				const want = k.slice(7).split('|');
				const page = (this.filters || {}).stages || [];
				const stages = page.length ? want.filter(s => page.includes(s)) : want;
				this.drill('registrations', label, Object.assign({ stages }, extra));
			}
			else this.drill(k, label, extra);
		};
		this.open_top = open;
		// A top card picks which cards the board shows (click again = all).
		this.bind_click($el.find('.pod-kpi.is-click'), (el) => {
			const d = defs[+$(el).data('i')];
			this.view = d.view === this.view ? 'none' : d.view;
			$el.find('.pod-kpi').each((_, k) => {
				const on = defs[+$(k).data('i')].view === this.view;
				$(k).toggleClass('is-on', on);
				if ($(k).is('[aria-pressed]')) $(k).attr('aria-pressed', String(on));
			});
			this.render_board();
			this.count_up(this.$root.find('#pod-board'));
		});
		this.render_funnel_bars(open);
		this.render_funnel_units(open);
		this.render_board();
		this.count_up(this.$root.find('.pod-pane[data-pane="dash"]'));
	}

	// "Funnel by unit" (Hiring Funnel tab): one row per unit, the funnel
	// steps as columns, each count with its share of the step before.
	render_funnel_units(open) {
		const $el = this.$root.find('#pod-fununits');
		const defs = this.card_defs().filter(d => !d.aside);
		const progs = (this.data.units_in_scope || []);
		if (!progs.length) { $el.html(`<div class="pod-empty">${__('You have no access to any programme.')}</div>`); return; }
		const val = (d, p) => {
			const u = (d.units || []).find(x => x.program === p);
			return u ? u.value : null;
		};
		const rows = progs.map(u => ({ program: u.program, unit: u.unit, vals: defs.map(d => val(d, u.program)) }));
		$el.html(`<table class="pod-table pod-fun-table"><thead><tr><th>${__('Unit')}</th>${defs.map(d => `<th>${this.esc(d.label)}</th>`).join('')}</tr></thead>
			<tbody>${rows.map(r => `<tr><td><b>${this.esc(r.unit)}</b></td>${r.vals.map((v, i) => {
				if (v === null || v === undefined) return `<td><span class="pod-zero">—</span></td>`;
				const prev = i ? r.vals[i - 1] : null;
				const pct = i && prev ? `<span class="pod-muted">${this.pct(v, prev)}%</span>` : '';
				return `<td>${v ? `<a class="pod-num" data-i="${i}" data-prog="${this.esc(r.program)}" data-unit="${this.esc(r.unit)}">${this.n(v)}</a>` : '<span class="pod-zero">0</span>'} ${pct}</td>`;
			}).join('')}</tr>`).join('')}</tbody></table>`);
		$el.off('click.podfu').on('click.podfu', '.pod-num', (e) => {
			const $a = $(e.currentTarget);
			const d = defs[+$a.data('i')];
			open(d.k, `${d.label} · ${$a.data('unit')}`, { units: d.units, unit_on: String($a.data('prog')) });
		});
	}

	// Funnel bars under the cards — one series, so one hue and no legend.
	// Bars start at the same left edge (length = share of all registrations,
	// a tiny step still gets a visible sliver); each row also says how many
	// moved on from the step before and how many dropped off there.
	render_funnel_bars(open) {
		const $el = this.$root.find('#pod-funbars');
		const defs = this.card_defs().filter(d => !d.aside);   // the funnel steps only
		const regs = defs[0].v || 0;
		if (!regs) { $el.html(`<div class="pod-empty">${__('No registrations in this period.')}</div>`); return; }
		$el.html(`<div class="pod-fun">${defs.map((d, i) => {
			const v = d.v || 0;
			const w = Math.max(v ? 0.6 : 0, (v / regs) * 100);
			const lost = i ? Math.max(0, (d.prev_v || 0) - v) : 0;
			return `<div class="pod-fun-row ${v ? 'is-click' : ''}" data-i="${i}" ${v ? 'role="button" tabindex="0"' : ''}>
				<div class="pod-fun-label">${this.esc(d.label)}</div>
				<div class="pod-fun-track"><div class="pod-fun-bar" style="width:${w}%"></div></div>
				<div class="pod-fun-val"><b>${this.n(v)}</b></div>
				<div class="pod-fun-pct">${i ? `<b>${d.step ?? 0}%</b> ${__('of previous')}` : `<b>100%</b>`}</div>
				<div class="pod-fun-pct pod-muted">${i ? __('{0}% of all', [d.of_reg ?? 0]) : ''}</div>
				<div class="pod-fun-lost">${i && lost ? `−${this.n(lost)} ${__('did not reach')}` : ''}</div>
			</div>`;
		}).join('')}</div>`);
		const $tip = this.$root.find('#pod-tip');
		$el.find('.pod-fun-row').on('mousemove', (e) => {
			const d = defs[$(e.currentTarget).data('i')];
			const i = $(e.currentTarget).data('i');
			$tip.html(`<b>${this.esc(d.label)}</b> · ${this.esc(this.n(d.v))}<br>
				<span class="pod-muted">${i
					? this.esc(__('{0}% of {1} ({2}) · {3}% of all registrations', [d.step ?? 0, d.prev_label, this.n(d.prev_v), d.of_reg ?? 0]))
					: this.esc(__('All registrations in the selected period'))}</span>`)
				.css({ display: 'block', left: e.clientX + 14, top: e.clientY + 14 });
		}).on('mouseleave', () => $tip.hide());
		this.bind_click($el.find('.pod-fun-row.is-click'), (row) => {
			$tip.hide();
			const d = defs[$(row).data('i')];
			open(d.k, d.label, { units: d.units });
		});
	}

	// ── the hiring-pipeline board (whiteboard) ─────────────────────────────
	// Sections in pipeline order. A tile is one count, or a PAIR (outcome |
	// the outcome that needs attention) with a bar showing their split. Each
	// row is laid out on its own grid (max 6 columns) so rows always fill
	// the width; each number opens its own drilldown.
	render_board() {
		const $el = this.$root.find('#pod-board');
		this.cards_by_key = {};
		const regs = this.sum('registrations');
		// Only the count and a percentage: its share of Total registrations,
		// for pairs and singles alike (interview tiles count interviews, not
		// people, so they show the count only).
		const half = (c, is_pair, total) => {
			this.cards_by_key[c.key] = c;
			const col = POD_TONES[c.tone] || POD_TONES.neutral;
			const na = c.value === null || c.value === undefined;
			const flag = !na && c.value > 0 && (c.tone === 'action' || c.tone === 'time');
			const share = na || c.kind !== 'card' || !regs ? null : this.pct(c.value, regs);
			const share_of = __('of total registrations');
			return `<div class="pod-half ${!na && c.value ? 'is-click' : ''} ${flag ? 'is-flag' : ''} ${na ? 'is-na' : ''}"
					style="--c:${col}" data-card="${this.esc(c.key)}" ${!na && c.value ? 'role="button" tabindex="0"' : ''}
					${na ? `title="${this.esc(__('Not tracked for these units'))}"` : ''}>
				${is_pair ? `<div class="pod-half-label"><i class="pod-dot" style="--c:${col}"></i>${this.esc(__(c.label))}
					${flag ? `<span class="pod-flag">${c.tone === 'time' ? __('Today') : __('Action')}</span>` : ''}</div>` : ''}
				<div class="pod-half-value">${na ? '—' : this.count_html(c.value)}${share !== null ? `<span class="pod-share" title="${this.esc(share_of)}">${!share && c.value ? '&lt;0.1' : share}%</span>` : ''}</div>
				<div class="pod-half-hint">${this.esc(na ? __('not tracked here') : __(c.hint || (!is_pair && share !== null ? 'of total registrations' : '')))}</div>
			</div>`;
		};
		let tile_i = 0;          // stagger order for the rise-in animation
		const tile = (it) => {
			const first = it.cards[0];
			const pair = it.layout === 'pair';
			// A pair cut to one half (e.g. CV Shortlist without CV Regret) is titled by that card.
			const [title] = it.split ? [first.label] : (POD_TILES[first.key] || [first.label]);
			const vals = it.cards.map(c => c.value || 0);
			const total = vals.reduce((a, b) => a + b, 0);
			const desc = it.cards.map(c => (pair ? `${__(c.label)}: ` : '') + (c.desc || '')).join('\n\n')
				+ '\n\n' + (first.kind === 'card' ? __('% = share of total registrations.') : '');
			// "Action" badge only: "Interviews Today" already says today (and its
			// number is in the today colour), and the badge would cut its title.
			const single_flag = !pair && first.value > 0 && first.tone === 'action';
			return `<div class="pod-tile ${pair ? 'is-pair' : ''}" style="grid-column:span ${pair ? 2 : 1};--i:${tile_i++}">
				<div class="pod-tile-head">
					<span class="pod-tile-title">${this.esc(__(title))}</span>
					${single_flag ? `<span class="pod-flag" style="--c:${POD_TONES[first.tone]}">${first.tone === 'time' ? __('Today') : __('Action')}</span>` : ''}
					${this.info_html(desc)}
				</div>
				<div class="pod-halves">${it.cards.map(c => half(c, pair, total)).join('')}</div>

			</div>`;
		};
		// rows of at most 6 columns (pair = 2, single = 1)
		const rows_of = (items) => {
			const rows = [[]];
			let used = 0;
			items.forEach(it => {
				const w = it.layout === 'pair' ? 2 : 1;
				if (used + w > 6) { rows.push([]); used = 0; }
				rows[rows.length - 1].push(it);
				used += w;
			});
			return rows;
		};
		// The top card picked decides which cards show (POD_VIEWS). Nothing picked
		// (first load) = only the top cards, plus a one-line hint (2026-11-25).
		const view = this.view || 'none';
		if (view === 'none') {
			// First page = the five top cards only (the user removed the overview panels, 2026-11-25).
			$el.html(`<div class="pod-view-hint">${__('Select a card above to see its details, cards and lists.')}</div>`);
			return;
		}
		const pick = (keys) => {
			const keep = keys ? new Set(keys) : null;
			return (this.data.board || []).map(g => ({ ...g, items: !keep ? g.items : g.items.map(it => {
				const cards = it.cards.filter(c => keep.has(c.key));
				if (!cards.length) return null;
				return cards.length === it.cards.length ? it : { layout: 'single', split: true, cards };
			}).filter(Boolean) })).filter(g => g.items.length);
		};
		const groups_html = (gs) => gs.map(g => `
			<section class="pod-bgroup">
				<div class="pod-group-title">${this.esc(__(g.title))}</div>
				${rows_of(g.items).map(row => {
					const cols = row.reduce((a, it) => a + (it.layout === 'pair' ? 2 : 1), 0);
					return `<div class="pod-row" style="--cols:${cols}">${row.map(tile).join('')}</div>`;
				}).join('')}
			</section>`).join('');
		const bind_cards = () => {
			$el.find('.pod-iv-num').on('click', (e) => {
				const $a = $(e.currentTarget);
				this.drill(String($a.data('kind')), String($a.data('l')), { programs: [String($a.data('prog'))] });
			});
			this.bind_click($el.find('.pod-half.is-click'), (el) => {
				const c = this.cards_by_key[String($(el).data('card'))];
				if (c) this.drill_card(c);
			});
		};
		const groups = pick(POD_VIEWS[view] || null);
		const top = (this.top_by_view || {})[view];
		const bar = top ? `<div class="pod-view-bar">
				<span class="pod-view-title">${this.esc(top.label)}</span>
				<span class="pod-view-n">${this.n(top.v)}${top.share !== null && top.share !== undefined && view !== 'all'
					? ` · ${!top.share && top.v ? '&lt;0.1' : top.share}% ${this.esc(__('of total applicants'))}` : ''}</span>
				${top.v ? `<button class="btn btn-xs btn-default pod-view-list">${__('View list')}</button>` : ''}
				<button class="btn btn-xs btn-default pod-view-all" title="${this.esc(__('Hide these cards'))}">${__('Close')}</button>
			</div>` : '';
		const bind_bar = () => {
			$el.find('.pod-view-list').on('click', () => {
				if (top && this.open_top) this.open_top(top.k, top.label, { units: top.units });
			});
			$el.find('.pod-view-all').on('click', () => {
				// Clicking the picked card again closes it (back to only the top cards).
				this.$root.find('#pod-cards .pod-kpi.is-on').first().trigger('click');
			});
		};
		if (POD_STEP_VIEWS[view]) {
			// In Process also holds the interviews (2026-11-26: six top cards only — the
			// Interviews & Feedback card was merged in): round cards, today / next 7 days,
			// feedback, and the per-unit interview table under the steps.
			const iv = view === 'process' ? groups_html(pick(POD_VIEWS.interviews)) + this.iv_units_html() : '';
			$el.html(bar + this.steps_html(view) + iv);
			bind_bar();
			this.bind_steps($el, view);
			bind_cards();
			return;
		}
		$el.html(bar + groups_html(groups) + (view === 'interviews' ? this.iv_units_html() : ''));
		bind_cards();
		bind_bar();
	}

	// Reject view: every rejected applicant in exactly one step (server
	// REJECT_GROUPS, so the steps add up to Total Reject), as step cards in
	// pipeline order plus a step × unit table. Every number opens its list.
	steps_html(view) {
		const t = POD_STEP_VIEWS[view];
		// In Process: the offer / onboarding / joined steps belong to their own cards now, so empty
		// "still in process" steps are left out.
		const groups = ((this.data.step_groups || {})[view] || []).filter(g => !(t.hide_empty && g.section === 'process' && !g.value));
		const total = groups.reduce((s, g) => s + (g.value || 0), 0);
		const regs = this.sum('registrations');
		const pct = (v, of) => !of ? 0 : (v && this.pct(v, of) === 0 ? '<0.1' : this.pct(v, of));
		const units = this.data.units_in_scope || [];
		if (!total) return `<div class="pod-empty">${t.empty}</div>`;
		const card = (g, i) => {
			const desc = `${g.desc}\n\n${__('Counts Application Status')}:\n`
				+ (g.statuses.length ? g.statuses.map(([s, n]) => `${s}: ${this.n(n)}`).join('\n') : __('none in this period'))
				+ `\n\n${pct(g.value, total)}% ${t.of_all} · ${__('{0}% of total registrations', [pct(g.value, regs)])}`;
			return `<div class="pod-tile pod-rej ${g.value ? 'is-click' : 'is-empty'}" style="--i:${i}" data-rg="${this.esc(g.key)}"
					${g.value ? 'role="button" tabindex="0"' : ''}>
				<div class="pod-tile-head">
					<span class="pod-rej-step">${String(i + 1).padStart(2, '0')}</span>
					<span class="pod-tile-title">${this.esc(__(g.label))}</span>
					${this.info_html(desc)}
				</div>
				<div class="pod-half-value">${this.count_html(g.value)}<span class="pod-share" title="${this.esc(t.of_all)}">${pct(g.value, total)}%</span></div>
				<div class="pod-half-hint">${this.esc(__(g.hint || t.of_all))}</div>
			</div>`;
		};
		const cell = (g, u, v) => v
			? `<a class="pod-num" data-rg="${this.esc(g.key)}" data-prog="${this.esc(u.program)}" data-unit="${this.esc(u.unit)}">${this.n(v)}</a>`
			: '<span class="pod-zero">0</span>';
		const uval = (g, p) => ((g.by_unit || []).find(x => x.program === p) || {}).value || 0;
		const utot = (p) => groups.reduce((s, g) => s + uval(g, p), 0);
		// Two sections: the Select / Reject result of each round, then the rest.
		// Numbering runs on across both, in pipeline order.
		const idx = new Map(groups.map((g, i) => [g.key, i]));
		const sections = ['result', 'process'].map(sec => {
			const list = groups.filter(g => (g.section || 'process') === sec);
			if (!list.length) return '';
			const cols = sec === 'result' ? list.length : t.cols;
			return `<section class="pod-bgroup">
				<div class="pod-group-title">${t.sections[sec]}</div>
				<div class="pod-rej-grid" style="--cols:${Math.min(cols, 6)}">${list.map(g => card(g, idx.get(g.key))).join('')}</div>
			</section>`;
		}).join('');
		return sections + `
			<section class="pod-bgroup">
				<div class="pod-group-title">${t.by_unit}</div>
				<div class="pod-rej-table-wrap">
					<table class="pod-table pod-rej-table">
						<thead><tr><th>${__('Step')}</th>${units.map(u => `<th class="is-num">${this.esc(u.unit)}</th>`).join('')}
							<th class="is-num">${__('Total')}</th><th class="is-num">${t.pct_col}</th></tr></thead>
						<tbody>${groups.map((g, i) => `<tr class="${g.value ? '' : 'is-zero-row'}">
							<td><span class="pod-rej-step">${String(i + 1).padStart(2, '0')}</span>${this.esc(__(g.label))}</td>
							${units.map(u => `<td class="is-num">${cell(g, u, uval(g, u.program))}</td>`).join('')}
							<td class="is-num">${g.value ? `<a class="pod-num" data-rg="${this.esc(g.key)}">${this.n(g.value)}</a>` : '<span class="pod-zero">0</span>'}</td>
							<td class="is-num pod-muted">${pct(g.value, total)}%</td></tr>`).join('')}</tbody>
						<tfoot><tr><td>${t.total}</td>${units.map(u => `<td class="is-num">${this.n(utot(u.program))}</td>`).join('')}
							<td class="is-num">${this.n(total)}</td><td class="is-num">100%</td></tr></tfoot>
					</table>
				</div>
			</section>`;
	}

	bind_steps($el, view) {
		const t = POD_STEP_VIEWS[view];
		const groups = Object.fromEntries(((this.data.step_groups || {})[view] || []).map(g => [g.key, g]));
		const open = (key, prog, unit) => {
			const g = groups[key];
			if (!g) return;
			this.drill('registrations', `${t.title} · ${__(g.label)}${unit ? ` · ${unit}` : ''}`,
				{ step_group: `${view}:${key}`, units: g.by_unit, unit_on: prog || '' });
		};
		this.bind_click($el.find('.pod-rej.is-click'), (el) => open(String($(el).data('rg'))));
		$el.find('.pod-rej-table .pod-num').on('click', (e) => {
			const $a = $(e.currentTarget);
			open(String($a.data('rg')), $a.data('prog') ? String($a.data('prog')) : '', $a.data('unit') ? String($a.data('unit')) : '');
		});
	}

	// ── Ask AI (chat over the dashboard numbers; server: ai_chat.py) ──────────
	bind_ai($c) {
		this.ai_history = [];
		const $panel = $c.find('#pod-ai');
		const $q = $c.find('#pod-ai-q');
		const open = () => {
			$panel.prop('hidden', false);
			if (!this.ai_history.length) this.ai_render();
			setTimeout(() => $q.trigger('focus'), 50);
		};
		$c.find('#pod-ai-open').on('click', () => ($panel.prop('hidden') ? open() : $panel.prop('hidden', true)));
		$c.find('#pod-ai-close').on('click', () => $panel.prop('hidden', true));
		$c.find('#pod-ai-clear').on('click', () => { this.ai_history = []; this.ai_render(); $q.trigger('focus'); });
		$c.find('#pod-ai-send').on('click', () => this.ai_send());
		$q.on('keydown', (e) => {
			if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); this.ai_send(); }
			if (e.key === 'Escape') $panel.prop('hidden', true);
		});
		$c.find('#pod-ai-log').on('click', '.pod-ai-chip', (e) => {
			$q.val($(e.currentTarget).text());
			this.ai_send();
		});
	}

	// Model text is escaped before markdown, so it can never inject HTML.
	ai_md(text) {
		const safe = String(text || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
		const html = frappe.markdown ? frappe.markdown(safe) : `<p>${safe.replace(/\n/g, '<br>')}</p>`;
		// Tables scroll sideways inside the message instead of breaking words ("Fie ld"); numbers line up right.
		return html.replace(/<table/g, '<div class="pod-ai-tbl"><table').replace(/<\/table>/g, '</table></div>')
			.replace(/<td>(\s*[\d,.%+\-−]+\s*)<\/td>/g, '<td class="is-num">$1</td>');
	}

	ai_render(pending) {
		const $log = this.$root.find('#pod-ai-log');
		const tool_names = { get_dashboard_summary: __('Dashboard summary'), get_step_breakdown: __('Select / Reject steps'),
			get_status_counts: __('Status counts'), get_analytics: __('Analytics'),
			offline: __('Dashboard numbers (free offline mode, no AI)') };
		const used = (steps) => (steps || []).length
			? `<div class="pod-ai-used">${__('Looked up')}: ${(steps || []).map(s => this.esc(
				(tool_names[s.tool] || s.tool) + (s.input && (s.input.view || s.input.section) ? ` (${s.input.view || s.input.section})` : ''))).join(', ')}</div>` : '';
		if (!this.ai_history.length && !pending) {
			const ideas = [__('How many Test Select are there in each unit?'), __('Which step rejects the most applicants?'),
				__('Compare Recruiter Round Reject across units'), __('Top 5 job openings by number of applicants'),
				__('Offer Sent by unit this year'), __('Where do most applicants come from?'), __('Help')];
			$log.html(`<div class="pod-ai-empty">
				<p>${__('Ask about the hiring numbers — name a card, step or status, a unit and a period (e.g. "Test Reject in Health last month"). The answer uses the dates and units applied on the dashboard unless you name others.')}</p>
				<div class="pod-ai-chips">${ideas.map(i => `<button class="pod-ai-chip">${this.esc(i)}</button>`).join('')}</div>
			</div>`);
			return;
		}
		$log.html(this.ai_history.map(m => m.role === 'user'
			? `<div class="pod-ai-msg is-user">${this.esc(m.content)}</div>`
			: `<div class="pod-ai-msg is-ai ${m.error ? 'is-error' : ''} ${/\n\s*\|/.test(m.content || '') ? 'has-table' : ''}">${this.ai_md(m.content)}${used(m.steps)}</div>`).join('')
			+ (pending ? `<div class="pod-ai-msg is-ai is-pending"><span class="pod-ai-dots"><i></i><i></i><i></i></span> ${__('Looking up the numbers…')}</div>` : ''));
		$log.scrollTop($log[0].scrollHeight);
	}

	ai_send() {
		const $q = this.$root.find('#pod-ai-q');
		const q = String($q.val() || '').trim();
		if (!q || this.ai_busy) return;
		const history = this.ai_history.filter(m => !m.error).map(m => ({ role: m.role, content: m.content }));
		this.ai_history.push({ role: 'user', content: q });
		$q.val('');
		this.ai_busy = true;
		this.$root.find('#pod-ai-send').prop('disabled', true);
		this.ai_render(true);
		const f = this.filters || this.current_filters();
		const filters = { from_date: f.from_date || null, to_date: f.to_date || null };
		['units', 'subunits', 'locations', 'job_codes', 'job_openings', 'roles'].forEach(k => { filters[k] = f[k] || []; });
		frappe.call({
			method: 'ms_calendar.ms_calendar.page.pathways_overall_dashboard.ai_chat.ask',
			args: { question: q, history: JSON.stringify(history), filters: JSON.stringify(filters) },
			callback: (r) => {
				const m = r.message || {};
				this.ai_history.push(m.error
					? { role: 'assistant', content: m.message || __('Something went wrong.'), error: true }
					: { role: 'assistant', content: m.answer || '', steps: m.steps });
			},
			error: () => this.ai_history.push({ role: 'assistant', content: __('The request failed. Please try again.'), error: true }),
			always: () => {
				this.ai_busy = false;
				this.$root.find('#pod-ai-send').prop('disabled', false);
				this.ai_render();
				$q.trigger('focus');
			}
		});
	}

	// "Card guide": every card's definition in one place.
	open_guide() {
		const esc = (v) => this.esc(v);
		const head = this.top_defs();
		const d = new frappe.ui.Dialog({ title: __('Card guide — what each number means'), size: 'extra-large' });
		d.$wrapper.find('.modal-dialog').addClass('pod-modal-wide');
		d.$wrapper.find('.modal-dialog').addClass('modal-dialog-centered');
		d.$body.html(`<style>${POD_CSS}</style><div class="pod-root pod-guide">
			<p class="pod-muted" style="font-size:12.5px">${__('Every card counts applicants who are at that point <b>right now</b>, for the filters you applied (application date, programme, unit, sub-unit, location, job code, role, stage) and only for records you are allowed to see. Click any number on the dashboard to open the list behind it; click a name for the full applicant record.')}</p>
			<div class="pod-guide-sec">${__('Units')}</div>
			<div class="pod-guide-row"><b>${__('Where the numbers come from')}</b><span>${__('Every card adds up these Units (from each registration form\'s Unit field):')}
				${(this.data.units_in_scope || []).map(u => `<br><b>${esc(u.unit)}</b> — ${esc(__(u.program))} ${__('registrations')}`).join('')}
				<br>${__('Click any card: the popup opens with one card per unit (count and share) above the list; click a unit to see only its applicants. A unit is left out of a card when that unit has no such step (e.g. Compensation is tracked only for Field).')}</span></div>
			<div class="pod-guide-sec">${__('Headline')}</div>
			${head.map(h => `<div class="pod-guide-row"><b>${esc(h.label)}</b><span>${esc(h.desc)}</span></div>`).join('')}
			${(this.data.board || []).map(g => `
				<div class="pod-guide-sec">${esc(__(g.title))}</div>
				${g.items.flatMap(it => it.cards).map(c => `
					<div class="pod-guide-row"><b><i class="pod-dot" style="--c:${POD_TONES[c.tone] || POD_TONES.neutral}"></i>${esc(__(c.label))}</b>
					<span>${esc(c.desc)}<br><span class="pod-muted">${__('Units')}: ${esc((c.by_unit || []).map(u => u.unit).join(', ') || __('none in scope'))}</span></span></div>`).join('')}`).join('')}
			<div class="pod-guide-sec">${__('Colours')}</div>
			<div class="pod-guide-row"><b>${__('Colour key')}</b><span>
				<i class="pod-dot" style="--c:${POD_TONES.good}"></i>${__('positive outcome')} &nbsp;
				<i class="pod-dot" style="--c:${POD_TONES.bad}"></i>${__('rejected / declined')} &nbsp;
				<i class="pod-dot" style="--c:${POD_TONES.action}"></i>${__('needs action (marked "Action" when above 0)')} &nbsp;
				<i class="pod-dot" style="--c:${POD_TONES.time}"></i>${__('happening today')} &nbsp;
				<i class="pod-dot" style="--c:${POD_TONES.info}"></i>${__('in progress')}</span></div>
		</div>`);
		d.show();
	}

	drill_card(c) {
		this.drill(c.kind === 'card' ? 'card' : c.kind, __(c.label),
			{ card: c.key, date_label: c.date_label, units: c.by_unit });
	}

	// Highlight the date preset that matches the applied range.
	mark_preset() {
		const f = this.filters || {};
		this.$root.find('.pod-preset:not(.pod-rpreset)').each((_, b) => {
			const [a, z] = this.preset_range($(b).data('p'));
			$(b).toggleClass('is-on', (a || null) === (f.from_date || null) && (z || null) === (f.to_date || null));
		});
	}

	// ── stage mix (horizontal bars, status colours + labels) ───────────────
	render_stages() {
		const total = this.sum('registrations');
		const rows = (this.data.stages || []).map(s => ({ s, v: this.stage_total(s) }));
		const max = Math.max(1, ...rows.map(r => r.v));
		const $el = this.$root.find('#pod-stages');
		$el.html(rows.map(r => `
			<div class="pod-bar-row ${r.v ? 'is-click' : ''}" data-s="${this.esc(r.s)}">
				<div class="pod-bar-label"><span class="pod-dot" style="--c:${POD_STAGE_COLORS[r.s]}"></span>${this.esc(r.s)}</div>
				<div class="pod-bar-track"><div class="pod-bar" style="width:${Math.max(r.v ? 1.5 : 0, (r.v / max) * 100)}%;--c:${POD_STAGE_COLORS[r.s]}"></div></div>
				<div class="pod-bar-val"><b>${this.n(r.v)}</b> <span class="pod-muted">${this.pct(r.v, total)}%</span></div>
			</div>`).join(''));
		$el.find('.pod-bar-row.is-click').on('click', (e) => {
			const s = String($(e.currentTarget).data('s'));
			this.drill('registrations', s, { stage: s });
		});
	}

	// ── weekly trend (single series → no legend; hover tooltip) ───────────
	render_trend() {
		const $el = this.$root.find('#pod-trend');
		const pts = this.data.trend || [];
		if (!pts.length) { $el.html(`<div class="pod-empty">${__('No registrations in this period.')}</div>`); return; }
		const W = 640, H = 220, L = 46, R = 10, T = 12, B = 34;
		const max = Math.max(...pts.map(p => p[1]));
		const nice = (v) => { const m = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1)))); return Math.ceil(v / m) * m; };
		const top = nice(max);
		const bw = (W - L - R) / pts.length;
		const gap = Math.min(2, bw * 0.2);
		const y = (v) => T + (H - T - B) * (1 - v / top);
		const ticks = [0, top / 2, top];
		const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
		const every = Math.ceil(pts.length / 8);
		const bars = pts.map(([wk, v], i) => {
			const x = L + i * bw + gap / 2, w = Math.max(1, bw - gap), yy = y(v), h = (H - B) - yy;
			const rr = Math.min(4, w / 2, h);
			// rounded data-end (top), square at the baseline
			const d = `M${x},${H - B} V${yy + rr} Q${x},${yy} ${x + rr},${yy} H${x + w - rr} Q${x + w},${yy} ${x + w},${yy + rr} V${H - B} Z`;
			return `<g class="pod-tbar" data-i="${i}">
				<rect x="${L + i * bw}" y="${T}" width="${bw}" height="${H - B - T}" fill="transparent"></rect>
				<path d="${d}" fill="#2C5F8A"></path></g>`;
		}).join('');
		const labels = pts.map(([wk], i) => i % every ? '' :
			`<text x="${L + i * bw + bw / 2}" y="${H - B + 16}" text-anchor="middle" class="pod-axis">${this.esc(frappe.datetime.str_to_user(wk).slice(0, 5))}</text>`).join('');
		$el.html(`<svg viewBox="0 0 ${W} ${H}" class="pod-svg" role="img" aria-label="${__('Registrations per week')}">
			${ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="pod-grid"></line>
				<text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" class="pod-axis">${this.esc(compact.format(t))}</text>`).join('')}
			${bars}${labels}</svg>`);
		const $tip = this.$root.find('#pod-tip');
		$el.find('.pod-tbar').on('mousemove', (e) => {
			const [wk, v] = pts[$(e.currentTarget).data('i')];
			$tip.html(`<b>${this.esc(this.n(v))}</b> ${__('registrations')}<br><span class="pod-muted">${__('Week of')} ${this.esc(this.fmt_date(wk))}</span>`)
				.css({ display: 'block', left: e.clientX + 14, top: e.clientY + 14 });
		}).on('mouseleave', () => $tip.hide()).on('click', (e) => {
			$tip.hide();
			const [wk] = pts[$(e.currentTarget).data('i')];
			const end = frappe.datetime.add_days(wk, 6);
			const f = this.filters;
			const from = f.from_date && f.from_date > wk ? f.from_date : wk;
			const to = f.to_date && f.to_date < end ? f.to_date : end;
			this.drill('registrations', __('Registered week of {0}', [this.fmt_date(wk)]), { from_date: from, to_date: to });
		});
	}

	// ── programme funnel ───────────────────────────────────────────────────
	funnel_columns() {
		const num = (key, kind, opts = {}) => ({
			key, label: opts.label, sort: (r) => r[key] === null ? -1 : r[key],
			render: (r) => {
				const v = opts.get ? opts.get(r) : r[key];
				if (v === null || v === undefined) return `<span class="pod-zero">—</span>`;
				if (!v) return `<span class="pod-zero">0</span>`;
				return `<a class="pod-num ${opts.red ? 'is-red' : ''}" data-kind="${kind}" data-prog="${this.esc(r.program)}"
					data-stage="${this.esc(opts.stage || '')}" data-l="${this.esc(opts.label)}">${this.n(v)}</a>`;
			},
			csv: (r) => (opts.get ? opts.get(r) : r[key]) ?? ''
		});
		return [
			{ key: 'program', label: __('Programme'), render: (r) => this.program_pill(r.program), csv: (r) => r.program },
			num('registrations', 'registrations', { label: __('Registrations') }),
			num('applications', 'applications', { label: __('Application forms') }),
			num('new', 'registrations', { label: __('Awaiting screening'), stage: 'New', get: (r) => r.stages['New'] }),
			num('interviewed', 'interviews', { label: __('Interviewed (applicants)') }),
			num('interviews', 'interviews', { label: __('Interviews') }),
			num('feedback', 'feedback', { label: __('Feedback') }),
			num('pending', 'pending', { label: __('Feedback pending'), red: true }),
			num('offer', 'registrations', { label: __('Offer / Selected'), stage: 'Offer / Selected', get: (r) => r.stages['Offer / Selected'] }),
			num('rejected', 'registrations', { label: __('Not selected'), stage: 'Not selected', get: (r) => r.stages['Not selected'] }),
			{ key: 'conv', label: __('Conversion'), sort: (r) => this.pct(r.stages['Offer / Selected'], r.registrations),
				render: (r) => r.registrations ? `<b>${this.pct(r.stages['Offer / Selected'], r.registrations)}%</b>` : '<span class="pod-zero">—</span>',
				csv: (r) => r.registrations ? this.pct(r.stages['Offer / Selected'], r.registrations) + '%' : '' }
		];
	}

	render_funnel() {
		const rows = (this.data.funnel || []).map(r => Object.assign({}, r, {
			new: r.stages['New'], offer: r.stages['Offer / Selected'], rejected: r.stages['Not selected']
		}));
		const cols = this.funnel_columns();
		const $el = this.$root.find('#pod-funnel');
		this.sortable_table($el, cols, rows, { empty: __('You have no access to any programme.') });
		$el.off('click.podnum').on('click.podnum', '.pod-num', (e) => {
			const $a = $(e.currentTarget);
			const prog = String($a.data('prog'));
			const stage = String($a.data('stage') || '');
			this.drill(String($a.data('kind')), `${prog} · ${$a.data('l')}`, Object.assign({ programs: [prog] }, stage ? { stage } : {}));
		});
		this.$root.find('#pod-export-funnel').off('click').on('click', () => this.export_csv('pathways_programme_funnel', cols, rows));
	}

	// ── running tables ─────────────────────────────────────────────────────
	interview_columns() {
		return [
			this.id_col(),
			{ key: 'date', label: __('Date'), nw: true, render: (r) => this.esc(this.fmt_date(r.date)) },
			{ key: 'time', label: __('Time'), nw: true },
			{ key: 'program', label: __('Programme'), render: (r) => this.program_pill(r.program), csv: (r) => r.program },
			{ key: 'name', label: __('Applicant'), render: (r) => this.cand_link(r) },
			{ key: 'round', label: __('Round') },
			{ key: 'mode', label: __('Mode') },
			{ key: 'interviewer', label: __('Interviewer') },
			{ key: 'days', label: __('Days pending'), pending_only: true,
				render: (r) => r.days === '' ? '' : `<b class="${+r.days > 2 ? 'pod-red' : ''}">${this.esc(r.days)}</b>` },
			{ key: 'cancelled', label: __('Cancelled'), render: (r) => r.cancelled ? `<span class="pod-pill" style="--c:#B83232">${__('Cancelled')}</span>` : '' },
			{ key: 'status', label: __('Current status') },
			{ key: 'interview', label: __('Interview'), nw: true, render: (r) => this.doc_link(r.doctype, r.interview) }
		];
	}
	feedback_columns() {
		return [
			this.id_col(),
			{ key: 'submitted_on', label: __('Submitted'), nw: true, render: (r) => this.esc(this.fmt_dt(r.submitted_on)) },
			{ key: 'program', label: __('Programme'), render: (r) => this.program_pill(r.program), csv: (r) => r.program },
			{ key: 'name', label: __('Applicant'), render: (r) => this.cand_link(r) },
			{ key: 'doctype', label: __('Form') },
			{ key: 'result', label: __('Result'), render: (r) => this.result_pill(r.result) },
			{ key: 'by', label: __('By') },
			{ key: 'feedback', label: __('Record'), nw: true, render: (r) => this.doc_link(r.doctype, r.feedback) }
		];
	}
	reg_columns(with_form = false, date_label = '') {
		const cols = [
			this.id_col(),
			{ key: 'created', label: __('Applied on'), nw: true, render: (r) => this.esc(this.fmt_date(r.created)) },
			{ key: 'program', label: __('Programme'), render: (r) => this.program_pill(r.program), csv: (r) => r.program },
			{ key: 'name', label: __('Applicant'), render: (r) => this.cand_link(r) },
			{ key: 'email', label: __('Email') },
			{ key: 'phone', label: __('Phone'), nw: true },
			{ key: 'role', label: __('Role') },
			{ key: 'subunit', label: __('Sub-unit') },
			{ key: 'location', label: __('Location') },
			{ key: 'job_code', label: __('Job code'), nw: true },
			{ key: 'status', label: __('Status') },
			{ key: 'stage', label: __('Stage'), render: (r) => this.stage_pill(r.stage) }
		];
		if (date_label) {
			cols.splice(2, 0, { key: 'key_date', label: __(date_label), nw: true,
				render: (r) => `<b>${this.esc(this.fmt_date(r.key_date))}</b>` });
		}
		if (with_form) {
			cols.push({ key: 'form_date', label: __('Form submitted'), nw: true, render: (r) => this.esc(this.fmt_dt(r.form_date)) });
			cols.push({ key: 'form', label: __('Form'), nw: true, render: (r) => this.doc_link(r.form_doctype, r.form) });
		}
		return cols;
	}

	log_columns() {
		return [
			this.id_col(),
			{ key: 'changed_on', label: __('Changed on'), nw: true, render: (r) => this.esc(this.fmt_dt(r.changed_on)) },
			{ key: 'program', label: __('Programme'), render: (r) => this.program_pill(r.program), csv: (r) => r.program },
			{ key: 'name', label: __('Applicant'), render: (r) => this.cand_link(r) },
			{ key: 'previous_status', label: __('From') },
			{ key: 'new_status', label: __('To'), render: (r) => `<b>${this.esc(r.new_status)}</b>` },
			{ key: 'changed_by', label: __('Changed by') },
			{ key: 'reason', label: __('Reason') },
			{ key: 'status', label: __('Current status') }
		];
	}

	// Running tables page through the server (no row cap) — same engine as
	// the drilldowns, so every row in scope is reachable and exportable.
	// Interviews / Feedback tables have their own date filter (interview
	// date / submitted date). The top Application-date filter is not applied
	// to them; every other top filter is.
	range_tools(key) {
		const presets = [['all', __('All')], ['today', __('Today')], ['next7', __('Next 7 days')],
			['last7', __('Last 7 days')], ['month', __('This month')]];
		return `<div class="pod-range" data-range="${key}">
			<div class="pod-range-presets">${presets.map(([k, l]) =>
				`<button type="button" class="pod-preset pod-rpreset ${k === 'all' ? 'is-on' : ''}" data-rp="${k}">${l}</button>`).join('')}</div>
			<label class="pod-range-f">${__('From')} <input type="date" class="pod-range-from"></label>
			<label class="pod-range-f">${__('To')} <input type="date" class="pod-range-to"></label>
		</div>`;
	}

	range_of(key) {
		const $r = this.$root.find(`.pod-range[data-range="${key}"]`);
		return { date_from: $r.find('.pod-range-from').val() || null, date_to: $r.find('.pod-range-to').val() || null };
	}

	bind_range(key, draw) {
		const $r = this.$root.find(`.pod-range[data-range="${key}"]`);
		if ($r.data('bound')) return;
		$r.data('bound', 1);
		const today = frappe.datetime.get_today();
		const d = (n) => frappe.datetime.add_days(today, n);
		const ranges = {
			all: [null, null], today: [today, today], next7: [today, d(7)], last7: [d(-7), today],
			month: [frappe.datetime.month_start(), frappe.datetime.month_end()]
		};
		// A preset or a date is a single choice → apply straight away.
		$r.on('click', '.pod-rpreset', (e) => {
			const k = $(e.currentTarget).data('rp');
			const [a, b] = ranges[k];
			$r.find('.pod-range-from').val(a || '');
			$r.find('.pod-range-to').val(b || '');
			$r.find('.pod-rpreset').removeClass('is-on');
			$(e.currentTarget).addClass('is-on');
			draw();
		});
		$r.on('change', 'input[type=date]', () => { $r.find('.pod-rpreset').removeClass('is-on'); draw(); });
	}

	render_upcoming() {
		const draw = () => this.server_table(this.$root.find('#pod-upcoming'), 'all_interviews',
			Object.assign({ own_dates: 1 }, this.range_of('iv')),
			{ columns: this.interview_columns().filter(c => !c.pending_only), title: 'interviews',
				page_size: 50, compact: true, empty: __('No interviews in this date range.') });
		this.bind_range('iv', draw);
		draw();
	}

	render_feedback() {
		const draw = () => this.server_table(this.$root.find('#pod-feedback'), 'feedback',
			Object.assign({ own_dates: 1 }, this.range_of('fb')),
			{ columns: this.feedback_columns(), title: 'feedback_forms', page_size: 50, compact: true,
				empty: __('No feedback forms in this date range.') });
		this.bind_range('fb', draw);
		draw();
	}

	render_reg_table() {
		this.server_table(this.$root.find('#pod-reg'), 'registrations', {},
			{ columns: this.reg_columns(), title: 'registrations', empty: __('No registrations match these filters.') });
	}

	// ── generic sortable table ─────────────────────────────────────────────
	sortable_table($el, columns, rows, opts = {}) {
		const cols = columns.filter(c => !c.hidden);
		let sort_key = $el.data('pod-sort') || opts.default_sort || null;
		let dir = $el.data('pod-dir') || opts.default_dir || 1;
		const value_of = (c, r) => c.sort ? c.sort(r) : r[c.key];
		const draw = () => {
			let data = rows.slice();
			if (sort_key) {
				const c = cols.find(x => x.key === sort_key) || cols[0];
				data.sort((a, b) => {
					const x = value_of(c, a), y = value_of(c, b);
					if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
					return String(x ?? '').localeCompare(String(y ?? ''), undefined, { numeric: true }) * dir;
				});
			}
			if (!data.length) {
				$el.html(`<div class="pod-empty">${this.esc(opts.empty || __('Nothing to show.'))}</div>`);
				return;
			}
			$el.html(`<table class="pod-table"><thead><tr>${cols.map(c => `
				<th data-key="${c.key}" class="${c.key === sort_key ? 'is-sorted' : ''}">${this.esc(c.label)}
				<span class="pod-sort">${c.key === sort_key ? (dir === 1 ? '▲' : '▼') : '↕'}</span></th>`).join('')}
				</tr></thead><tbody>${data.map(r => `<tr>${cols.map(c =>
					`<td${c.nw ? ' class="nw"' : ''}${c.render ? '' : ` title="${this.esc(r[c.key])}"`}>${c.render ? c.render(r) : this.esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
		};
		$el.off('click.podsort').on('click.podsort', 'th', (e) => {
			const k = $(e.currentTarget).data('key');
			dir = sort_key === k ? -dir : 1;
			sort_key = k;
			$el.data('pod-sort', sort_key).data('pod-dir', dir);
			draw();
		});
		draw();
	}

	bind_candidate_links($el) {
		$el.off('click.podcand').on('click.podcand', '.pod-cand', (e) => {
			// Ctrl/Cmd/Shift-click on an Applicant ID → the browser opens its href.
			if (e.ctrlKey || e.metaKey || e.shiftKey) return;
			e.preventDefault();
			const prog = String($(e.currentTarget).data('prog') || '');
			const id = String($(e.currentTarget).data('id') || '');
			if (prog && id) this.open_candidate(prog, id);
		});
	}

	// ── server-paged table (no row cap) ────────────────────────────────────
	// Sorting, search and paging all run in SQL on the server; the browser
	// only ever holds one page. "Export CSV" downloads EVERY matching row
	// (streamed by the server through the same permission-scoped query).
	server_table($el, kind, extra = {}, opts = {}) {
		const f = Object.assign({}, this.filters, extra);
		const base = this.args(f, { kind });
		if (extra.stage) base.stage = extra.stage;
		if (extra.status !== undefined) base.status = extra.status;
		if (extra.card) base.card = extra.card;
		if (extra.step_group) base.step_group = extra.step_group;
		// One Headcount Plan number (unit / department / role + measure); the server rebuilds the rule from the plan.
		if (extra.hc) base.hc = extra.hc;
		['pipe', 'days_min', 'days_max'].forEach(k => { if (extra[k] !== undefined && extra[k] !== '') base[k] = extra[k]; });
		// One Analytics value (source / gender / age group …) — the server filters on the same expression it grouped by.
		if (extra.dim) { base.dim = extra.dim; base.dim_value = extra.dim_value === undefined ? '' : extra.dim_value; }
		if (extra.own_dates) {
			base.own_dates = 1;
			base.from_date = null;
			base.to_date = null;
			if (extra.date_from) base.date_from = extra.date_from;
			if (extra.date_to) base.date_to = extra.date_to;
		}
		const cols = opts.columns;
		const st = { page: 1, page_size: opts.page_size || 100, sort_by: opts.sort_by || null,
			sort_dir: opts.sort_dir || null, search: opts.search || '' };
		const seq = { n: 0 };
		$el.html(`
			<div class="pod-st-bar">
				<label class="pod-sbox">
					<span class="pod-sbox-ic" aria-hidden="true">
						<svg class="pod-sbox-glass" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
						<span class="pod-sbox-spin"></span>
					</span>
					<input type="text" class="pod-st-search" placeholder="${__('Search name, ID, email, role, location…')}" aria-label="${__('Search all rows')}">
				</label>
				<span class="pod-st-info pod-muted"></span>
				<span class="pod-st-tools">
					<button class="btn btn-default btn-xs pod-st-export">⬇ ${__('Export all (CSV)')}</button>
				</span>
			</div>
			<div class="pod-table-scroll ${opts.compact ? 'pod-short' : ''} ${opts.modal ? 'pod-dd-scroll' : ''} pod-st-body"></div>
			<div class="pod-st-pager">
				<span class="pod-st-size">${__('Rows per page')}
					<select>${[50, 100, 250, 500, 1000].map(n => `<option value="${n}" ${n === st.page_size ? 'selected' : ''}>${n}</option>`).join('')}</select>
				</span>
				<span class="pod-st-nav">
					<button class="btn btn-default btn-xs" data-go="first">«</button>
					<button class="btn btn-default btn-xs" data-go="prev">‹</button>
					<span>${__('Page')} <input type="number" min="1" class="pod-st-page"> <span class="pod-st-of"></span></span>
					<button class="btn btn-default btn-xs" data-go="next">›</button>
					<button class="btn btn-default btn-xs" data-go="last">»</button>
				</span>
			</div>`);
		const $body = $el.find('.pod-st-body');
		$el.find('.pod-st-search').val(st.search);
		let last_page = 1;

		const draw = (m) => {
			const rows = m.rows || [];
			st.page = m.page; st.sort_by = m.sort_by; st.sort_dir = m.sort_dir;
			last_page = Math.max(1, Math.ceil((m.total || 0) / st.page_size));
			const from = m.total ? (st.page - 1) * st.page_size + 1 : 0;
			$el.find('.pod-st-info').text(m.total
				? __('Rows {0}–{1} of {2}', [this.n(from), this.n(from + rows.length - 1), this.n(m.total)])
				: '');
			$el.find('.pod-st-page').val(st.page).attr('max', last_page);
			$el.find('.pod-st-of').text(__('of {0}', [this.n(last_page)]));
			$el.find('[data-go=first],[data-go=prev]').prop('disabled', st.page <= 1);
			$el.find('[data-go=next],[data-go=last]').prop('disabled', st.page >= last_page);
			$el.find('.pod-st-pager').toggle(last_page > 1 || st.page_size !== (opts.page_size || 100));
			$el.find('.pod-st-export').prop('disabled', !m.total);
			if (!rows.length) {
				$body.html(`<div class="pod-empty">${this.esc(st.search ? __('No rows match "{0}".', [st.search]) : (opts.empty || __('Nothing to show.')))}</div>`);
				return;
			}
			const sort_key = st.sort_by === 'status' && cols.some(c => c.key === 'stage') && !cols.some(c => c.key === 'status') ? 'stage' : st.sort_by;
			const up = st.sort_dir === 'asc';
			$body.html(`<table class="pod-table"><thead><tr>${cols.map(c => `
				<th data-key="${c.key}" class="${c.key === sort_key ? 'is-sorted' : ''}">${this.esc(c.label)}
				<span class="pod-sort">${c.key === sort_key ? (up ? '▲' : '▼') : '↕'}</span></th>`).join('')}
				</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(c =>
					`<td${c.nw ? ' class="nw"' : ''}${c.render ? '' : ` title="${this.esc(r[c.key])}"`}>${c.render ? c.render(r) : this.esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
			$body.scrollTop(0);
		};

		const fetch = () => {
			const my = ++seq.n;
			$el.addClass('pod-st-loading');
			frappe.call({
				method: POD_API + 'get_drilldown',
				args: Object.assign({}, base, {
					page: st.page, page_size: st.page_size, search: st.search,
					sort_by: st.sort_by, sort_dir: st.sort_dir
				}),
				callback: (r) => { if (my === seq.n) draw(r.message || {}); },
				always: () => { if (my === seq.n) $el.removeClass('pod-st-loading'); }
			});
		};

		$body.on('click', 'th', (e) => {
			let k = String($(e.currentTarget).data('key'));
			if (k === 'stage') k = 'status';
			st.sort_dir = st.sort_by === k && st.sort_dir === 'asc' ? 'desc' : 'asc';
			st.sort_by = k;
			st.page = 1;
			fetch();
		});
		// Search is one text box: run it once typing pauses (or on Enter).
		let timer = null;
		$el.find('.pod-st-search').on('input keydown', (e) => {
			clearTimeout(timer);
			const go = () => { st.search = e.currentTarget.value.trim(); st.page = 1; fetch(); };
			if (e.type === 'keydown') { if (e.key === 'Enter') go(); return; }
			timer = setTimeout(go, 450);
		});
		$el.find('[data-go]').on('click', (e) => {
			const g = $(e.currentTarget).data('go');
			st.page = g === 'first' ? 1 : g === 'prev' ? st.page - 1 : g === 'next' ? st.page + 1 : last_page;
			fetch();
		});
		$el.find('.pod-st-page').on('change', (e) => {
			st.page = Math.min(last_page, Math.max(1, parseInt(e.currentTarget.value, 10) || 1));
			fetch();
		});
		$el.find('.pod-st-size select').on('change', (e) => {
			st.page_size = parseInt(e.currentTarget.value, 10) || 100;
			st.page = 1;
			fetch();
		});
		$el.find('.pod-st-export').on('click', () => {
			const q = Object.assign({}, base, {
				search: st.search, sort_by: st.sort_by || '', sort_dir: st.sort_dir || '',
				title: opts.title || kind
			});
			const qs = Object.keys(q).filter(k => q[k] !== null && q[k] !== undefined)
				.map(k => `${encodeURIComponent(k)}=${encodeURIComponent(q[k])}`).join('&');
			const a = document.createElement('a');
			a.href = `/api/method/${POD_API}export_drilldown_csv?${qs}`;
			a.rel = 'noopener';
			document.body.appendChild(a);
			a.click();
			a.remove();
			frappe.show_alert({ message: __('Preparing CSV of every matching row…'), indicator: 'blue' }, 5);
		});
		this.bind_candidate_links($el);
		fetch();
	}

	// ── drilldown (level 1) ───────────────────────────────────────────────
	drill(kind, title, extra = {}) {
		let cols;
		if (kind === 'registrations') cols = this.reg_columns();
		else if (kind === 'card') cols = this.reg_columns(false, extra.date_label || '');
		else if (kind === 'applications') cols = this.reg_columns(true);
		else if (kind === 'feedback') cols = this.feedback_columns();
		else if (kind === 'status_log') cols = this.log_columns();
		else cols = this.interview_columns().filter(c => kind === 'pending' || !c.pending_only);
		// One card per unit on top (the split that used to sit on the
		// dashboard card): "All units" + each unit with its count and share.
		// Clicking a unit narrows the list below to that unit.
		const units = (extra.units || []).filter(u => u.value !== null && u.value !== undefined);
		const unit_on = extra.unit_on || '';
		const base = Object.assign({}, extra);
		const sort = extra.sort_by ? { sort_by: extra.sort_by, sort_dir: extra.sort_dir } : {};
		if (extra.search) sort.search = extra.search;
		if (extra.show_days) cols = cols.concat([{ key: 'days', label: __('In pipeline'), nw: true,
			render: (r) => r.days === '' ? '' : `<b class="pod-days">${this.esc(__('{0} days', [this.n(r.days)]))}</b>` }]);
		['units', 'unit_on', 'show_days', 'sort_by', 'sort_dir', 'search'].forEach(k => delete base[k]);
		const total = units.reduce((a, u) => a + (u.value || 0), 0);
		const d = new frappe.ui.Dialog({ title: this.esc(title), size: 'extra-large' });
		d.$wrapper.find('.modal-dialog').addClass('modal-dialog-centered pod-modal-wide');
		const ucard = (p, label, v) => `
			<button type="button" class="pod-dd-unit ${p === unit_on ? 'is-on' : ''}" data-p="${this.esc(p)}" ${v ? '' : 'disabled'}>
				<span class="pod-dd-unit-name">${this.esc(label)}</span>
				<span class="pod-dd-unit-v"><b>${this.n(v)}</b>${total ? `<small>${p ? this.pct(v, total) : 100}%</small>` : ''}</span>
			</button>`;
		d.$body.html(`<style>${POD_CSS}</style><div class="pod-root">
			${units.length > 1 ? `<div class="pod-dd-units">${ucard('', __('All units'), total)}${units.map(u => ucard(u.program, u.unit, u.value)).join('')}</div>` : ''}
			<div class="pod-dd"></div></div>`);
		const draw = (prog) => this.server_table(d.$body.find('.pod-dd'), kind,
			Object.assign({}, base, prog ? { programs: [prog] } : {}), Object.assign({ columns: cols, title, modal: true }, sort));
		d.$body.find('.pod-dd-unit').on('click', (e) => {
			const p = String($(e.currentTarget).data('p') || '');
			d.$body.find('.pod-dd-unit').removeClass('is-on');
			$(e.currentTarget).addClass('is-on');
			const u = units.find(x => x.program === p);
			d.set_title(this.esc(u ? `${title} · ${u.unit}` : title));
			draw(p);
		});
		draw(unit_on);
		d.show();
	}

	// ── candidate detail (level 2) ─────────────────────────────────────────
	// The applicant profile popup lives in public/js/applicant_profile.js —
	// one copy shared with the registration lists / forms. This page passes
	// itself as host so stage chips open its card lists and the timeline.
	open_candidate(program, id) {
		if (window.pathways_applicant_profile) {
			window.pathways_applicant_profile.open(program, id, this);
		} else {
			// applicant_profile.js not loaded on this site (app not fully
			// deployed yet) — fall back to this page's own popup.
			this.open_candidate_basic(program, id);
		}
	}

	open_candidate_basic(program, id) {
		frappe.call({
			method: POD_API + 'get_candidate_detail',
			args: { program, name: id },
			freeze: true,
			callback: (r) => {
				const c = r.message;
				if (!c) return;
				const esc = (v) => this.esc(v);
				const d = new frappe.ui.Dialog({ title: esc(`${c.name} · ${c.id}`), size: 'extra-large' });
				d.$wrapper.find('.modal-dialog').addClass('modal-dialog-centered pod-modal-wide');
				d.$body.html(`
					<style>${POD_CSS}</style>
					<div class="pod-root pod-detail">
						<div class="pod-detail-top">
							<div>${this.program_pill(c.program)} ${this.stage_pill(c.stage)} <span class="pod-muted">${esc(c.status)}</span></div>
							<span class="pod-detail-btns">
								<button class="btn btn-default btn-xs pod-to-tl">${__('View timeline')}</button>
								<a class="btn btn-default btn-xs" target="_blank" href="/app/${esc(c.route)}/${encodeURIComponent(c.id)}">${__('Open registration')} ↗</a>
							</span>
						</div>

						<div class="pod-sec">${__('Journey')}</div>
						<div class="pod-journey">
							${this.step(__('Registered'), true)}
							${c.applied === null ? '' : this.step(__('Application form'), c.applied)}
							${this.step(__('Interviewed'), c.interviews.some(i => !i.cancelled))}
							${this.step(__('Feedback'), c.feedback.length > 0)}
							${this.step(c.stage === 'Not selected' ? __('Not selected') : __('Offer / Selected'),
								['Offer / Selected', 'Not selected'].includes(c.stage), c.stage === 'Not selected')}
						</div>

						<div class="pod-sec">${__('Where on the pipeline')}</div>
						<div class="pod-chips">${(c.milestones || []).map(m => {
							const card = Object.values(this.cards_by_key || {}).find(x => x.label === m);
							const col = POD_TONES[(card || {}).tone] || POD_TONES.neutral;
							return `<span class="pod-pill" style="--c:${col}">${esc(__(m))}</span>`;
						}).join(' ') || `<span class="pod-muted">${__('No pipeline milestone yet')}</span>`}</div>

						<div class="pod-sec">${__('Status history')} (${(c.history || []).length})</div>
						${(c.history || []).length ? `<div class="pod-history">${c.history.map(h => `
							<div class="pod-hist-row">
								<span class="pod-hist-dot"></span>
								<div><b>${esc(h.from || __('(none)'))}</b> → <b>${esc(h.to)}</b>
									<div class="pod-muted">${esc(this.fmt_dt(h.on))}${h.by ? ' · ' + esc(h.by) : ''}${h.reason ? ' · ' + esc(h.reason) : ''}</div></div>
							</div>`).join('')}</div>` : `<div class="pod-muted">${__('No status changes logged yet')}</div>`}

						<div class="pod-sec">${__('Profile')}</div>
						<div class="pod-profile">${c.profile.map(p => `
							<div><div class="pod-muted">${esc(p.label)}</div><div class="pod-pv">${esc(p.value)}</div></div>`).join('')
							|| `<div class="pod-muted">${__('Nothing filled in')}</div>`}
						</div>

						<div class="pod-sec">${__('Forms on file')} (${c.forms.length})</div>
						<div class="pod-pdfs">${c.forms.map(f => `
							<a class="pod-pdf" target="_blank" href="/app/${esc(f.route)}/${encodeURIComponent(f.name)}">📄 ${esc(f.doctype)} · ${esc(f.name)}</a>`).join('')
							|| `<span class="pod-muted">${__('None')}</span>`}</div>

						<div class="pod-sec">${__('Interviews')} (${c.interviews.length})</div>
						<div class="pod-ivs">${c.interviews.map(i => `
							<div class="pod-iv ${i.cancelled ? 'is-cancelled' : ''}">
								<div class="pod-iv-round">${esc(i.round || __('Interview'))}</div>
								<div class="pod-muted">${[this.fmt_date(i.date) + (i.start ? ' ' + i.start : ''), i.mode, i.cancelled ? __('Cancelled') : ''].filter(Boolean).map(esc).join(' · ')}</div>
								${i.interviewer ? `<div class="pod-muted">${esc(i.interviewer)}</div>` : ''}
								<a class="pod-muted" target="_blank" href="/app/${esc(i.route)}/${encodeURIComponent(i.name)}">${esc(i.name)} ↗</a>
							</div>`).join('') || `<div class="pod-muted">${__('None')}</div>`}
						</div>

						<div class="pod-sec">${__('Feedback')} (${c.feedback.length})</div>
						${c.feedback.map(f => this.feedback_body_html(f)).join('') || `<div class="pod-muted">${__('No feedback yet')}</div>`}
					</div>`);
				d.$body.find('.pod-to-tl').on('click', () => {
					d.hide();
					this.open_timeline(c.program, c.id);
				});
				d.show();
			}
		});
	}

	// ── Timeline tab ───────────────────────────────────────────────────────
	// ── Guide tab: how to use this dashboard ───────────────────────────────
	render_guide_tab() {
		const $g = this.$root.find('#pod-guide-tab');
		if ($g.children().length) return;
		const esc = (v) => this.esc(v);
		// One section = title, short lead, term → meaning rows, optional action.
		const S = [
			{ id: 'dashboard', title: __('Dashboard'), go: 'dash', lead: __('The headline numbers and where every applicant is right now.'), rows: [
				[__('Top cards'), __('Total Applicants (100%) = New + Select + Reject + In Process + Offer Process + Joined — each applicant is in one card only, so the six add up to 100%. Select = cleared a round, next step not started; In Process = in a round with no result yet. Interview and feedback numbers are inside In Process.')],
				[__('Click a top card'), __('The cards below change to that group. Select and Reject show every round (CV, Test, Recruiter, Functional, Final) with a unit table and the exact statuses counted. Click it again, or Close, to hide them — at first only the top cards show.')],
				[__('View list'), __('Opens everyone in the chosen card, with one box per unit at the top.')],
				[__('Board cards'), __('Where applicants are now: screening, interviews, feedback, compensation & offer, onboarding. "Action" marks work waiting on the team.')]] },
			{ id: 'headcount', title: __('Headcount'), go: 'headcount', lead: __('The hiring plan for the year, per department, against offers and joining.'), rows: [
				[__('Filters'), __('Financial year (April – March, changes at once), Units and Departments, then Apply. The page filter bar does not apply on this tab; Reset goes back to all units and departments.')],
				[__('Applicants by department'), __('For each department: HC Plan, Total Applicants this year, where they are now (New, Select, Reject, In Process — same rules as the Dashboard top cards), Offer Accepted, Offer Declined and Total Joined. Pending = HC Plan − Total Joined (never below 0) = still to hire.')],
				[__('This year vs last year'), __('HC Plan, Total Applicants, Offer Accepted, Offer Declined, Total Joined and Pending for this year and last year side by side, with the change (▲ / ▼, green = better, red = worse). "Compare with" picks any other year. A year with no Headcount Plan shows — for HC Plan and Pending.')],
				[__('Cards'), __('Planned, Offers YTD, Joined YTD, Declines YTD, Open positions (planned − joined for each department, never below 0) and Not started (planned, no offer yet). Click a card to list the applicants or departments behind it.')],
				[__('Plan vs joined · Biggest gaps'), __('Light bar = planned, dark bar = joined. Click a unit to narrow the tab to it. Biggest gaps lists the departments with the most positions still open.')],
				[__('Plan table'), __('Unit → department with roles, planned, offers, joined, open and % filled, and a status: Not started, In progress, Filled, Over plan, Not in the plan or Plan only. Download Excel gives the same table in the team\'s summary layout.')],
				[__('Changing the plan'), __('Click an HC Plan number to open that unit\'s Headcount Plan form (one per year and unit, typed per department). All plans lists every plan. New roles from Job Openings appear under their department automatically.')],
				[__('How applicants are counted'), __('Application date inside the financial year, by the status they have today. Each applicant counts under the department on their registration; if that is empty, under the plan\'s only department or the department their role belongs to on Job Openings; otherwise under "Not in the plan".')]] },
			{ id: 'insights', title: __('Recruitment Analytics'), go: 'insights', lead: __('Management view of recruitment across all units, in two parts.'), rows: [
				[__('Filters'), __('Today, Yesterday, Last 7 / 30 / 90 days, All time, or any From / To dates (Custom), and one unit or All units. They apply to both parts and to the downloads (chart 3 always shows the financial year from April); the page filter bar does not apply on this tab.')],
				[__('Analytics & Hiring Funnel'), __('1 distribution across units (vs the average), 2 time to hire (application → offer, interview → offer, offer → IT team onboarding), 3 registration average and trend, 4 / 5 most and least applied unit with their jobs, 6 age groups, 7 recruiter performance.')],
				[__('Offer Stage Analytics'), __('1 offers per unit, 2 offer status (Offered / Accepted / Declined / Joined), 3 gender per unit, 4 median offer cycle, 5 source of information, 6 posting location (from the Offer Letter).')],
				[__('Reading a chart'), __('Each chart says what it shows, its (i) says how it is counted, and the Key point sums it up. Click a unit, job, bar or recruiter for the details behind it.')],
				[__('Which date counts'), __('Registrations, jobs and age groups: application date. Offers and time to hire: the day the offer was made. Recruiter performance: the day the status was changed.')],
				[__('Downloads'), __('Excel = every number, one sheet per chart (unit-wise and recruiter-wise). PPT = one slide per chart with editable charts. PDF = a report with every chart, its explanation and key point.')]] },
			{ id: 'timeline', title: __('Timeline'), go: 'timeline', lead: __('Every applicant\'s journey, start to end.'), rows: [
				[__('Six cards'), __('Click one to list that group below: Select, Reject, Offer process, Joined or New.')],
				[__('List tools'), __('Sort, programme, stage, status, still in pipeline / ended, and days in pipeline narrow the list further.')],
				[__('Click a name'), __('Opens the applicant\'s timeline: registration, every status change, interviews and feedback, in date order.')]] },
			{ id: 'filters', title: __('Filters'), lead: __('The bar at the top of every tab except Headcount (it has its own) and this Guide.'), rows: [
				[__('Applied from / To'), __('Application date range. The page opens on This year; the date buttons apply at once.')],
				[__('Units … Stage'), __('Tick one or more, or leave empty for all. Units narrow the Sub-unit, Job code and Job opening lists.')],
				[__('Job opening'), __('Matches applicants by the Job Opening link, the job code, or role + unit.')],
				[__('Apply / Reset'), __('Nothing changes until you press Apply. Reset clears every filter. Choices are remembered on this computer.')]] },
			{ id: 'ai', title: __('Ask AI'), lead: __('Ask about the numbers in plain words.'), action: `<button class="btn btn-primary btn-sm pod-gd-ai">${esc(__('Open Ask AI'))}</button>`, rows: [
				[__('Examples'), __('"How many Test Select in each unit?" · "Which step rejects the most?" · "Offer Sent in Health last month".')],
				[__('Scope'), __('Uses the filters above unless the question names other dates or units. Each answer ends with what it looked up.')],
				[__('Privacy'), __('Only counts are sent to the AI — never names, emails, phone numbers or interviewer comments.')]] },
			{ id: 'numbers', title: __('Reading the numbers'), lead: __('What the percentages and markers mean.'), rows: [
				[__('% on a card'), __('Share of Total Applicants in the selected period, unless the card says otherwise (step cards show the share of all Select / Reject).')],
				[__('Now vs reached'), __('Board and step cards count where applicants are now; the funnel counts everyone who got at least that far, even if rejected later.')],
				[__('— / not recorded'), __('That unit\'s form does not capture it.')],
				[__('Refresh'), __('Numbers are kept for up to 90 seconds (Analytics 10 minutes). Refresh fetches fresh ones.')]] }
		];
		const STAGES = [
			['New', __('Nobody has screened the CV yet.')],
			['In process', __('In the test or an interview round.')],
			['On hold', __('Kept on hold at any step.')],
			['Offer / Selected', __('Documents, fitment, compensation, offer, onboarding or joined.')],
			['Not selected', __('Any reject, regret, no show, offer declined, not joined, duplicate or blocklisted.')]
		];
		const steps = [
			[__('Choose the period'), __('Date buttons or Applied from / To.')],
			[__('Narrow it down'), __('Units, role, job opening … then Apply.')],
			[__('Read the cards'), __('Hover ⓘ for exactly what a card counts.')],
			[__('Open the list'), __('Click any number to see the applicants.')]
		];
		const X = pod_explain_data();
		const MADE = pod_made_data();
		const TYPES = pod_gx_types();
		const num = (i) => String(i).padStart(2, '0');
		const nav = S.map(x => ({ id: x.id, title: x.title }))
			.concat(X.map(x => ({ id: x.id, title: x.title })))
			.concat([{ id: 'made', title: __('How the charts are made') }, { id: 'stages', title: __('Stages') }]);
		// data-say = what the voice reads for that element (plain text; escaped in the attribute).
		const say = (parts) => esc(parts.filter(Boolean).join('. ').replace(/\.\./g, '.'));
		const listen_sec = `<button type="button" class="pod-gx-say pod-gx-say-sec" title="${esc(__('Read this section aloud'))}">${POD_GX_SPEAKER}${esc(__('Listen'))}</button>`;
		const head = (id, i, title, lead, right) => `
				<div class="pod-gd-head" data-say="${say([title, lead])}" data-label="${esc(title)}">
					<div><span class="pod-gd-num">${num(i)}</span><h3>${esc(title)}</h3>
						<p>${esc(lead)}</p></div>
					<div class="pod-gd-head-tools">${right || ''}${listen_sec}</div>
				</div>`;
		const section = (x, i) => `
			<section class="pod-gd-sec" id="pod-gd-${x.id}">
				${head(x.id, i + 1, x.title, x.lead, x.go ? `<a class="pod-gd-go" data-go="${x.go}">${esc(__('Open {0}', [x.title]))} →</a>` : (x.action || ''))}
				<dl class="pod-gd-dl">${x.rows.map(([t, d]) => `<dt data-say="${say([t, d])}" data-label="${esc(t)}">${esc(t)}</dt><dd>${esc(d)}</dd>`).join('')}</dl>
			</section>`;
		const item = (it) => `
			<article class="pod-gx-item" data-label="${esc(it.name)}"
				data-say="${say([it.name, __('What it shows') + ': ' + it.shows, __('How it is made') + ': ' + it.how, __('How to read it') + ': ' + it.read])}">
				<div class="pod-gx-top">${pod_gx_icon(it.type)}
					<div class="pod-gx-name"><b>${esc(it.name)}</b><span class="pod-gx-type">${esc(TYPES[it.type] || '')}</span></div>
					<button type="button" class="pod-gx-say pod-gx-say-one" title="${esc(__('Listen to this'))}" aria-label="${esc(__('Listen to {0}', [it.name]))}">${POD_GX_SPEAKER}</button>
				</div>
				<dl class="pod-gx-dl">
					<dt>${esc(__('What it shows'))}</dt><dd>${esc(it.shows)}</dd>
					<dt>${esc(__('How it is made'))}</dt><dd>${esc(it.how)}</dd>
					<dt>${esc(__('How to read it'))}</dt><dd>${esc(it.read)}</dd>
				</dl>
			</article>`;
		const xsection = (x, i) => `
			<section class="pod-gd-sec" id="pod-gd-${x.id}">
				${head(x.id, i, x.title, x.lead)}
				${x.groups.map(g => `<div class="pod-gx-group">
					<div class="pod-gx-group-head"><h4>${esc(g.title)}</h4>${g.go ? `<a class="pod-gd-go" data-go="${g.go}">${esc(__('Open'))} →</a>` : ''}</div>
					<div class="pod-gx-grid">${g.items.map(item).join('')}</div>
				</div>`).join('')}
			</section>`;
		const made = (i) => `
			<section class="pod-gd-sec" id="pod-gd-made">
				${head('made', i, __('How the charts are made'), __('The path every number takes, from the registration form to the chart on your screen.'))}
				<ol class="pod-gx-flow">${MADE.flow.map(([t, d], n) => `<li data-say="${say([__('Step {0}', [n + 1]), t, d])}" data-label="${esc(t)}"><span>${n + 1}</span><b>${esc(t)}</b><small>${esc(d)}</small></li>`).join('')}</ol>
				<div class="pod-gx-sub">${esc(__('Kinds of chart'))}</div>
				<table class="pod-table pod-gx-tbl"><thead><tr><th>${esc(__('Chart'))}</th><th>${esc(__('Used for'))}</th><th>${esc(__('How to read it'))}</th></tr></thead>
					<tbody>${MADE.types.map(([k, t, use, read]) => `<tr data-say="${say([t, __('Used for') + ': ' + use, read])}" data-label="${esc(t)}"><td>${pod_gx_icon(k)}${esc(t)}</td><td>${esc(use)}</td><td>${esc(read)}</td></tr>`).join('')}</tbody></table>
				<div class="pod-gx-sub">${esc(__('The maths, with an example'))}</div>
				<table class="pod-table pod-gx-tbl"><thead><tr><th>${esc(__('Measure'))}</th><th>${esc(__('Worked out as'))}</th><th>${esc(__('Example'))}</th></tr></thead>
					<tbody>${MADE.maths.map(([t, f, ex]) => `<tr data-say="${say([t, f, __('For example') + ': ' + ex])}" data-label="${esc(t)}"><td>${esc(t)}</td><td>${esc(f)}</td><td>${esc(ex)}</td></tr>`).join('')}</tbody></table>
			</section>`;
		const tts_ok = 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';
		const rates = [[0.8, '0.8×'], [0.9, '0.9×'], [1, '1×'], [1.15, '1.15×'], [1.3, '1.3×']];
		const player = tts_ok ? `
			<div class="pod-gx-player" id="pod-gx-player">
				<button type="button" class="btn btn-primary btn-sm pod-gx-all">${POD_GX_SPEAKER}${esc(__('Listen to the whole guide'))}</button>
				<button type="button" class="btn btn-default btn-sm pod-gx-pause" disabled>${esc(__('Pause'))}</button>
				<button type="button" class="btn btn-default btn-sm pod-gx-stop" disabled>${esc(__('Stop'))}</button>
				<label for="pod-gx-rate">${esc(__('Speed'))}</label>
				<select id="pod-gx-rate">${rates.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
				<label for="pod-gx-voice">${esc(__('Voice'))}</label>
				<select id="pod-gx-voice"></select>
				<span class="pod-gx-status" aria-live="polite">${esc(__('Click Listen on any section or card to hear it explained.'))}</span>
			</div>` : `
			<div class="pod-gx-player"><span class="pod-gx-nosupport">${esc(__('Read aloud is not available in this browser. Use Chrome or Edge to hear the guide.'))}</span></div>`;
		$g.html(`
			${player}
			<header class="pod-gd-hero">
				<div>
					<div class="pod-gd-eyebrow">${esc(__('User guide'))}</div>
					<h2>${esc(__('Pathways Overall Dashboard'))}</h2>
					<p>${esc(__('One view of recruitment across all units. Every number comes from the Application Status on each unit\'s registration form, and only for the applicants you are allowed to see.'))}</p>
				</div>
				<div class="pod-gd-units">${['Field', 'Health', 'Grants', 'Azim Premji Scholarship', 'Enablers'].map(u => `<span>${esc(u)}</span>`).join('')}</div>
			</header>
			<ol class="pod-gd-steps">${steps.map(([t, d], i) => `<li><span>${i + 1}</span><div><b>${esc(t)}</b><small>${esc(d)}</small></div></li>`).join('')}</ol>
			<div class="pod-gd-body">
				<nav class="pod-gd-nav" aria-label="${esc(__('On this page'))}">
					<div class="pod-gd-nav-title">${esc(__('On this page'))}</div>
					${nav.map(n => `<a data-to="${n.id}">${esc(n.title)}</a>`).join('')}
					<button class="btn btn-default btn-xs pod-gd-cards" title="${esc(__('What every card on the dashboard counts'))}">${esc(__('Card guide'))}</button>
				</nav>
				<div class="pod-gd-main">
					${S.map(section).join('')}
					${X.map((x, i) => xsection(x, S.length + 1 + i)).join('')}
					${made(S.length + X.length + 1)}
					<section class="pod-gd-sec" id="pod-gd-stages">
						${head('stages', S.length + X.length + 2, __('Stages'), __('Every Application Status belongs to one stage. The Stage filter and the pills in every list use these.'))}
						<table class="pod-table pod-gd-stage-tbl"><thead><tr><th>${esc(__('Stage'))}</th><th>${esc(__('Means'))}</th></tr></thead>
							<tbody>${STAGES.map(([st, d]) => `<tr data-say="${say([st, d])}" data-label="${esc(__(st))}"><td>${this.stage_pill(__(st))}</td><td>${esc(d)}</td></tr>`).join('')}</tbody></table>
					</section>
				</div>
			</div>`);
		this.bind_guide_voice($g);
		$g.find('.pod-gd-go').on('click', (e) => this.show_tab(String($(e.currentTarget).data('go'))));
		$g.find('.pod-gd-ai').on('click', () => { this.show_tab('dash'); this.$root.find('#pod-ai-open').trigger('click'); });
		$g.find('.pod-gd-cards').on('click', () => { if (this.data) this.open_guide(); });
		$g.find('.pod-gd-nav a').on('click', (e) => {
			const el = $g.find(`#pod-gd-${$(e.currentTarget).data('to')}`)[0];
			if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
	}

	// Guide read-aloud: the whole guide, one section or one card / chart. Every
	// element with data-say is one stop; the one being read is highlighted.
	bind_guide_voice($g) {
		const $p = $g.find('#pod-gx-player');
		if (!$p.length) return;
		const esc = (v) => this.esc(v);
		const $status = $p.find('.pod-gx-status'), $pause = $p.find('.pod-gx-pause'), $stop = $p.find('.pod-gx-stop');
		const $voice = $p.find('#pod-gx-voice'), $rate = $p.find('#pod-gx-rate');
		const idle = __('Click Listen on any section or card to hear it explained.');
		const $hero = $g.find('.pod-gd-hero > div').first();
		$hero.attr('data-label', __('Introduction')).attr('data-say', [__('Pathways Overall Dashboard user guide'), $hero.find('p').text()].join('. '));
		const stops = ($scope) => $scope.find('[data-say]').toArray().map(el => ({ el, label: el.dataset.label || '', text: el.dataset.say || '' }));
		let last = null;
		const mark = (el) => {
			if (el === last) return;
			$g.find('.is-speaking').removeClass('is-speaking');
			last = el;
			if (!el) return;
			el.classList.add('is-speaking');
			const r = el.getBoundingClientRect();
			if (r.top < 130 || r.bottom > window.innerHeight - 30) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
		};
		const fill_voices = () => {
			const vs = this.tts.voices(), cur = this.tts.voice();
			$voice.html(vs.length
				? vs.map(v => `<option value="${esc(v.name)}" ${cur && v.name === cur.name ? 'selected' : ''}>${esc(v.name)} (${esc(v.lang)})</option>`).join('')
				: `<option value="">${esc(__('Browser default'))}</option>`);
		};
		if (this.tts) this.tts.stop(true);
		this.tts = new PodSpeaker((ev, q) => {
			if (ev === 'voices') { fill_voices(); return; }
			if (ev === 'item') {
				mark(q.el);
				$status.html(`${esc(__('Reading {0} of {1}', [q.n + 1, q.total]))}: <b>${esc(q.label)}</b>`);
				$pause.prop('disabled', false).text(__('Pause'));
				$stop.prop('disabled', false);
			} else if (ev === 'paused') {
				$status.html(`${esc(__('Paused'))}: <b>${esc(q ? q.label : '')}</b>`);
				$pause.text(__('Resume'));
			} else if (ev === 'end') {
				mark(null);
				$status.text(idle);
				$pause.prop('disabled', true).text(__('Pause'));
				$stop.prop('disabled', true);
			}
		});
		fill_voices();
		$rate.val(String(this.tts.rate));
		if ($rate.val() === null) $rate.val('1');
		// A new speed / voice takes effect at once: the current piece starts again with it.
		const restart = () => { if (this.tts.state === 'playing') { this.tts.pause(); this.tts.resume(); } };
		$rate.on('change', () => { this.tts.set_rate(parseFloat($rate.val()) || 1); restart(); });
		$voice.on('change', () => { this.tts.set_voice(String($voice.val() || '')); restart(); });
		$p.find('.pod-gx-all').on('click', () => this.tts.play([{ el: $hero[0], label: __('Introduction'), text: $hero.attr('data-say') }].concat(stops($g.find('.pod-gd-main')))));
		$pause.on('click', () => (this.tts.state === 'paused' ? this.tts.resume() : this.tts.pause()));
		$stop.on('click', () => this.tts.stop());
		$g.find('.pod-gx-say-sec').on('click', (e) => this.tts.play(stops($(e.currentTarget).closest('.pod-gd-sec'))));
		$g.find('.pod-gx-say-one').on('click', (e) => {
			const el = $(e.currentTarget).closest('[data-say]')[0];
			if (el) this.tts.play([{ el, label: el.dataset.label || '', text: el.dataset.say || '' }]);
		});
	}

	// ── Voice commands (2026-12-01)─────────────────────────────────────────
	// Click the mic, say e.g. "open headcount", "show Field", "last 90 days",
	// "compare with 2023-24", "download Excel", "ask how many joined". The
	// browser turns speech into text (Chrome / Edge: Web Speech API, which
	// sends the audio to the browser's speech service); pod_voice_parse()
	// turns the text into page actions — nothing is sent to our server.
	bind_voice($c) {
		const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
		this.voice_ok = !!(SR && window.isSecureContext);
		const $btn = $c.find('#pod-voice');
		const $in = $c.find('#pod-voice-text');
		$c.find('#pod-voice-help').on('click', () => this.voice_help());
		if (!this.voice_ok) {
			$btn.addClass('is-off').attr('title', !SR
				? __('Speaking needs Google Chrome or Microsoft Edge — you can still type a command')
				: __('Speaking needs a secure (https) address — you can still type a command'));
		}
		// Mic button: open the command bar and listen (or stop when already listening).
		$btn.on('click', () => {
			if (this.voice_on) { this.voice_stop(); return; }
			this.voice_open();
			if (this.voice_ok) this.voice_start();
		});
		// Typing: Enter (or Go) runs what is in the box, Esc closes the bar.
		$in.on('input', () => { this.voice_typed = true; });
		$in.on('keydown', (e) => {
			if (e.key === 'Enter') { e.preventDefault(); this.voice_submit(); }
			else if (e.key === 'Escape') { e.preventDefault(); this.voice_close(); }
		});
		$c.find('#pod-voice-go').on('click', () => this.voice_submit());
		$c.find('#pod-voice-close').on('click', () => this.voice_close());
		// Leaving the page stops the microphone.
		if (frappe.router && frappe.router.on) frappe.router.on('change', () => this.voice_close());
	}

	// Command bar under the tabs: state, mic level, a text box (speech fills it; typing works too), Go, ✕.
	voice_open() {
		const $c = this.$root;
		this.voice_typed = false;
		$c.find('#pod-voice-text').val('');
		$c.find('#pod-voice-bar').prop('hidden', false);
		this.voice_bubble(null);
		this.voice_state(this.voice_ok ? 'listen' : 'type');
		setTimeout(() => $c.find('#pod-voice-text').trigger('focus'), 30);
	}

	voice_close() {
		this.voice_stop();
		this.$root.find('#pod-voice-bar').prop('hidden', true);
	}

	voice_state(kind, text = '') {
		const label = {
			listen: __('Listening… speak now'),
			type: this.voice_ok ? __('Type a command and press Enter') : __('Speaking is not available in this browser — type a command and press Enter'),
			warn: text, idle: text || __('Click the mic to speak again, or type and press Enter')
		}[kind];
		this.$root.find('#pod-voice-bar').attr('data-state', kind);
		this.$root.find('#pod-voice-state').html(`${kind === 'listen' ? '<span class="pod-voice-dot"></span>' : ''}<span>${this.esc(label)}</span>`);
	}

	// Enter / Go: run what is in the box.
	voice_submit() {
		const txt = String(this.$root.find('#pod-voice-text').val() || '').trim();
		if (!txt) { this.$root.find('#pod-voice-text').trigger('focus'); return; }
		this.voice_done = true;
		this.voice_stop();
		this.voice_finish([txt]);
	}

	// Run a command; on success close the bar, otherwise keep it open so the text can be fixed.
	voice_finish(alts) {
		const ok = this.voice_run(alts);
		if (ok) this.$root.find('#pod-voice-bar').prop('hidden', true);
		else {
			this.voice_state('idle', __('Not a command I know — change the text and press Enter, or click the mic to try again'));
			this.$root.find('#pod-voice-text').val(alts[0] || '').trigger('focus');
		}
	}

	voice_start() {
		const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
		const rec = new SR();
		rec.lang = 'en-IN';
		rec.interimResults = true;
		rec.continuous = false;
		rec.maxAlternatives = 3;
		this.voice_rec = rec;
		this.voice_on = true;
		this.voice_done = false;
		this.voice_heard = '';
		const $in = this.$root.find('#pod-voice-text');
		this.$root.find('#pod-voice').addClass('is-on').attr('aria-pressed', 'true').find('.pod-voice-label').text(__('Stop'));
		this.voice_state('listen');
		this.voice_meter_start();
		rec.onresult = (e) => {
			const res = e.results[e.results.length - 1];
			this.voice_heard = res[0].transcript;
			// What is being said shows in the box as it is said (unless the user started typing).
			if (!this.voice_typed) $in.val(this.voice_heard);
			if (!res.isFinal || this.voice_typed) return;
			this.voice_done = true;
			this.voice_stop();
			// Try each alternative the browser heard; the first that is a command wins.
			this.voice_finish(Array.from(res).map(a => a.transcript));
		};
		rec.onerror = (e) => {
			if (e.error === 'aborted') return;
			const msg = {
				'not-allowed': __('Microphone blocked — click the lock icon in the address bar, allow Microphone, and try again. You can also type the command.'),
				'service-not-allowed': __('Microphone blocked for this site — allow it in the browser, or type the command.'),
				'no-speech': __('Didn\'t hear anything — check the microphone, or type the command and press Enter.'),
				'audio-capture': __('No microphone found — plug one in, or type the command.'),
				network: __('The browser\'s speech service could not be reached (needs internet). Type the command and press Enter.')
			}[e.error] || __('Voice stopped ({0}) — type the command and press Enter.', [e.error]);
			this.voice_err = msg;
		};
		rec.onend = () => {
			this.voice_on = false;
			this.voice_meter_stop();
			this.$root.find('#pod-voice').removeClass('is-on').attr('aria-pressed', 'false').find('.pod-voice-label').text(__('Voice'));
			if (this.voice_done) return;
			// Speech ended without a final result: run what was heard so far, if anything.
			if (this.voice_heard && !this.voice_typed) { this.voice_done = true; this.voice_finish([this.voice_heard]); return; }
			if (!this.$root.find('#pod-voice-bar').prop('hidden')) this.voice_state(this.voice_err ? 'warn' : 'idle', this.voice_err || '');
			this.voice_err = null;
		};
		try { rec.start(); } catch (err) { rec.onend(); }
	}

	voice_stop() {
		if (this.voice_rec && this.voice_on) {
			try { this.voice_rec.abort(); } catch (err) { /* already stopped */ }
		}
		this.voice_meter_stop();
	}

	// Microphone level bar: shows whether the mic hears anything at all (the usual reason
	// "Listening…" never ends is a muted / wrong input device).
	voice_meter_start() {
		const $bar = this.$root.find('#pod-voice-meter');
		if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !(window.AudioContext || window.webkitAudioContext)) return;
		const started = Date.now();
		let loud = false;
		navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
			if (!this.voice_on) { stream.getTracks().forEach(t => t.stop()); return; }
			const ctx = new (window.AudioContext || window.webkitAudioContext)();
			const an = ctx.createAnalyser();
			an.fftSize = 512;
			ctx.createMediaStreamSource(stream).connect(an);
			const buf = new Uint8Array(an.fftSize);
			this.voice_meter = { stream, ctx };
			const tick = () => {
				if (!this.voice_meter) return;
				an.getByteTimeDomainData(buf);
				let peak = 0;
				for (let i = 0; i < buf.length; i++) peak = Math.max(peak, Math.abs(buf[i] - 128));
				const lvl = Math.min(1, peak / 64);
				$bar.css('width', `${Math.round(lvl * 100)}%`);
				if (lvl > 0.06) loud = true;
				if (!loud && Date.now() - started > 4000 && this.voice_on && !this.voice_heard) {
					this.voice_state('warn', __('No sound from the microphone — check it is not muted and the right input is chosen in system settings. You can type the command.'));
					loud = true;     // say it once
				}
				this.voice_meter.raf = requestAnimationFrame(tick);
			};
			tick();
		}).catch(() => { /* permission is reported by the speech error */ });
	}

	voice_meter_stop() {
		const m = this.voice_meter;
		this.voice_meter = null;
		if (!m) return;
		cancelAnimationFrame(m.raf);
		m.stream.getTracks().forEach(t => t.stop());
		try { m.ctx.close(); } catch (e) { /* closed */ }
		this.$root.find('#pod-voice-meter').css('width', '0');
	}

	// The small box under the tabs: what was heard / what happened. html = null hides it.
	voice_bubble(html, cls = '', hide_after = 0) {
		const $b = this.$root.find('#pod-voice-bubble');
		clearTimeout(this.voice_timer);
		if (html === null) { $b.prop('hidden', true); return; }
		$b.attr('class', `pod-voice-bubble ${cls}`).html(html).prop('hidden', false);
		if (hide_after) this.voice_timer = setTimeout(() => $b.prop('hidden', true), hide_after);
	}

	voice_run(alts) {
		const units = [...new Set([...((this.data || {}).options || {}).units || [], ...((this.hc || {}).options || {}).units || []])];
		let cmd = null, heard = alts[0] || '';
		for (const t of alts) {
			const c = pod_voice_parse(t, units);
			if (c.ok) { cmd = c; heard = t; break; }
		}
		const said = `<span class="pod-voice-heard">“${this.esc(heard)}”</span>`;
		// Not a page command but a real sentence (2+ words): it is a question — send it to Ask AI.
		if (!cmd && heard.trim().split(/\s+/).length >= 2) {
			this.voice_ask(heard.trim());
			this.voice_bubble(`<span class="pod-voice-ok">✓</span>${said}<span>${__('Sent to Ask AI')}</span>`, 'is-ok', 4500);
			return true;
		}
		if (!cmd) {
			this.voice_bubble(`${said}<span>${__('Not a command I know.')}</span>
				<button class="btn btn-xs btn-default pod-voice-ask">${__('Ask AI this')}</button>
				<button class="btn btn-xs btn-default pod-voice-list">${__('What can I say?')}</button>`, 'is-warn', 9000);
			const $b = this.$root.find('#pod-voice-bubble');
			$b.find('.pod-voice-ask').on('click', () => { this.voice_bubble(null); this.voice_ask(heard); });
			$b.find('.pod-voice-list').on('click', () => { this.voice_bubble(null); this.voice_help(); });
			return false;
		}
		const done = [];
		const $c = this.$root;
		const click = (sel) => { const $x = $c.find(sel).filter(':visible').first(); if ($x.length) { $x.trigger('click'); return true; } return false; };

		if (cmd.help) { this.voice_help(); done.push(__('Showing what you can say')); }
		if (cmd.close) {
			if (window.cur_dialog && window.cur_dialog.display) window.cur_dialog.hide();
			else $c.find('#pod-ai').prop('hidden', true);
			done.push(__('Closed'));
		}
		if (cmd.ask !== null && cmd.ask !== undefined) { this.voice_ask(cmd.ask); done.push(cmd.ask ? __('Asking AI') : __('Opened Ask AI')); }

		// Tab: said, or implied (a financial year / compare → Headcount; a date range on Headcount / Guide → Dashboard).
		let tab = cmd.tab;
		if (!tab && (cmd.fy || cmd.cmp_fy)) tab = 'headcount';
		if (!tab && cmd.preset && ['headcount', 'guide'].includes(this.tab)) tab = 'dash';
		if (tab === 'headcount' && $c.find('.pod-tab[data-tab="headcount"]').prop('hidden')) {
			this.voice_bubble(`${said}<span>${__('The Headcount tab is not available for you.')}</span>`, 'is-warn', 6000);
			return true;
		}
		const moved = tab && tab !== this.tab;
		if (moved) this.show_tab(tab);
		if (moved || (tab && !cmd.card)) done.push(__('Opened {0}', [$c.find(`.pod-tab[data-tab="${tab}"]`).text().trim()]));
		const on_hc = this.tab === 'headcount';

		// Recruitment Analytics has its own period / unit filters and two parts (offer / funnel).
		if (this.tab === 'insights' && this.ins) {
			const ins = this.ins, avail = (ins.d && ins.d.units_available) || [];
			const low = heard.toLowerCase();
			let reload = !!cmd.refresh;
			if (cmd.units.length || cmd.all_units) {
				const u = cmd.all_units ? null : avail.find(a => cmd.units.includes(a.label));
				ins.state.unit = u ? u.key : '';
				reload = true;
				done.push(u ? __('Unit: {0}', [u.label]) : __('All units'));
			}
			if (['last30', 'last90'].includes(cmd.preset)) {
				ins.state.preset = cmd.preset;
				[ins.state.from, ins.state.to] = ins.range(cmd.preset);
				reload = true;
				done.push(cmd.preset === 'last30' ? __('Last 30 days') : __('Last 90 days'));
			}
			if (/offer/.test(low)) ins.state.part = 'offer';
			else if (/funnel|hiring|recruiter|time to hire|age/.test(low)) ins.state.part = 'funnel';
			if (cmd.refresh) done.push(__('Refreshing'));
			if (reload) ins.load(!!cmd.refresh); else ins.draw();
			this.voice_bubble(`<span class="pod-voice-ok">✓</span>${said}<span>${this.esc(done.join(' · '))}</span>`, 'is-ok', 4500);
			return true;
		}

		// Units (and "all units") — the Headcount tab's own filter there, the page filter elsewhere.
		if (cmd.units.length || cmd.all_units) {
			if (on_hc && this.hc_ms) {
				const allowed = ((this.hc || {}).options || {}).units;
				const keep = cmd.all_units ? [] : cmd.units.filter(u => !allowed || allowed.includes(u));
				this.hc_ms.units.setVal(keep);
				this.hc_ms.depts.clear();
				this.hc_state.units = keep;
				this.hc_state.depts = [];
				if (!cmd.fy && !cmd.cmp_fy) this.load_hc();
			} else if (this.ms.units) {
				const allowed = ((this.data || {}).options || {}).units || [];
				this.ms.units.setVal(cmd.all_units ? [] : cmd.units.filter(u => allowed.includes(u)));
				this.cascade('units');
				if (!cmd.preset) this.load(this.current_filters());
			}
			done.push(cmd.all_units ? __('All units') : __('Units: {0}', [cmd.units.join(', ')]));
		}
		if (cmd.preset && !on_hc && click(`.pod-preset[data-p="${cmd.preset}"]:not(.pod-rpreset)`)) done.push($c.find(`.pod-preset[data-p="${cmd.preset}"]`).first().text());
		if (cmd.fy || cmd.cmp_fy) {
			if (cmd.fy && this.hc_state) { this.hc_state.fy = cmd.fy; this.hc_cmp_fy = null; done.push(__('Financial year {0}', [cmd.fy])); }
			if (cmd.cmp_fy) { this.hc_cmp_fy = cmd.cmp_fy === 'last' ? null : cmd.cmp_fy; done.push(__('Compared with FY {0}', [cmd.cmp_fy === 'last' ? __('last year') : cmd.cmp_fy])); }
			if (this.hc_ms) this.load_hc();     // the tab draws itself on first open; afterwards reload
			if (cmd.cmp_fy) setTimeout(() => { const el = $c.find('#pod-hc-cmp-panel')[0]; if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 900);
		}
		if (cmd.card) {
			const shown = this.voice_card(cmd.card, cmd.list);
			done.push(shown || __('That card is not on the dashboard'));
		}
		if (cmd.refresh) { click(on_hc ? '#pod-hc-refresh' : '#pod-refresh'); done.push(__('Refreshing')); }
		if (cmd.expand !== null) {
			const want_closed = cmd.expand === 'collapse';
			if (on_hc && this.hc && !!this.hc_closed.size !== want_closed) click('#pod-hc-apps-expand');
			done.push(want_closed ? __('Collapsed all') : __('Expanded all'));
		}
		if (cmd.excel) {
			const sel = !on_hc ? null : cmd.excel === 'compare' ? '#pod-hc-cmp-xlsx' : cmd.excel === 'plan' ? '#pod-hc-xlsx' : '#pod-hc-apps-xlsx';
			if (sel && click(sel)) done.push(__('Downloading Excel'));
			else done.push(__('Excel download is on the Headcount tab — say "open headcount" first'));
		}
		if (cmd.scroll) {
			const el = $c.find(cmd.scroll === 'compare' ? '#pod-hc-cmp-panel' : '#pod-hc-apps-panel')[0];
			if (el) { el.scrollIntoView({ behavior: 'smooth', block: 'start' }); done.push(__('Scrolled')); }
		}
		this.voice_bubble(`<span class="pod-voice-ok">✓</span>${said}<span>${this.esc(done.join(' · '))}</span>`, 'is-ok', 4500);
		return true;
	}

	// One top card of the Dashboard tab: show its cards below (same as clicking it), or its list.
	// Returns what was done, or '' when the card isn't there.
	voice_card(view, list) {
		const d = (this.top_by_view || {})[view];
		if (!d) return '';
		if (list && view !== 'all') {
			if (this.open_top) this.open_top(d.k, d.label, { units: d.units });
			return __('Opened the {0} list', [d.label]);
		}
		if (view === 'all') {
			if (list && this.open_top) { this.open_top(d.k, d.label, {}); return __('Opened the {0} list', [d.label]); }
			this.view = 'none';
		} else this.view = view;
		const $el = this.$root.find('#pod-cards');
		$el.find('.pod-kpi').each((_, k) => {
			const on = !!this.top_by_view[this.view] && $(k).data('k') === this.top_by_view[this.view].k;
			$(k).toggleClass('is-on', on);
			if ($(k).is('[aria-pressed]')) $(k).attr('aria-pressed', String(on));
		});
		this.render_board();
		this.count_up(this.$root.find('#pod-board'));
		setTimeout(() => { const b = this.$root.find('#pod-board')[0]; if (b && this.view !== 'none') b.scrollIntoView({ behavior: 'smooth', block: 'start' }); }, 150);
		return view === 'all' ? __('All cards') : __('Showing {0}', [d.label]);
	}

	voice_ask(q) {
		const $panel = this.$root.find('#pod-ai');
		if ($panel.prop('hidden')) this.$root.find('#pod-ai-open').trigger('click');
		if (q) {
			this.$root.find('#pod-ai-q').val(q);
			this.ai_send();
		}
	}

	voice_help() {
		const rows = [
			[__('Open a tab'), __('"open headcount", "recruitment analytics", "go to timeline", "dashboard", "guide"')],
			[__('Units'), __('"show Field", "only Health and Grants", "open headcount for Field", "all units"')],
			[__('Dates (Dashboard tabs)'), __('"this month", "last 30 days", "last 90 days", "this year", "all time"')],
			[__('Headcount year'), __('"financial year 2024-25", "year 2025"')],
			[__('Compare'), __('"compare with last year", "compare with 2023-24"')],
			[__('Tables'), __('"collapse all", "expand all", "download Excel", "download comparison Excel", "download plan Excel"')],
			[__('Dashboard cards'), __('"open total select", "show rejected", "in process", "offer process", "total joined", "new applicants", "total select list" (opens the names)')],
			[__('Questions'), __('Anything else you say is sent to Ask AI, e.g. "how many test select in each unit", "ask which step rejects the most"')],
			[__('Other'), __('"refresh", "open ask AI", "close"')]
		];
		frappe.msgprint({
			title: __('Voice commands'),
			wide: true,
			message: `<p class="text-muted">${__('Click the mic and speak — your words appear in the box and run by themselves when you stop. Or type the command in the box and press Enter. You can join them: "open headcount for Field and compare with 2023-24". Indian English works best; Chrome or Edge only.')}</p>
				<table class="table table-bordered" style="font-size:13px">${rows.map(([a, b]) => `<tr><td style="width:180px"><b>${a}</b></td><td>${b}</td></tr>`).join('')}</table>
				<p class="text-muted" style="font-size:12px">${__('The browser turns your voice into text using its own speech service (Google for Chrome, Microsoft for Edge). Nothing you say is stored by this dashboard.')}</p>`
		});
	}

	show_tab(tab) {
		// The old Analytics and Hiring Funnel tabs (removed 2026-12-01) live on in Recruitment Analytics (2026-12-03).
		if (tab === 'analytics' || tab === 'funnel') tab = 'insights';
		this.tab = tab;
		const $c = this.$root;
		$c.find('.pod-tab').each((_, b) => {
			const on = $(b).data('tab') === tab;
			$(b).toggleClass('is-on', on).attr('aria-selected', on ? 'true' : 'false');
		});
		$c.find('.pod-pane').each((_, p) => { p.hidden = $(p).data('pane') !== tab; });
		// The Guide has nothing to filter; Headcount (year / units / departments) and Recruitment
		// Analytics (period / unit) have their own filters, so the page filter bar steps aside on those.
		$c.find('.pod-filters').prop('hidden', ['guide', 'headcount', 'insights'].includes(tab));
		if (tab === 'guide') this.render_guide_tab();
		else if (this.tts) this.tts.stop();
		if (tab === 'insights') {
			this.ins = this.ins || new PodInsights(this, $c.find('#pod-ins'));
			this.ins.show();
		}
		if (tab === 'headcount' && this.data && (this.hc_dirty || !this.hc)) this.render_hc_tab();
		if (tab === 'timeline' && this.tl_dirty && this.data) this.render_tl_list();
		if (tab === 'funnel' && this.fun_dirty && this.data) this.render_funnel_tab();
		if (tab === 'analytics' && this.an_dirty && this.data) this.render_analytics();
	}

	// Every applicant in scope (same filters, paged / searched on the
	// server), full width. Clicking a name opens that applicant's timeline
	// in a centred popup.
	//
	// The list's own bar narrows it further without touching the top
	// filters: Sort by, Programme, Stage and Status. Each is a single choice,
	// so it applies at once. Options only offer what the top filters allow,
	// and Status lists the statuses actually present (with counts).
	// Timeline tab cards: the Dashboard's top cards (Total + the five that add up to it). A click
	// shows that group in the timeline list below (click again = everyone).
	render_tl_cards(tl) {
		const $el = this.$root.find('#pod-tl-cards');
		const defs = this.top_defs();   // Total + the six cards that add up to it
		$el.html(`<div class="pod-headline is-six is-seven">${defs.map((d, i) => this.card_html(d, i, tl.view)).join('')}</div>`);
		this.bind_click($el.find('.pod-kpi.is-click'), (el) => {
			const d = defs[+$(el).data('i')];
			tl.view = d.view === tl.view ? 'all' : d.view;
			tl.status = '';
			this.render_tl_list();
		});
	}

	render_tl_list() {
		this.tl_dirty = false;
		const $tools = this.$root.find('#pod-tl-tools');
		const f = this.filters || {};
		const progs = (this.data.units_in_scope || []).map(u => u.program);
		const stages = (f.stages || []).length ? f.stages : (this.data.stages || []);
		const tl = this.tl_state = Object.assign({ sort: 'created:desc', program: '', stage: '', status: '', pipe: '', days: '', view: 'all' },
			this.tl_state || {});
		this.render_tl_cards(tl);
		if (tl.program && !progs.includes(tl.program)) tl.program = '';
		if (tl.stage && !stages.includes(tl.stage)) tl.stage = '';
		// A blank status is sent as "(blank)" ('' means "all statuses").
		const statuses = () => {
			const n = {};
			(this.data.status_rows || []).forEach(r => {
				if ((tl.program && r.program !== tl.program) || (tl.stage && r.stage !== tl.stage)) return;
				const k = r.raw || '(blank)';
				n[k] = (n[k] || 0) + r.count;
			});
			return Object.entries(n).sort((a, b) => b[1] - a[1]);
		};
		if (tl.status && !statuses().some(([s]) => s === tl.status)) tl.status = '';
		const sorts = [['created:desc', __('Newest applied first')], ['created:asc', __('Oldest applied first')],
			['days:desc', __('Longest in pipeline first')], ['days:asc', __('Shortest in pipeline first')],
			['name:asc', __('Name A → Z')], ['name:desc', __('Name Z → A')], ['status:asc', __('Status A → Z')],
			['program:asc', __('Programme')], ['role:asc', __('Role A → Z')], ['location:asc', __('Location A → Z')]];
		const opt = (v, l, sel) => `<option value="${this.esc(v)}" ${v === sel ? 'selected' : ''}>${this.esc(l)}</option>`;
		const active = ['program', 'stage', 'status', 'pipe', 'days'].filter(k => tl[k]).length + (tl.view !== 'all' ? 1 : 0);
		$tools.html(`
			<label class="pod-tl-tool"><span>${__('Sort by')}</span>
				<select data-k="sort">${sorts.map(([v, l]) => opt(v, l, tl.sort)).join('')}</select></label>
			<label class="pod-tl-tool"><span>${__('Programme')}</span>
				<select data-k="program">${opt('', __('All programmes'), tl.program)}${progs.map(p => opt(p, this.unit_of(p) === p ? __(p) : `${__(p)} (${this.unit_of(p)})`, tl.program)).join('')}</select></label>
			<label class="pod-tl-tool"><span>${__('Stage')}</span>
				<select data-k="stage">${opt('', __('All stages'), tl.stage)}${stages.map(s => opt(s, __(s), tl.stage)).join('')}</select></label>
			<label class="pod-tl-tool pod-tl-tool-wide"><span>${__('Status')}</span>
				<select data-k="status">${opt('', __('All statuses'), tl.status)}${statuses().map(([s, n]) =>
					opt(s, `${s} · ${this.n(n)}`, tl.status)).join('')}</select></label>
			<label class="pod-tl-tool"><span>${__('Pipeline')}</span>
				<select data-k="pipe">${opt('', __('Everyone'), tl.pipe)}${opt('open', __('Still in pipeline'), tl.pipe)}${opt('ended', __('Ended (joined / not selected)'), tl.pipe)}</select></label>
			<label class="pod-tl-tool"><span>${__('Days in pipeline')}</span>
				<select data-k="days">${opt('', __('Any'), tl.days)}${POD_DAY_RANGES.map(([v, l]) => opt(v, l, tl.days)).join('')}</select></label>
			${active ? `<button type="button" class="btn btn-default btn-xs pod-tl-clear">${__('Clear {0} filter(s)', [active])}</button>` : ''}`);
		$tools.find('select').on('change', (e) => {
			const k = String($(e.currentTarget).data('k'));
			tl[k] = e.currentTarget.value;
			// a different programme / stage has its own statuses
			if (k === 'program' || k === 'stage') tl.status = '';
			this.render_tl_list();
		});
		$tools.find('.pod-tl-clear').on('click', () => {
			Object.assign(tl, { program: '', stage: '', status: '', pipe: '', days: '', view: 'all' });
			this.render_tl_list();
		});

		const extra = {};
		// The card picked above the table (Timeline cards).
		let kind = 'registrations';
		const vw = POD_TL_VIEWS[tl.view];
		if (vw && vw.stages) {
			const page = (this.filters || {}).stages || [];
			extra.stages = page.length ? vw.stages.filter(x => page.includes(x)) : vw.stages;
			// Nothing left after the page's Stage filter → ask for a stage outside it (= no rows).
			if (!extra.stages.length) { extra.stages = page; extra.stage = vw.stages[0]; }
		}
		if (vw && vw.card) { kind = 'card'; extra.card = vw.card; }
		if (vw && vw.step_group) extra.step_group = vw.step_group;
		if (tl.program) extra.programs = [tl.program];
		if (tl.stage) extra.stage = tl.stage;
		if (tl.status !== '') extra.status = tl.status;
		if (tl.pipe) extra.pipe = tl.pipe;
		if (tl.days) {
			const [a, b] = tl.days.split('-');
			extra.days_min = a;
			if (b) extra.days_max = b;
		}
		const [sort_by, sort_dir] = tl.sort.split(':');
		// keep the search text across re-draws
		const search = this.$root.find('#pod-tl-list .pod-st-search').val() || '';
		const $el = this.$root.find('#pod-tl-list');
		const cols = [
			this.id_col(),
			{ key: 'name', label: __('Applicant'), render: (r) => this.cand_link(r) },
			{ key: 'program', label: __('Programme'), render: (r) => this.program_pill(r.program), csv: (r) => r.program },
			{ key: 'role', label: __('Role') },
			{ key: 'location', label: __('Location') },
			{ key: 'status', label: __('Status') },
			{ key: 'stage', label: __('Stage'), render: (r) => this.stage_pill(r.stage) },
			{ key: 'created', label: __('Applied on'), nw: true, render: (r) => this.esc(this.fmt_date(r.created)) },
			{ key: 'days', label: __('In pipeline'), nw: true,
				render: (r) => r.days === '' ? '' : `<b class="pod-days ${+r.days > 30 && r.stage !== 'Not selected' ? 'is-long' : ''}">${this.esc(__('{0} days', [this.n(r.days)]))}</b>` }
		];
		this.server_table($el, kind, extra, { columns: cols, title: 'applicants', page_size: 50,
			sort_by, sort_dir, search, empty: __('No applicants match these filters.') });
		$el.find('.pod-st-search').val(search);
		// Here a name opens the timeline, not the detail popup (the page-wide
		// handler on the root would open that, so stop the click here).
		$el.off('click.podcand').on('click.podcand', '.pod-cand', (e) => {
			e.preventDefault();
			e.stopPropagation();
			this.open_timeline(String($(e.currentTarget).data('prog') || ''), String($(e.currentTarget).data('id') || ''));
		});
	}

	// "Days in pipeline" + "Offer update" charts on the Hiring Funnel tab, for
	// the page filters (same permission-scoped server queries):
	//   • 4 headline numbers (avg days, still in pipeline, waiting > 30 days, ended);
	//   • "Days in pipeline" — stacked columns per age bucket: still in the
	//     pipeline (dark blue) vs ended (light blue), legend on top, totals on
	//     the columns, hover for the split;
	//   • "Average days by current stage" — one bar per stage, in the stage
	//     colours, with the number of people beside it.
	// Every number / bar / segment opens its list in a popup.
	render_tl_charts(extra) {
		const $c = this.$root.find('#pod-tl-charts');
		const tl = null;
		const args = this.args(Object.assign({}, this.filters, extra.programs ? { programs: extra.programs } : {}));
		['stage', 'status', 'pipe', 'days_min', 'days_max'].forEach(k => { if (extra[k] !== undefined && extra[k] !== '') args[k] = extra[k]; });
		const my = this.tl_chart_seq = (this.tl_chart_seq || 0) + 1;
		$c.addClass('pod-st-loading');
		frappe.call({
			method: POD_API + 'get_pipeline_stats',
			args,
			callback: (r) => { if (my === this.tl_chart_seq && r.message) this.draw_tl_charts($c, r.message); },
			always: () => { if (my === this.tl_chart_seq) $c.removeClass('pod-st-loading'); }
		});
		// Offer update charts below, same filters.
		const $o = this.$root.find('#pod-tl-offers').addClass('pod-st-loading');
		frappe.call({
			method: POD_API + 'get_offer_stats',
			args,
			callback: (r) => { if (my === this.tl_chart_seq && r.message) this.draw_offer_charts($o, r.message, tl); },
			always: () => { if (my === this.tl_chart_seq) $o.removeClass('pod-st-loading'); }
		});
	}

	// ── Offer update (below the pipeline charts) ───────────────────────────
	// Everyone who has been made an offer, within the same filters: offers
	// per unit, where each offer stands, gender, median days from application
	// to offer, how they heard about the opening and the posting state.
	// Clicking a unit's bars filters the list to that programme.
	draw_offer_charts($o, s, tl) {
		const esc = (v) => this.esc(v);
		const units = (s.units || []).filter(u => u.offers);
		const set = (patch) => {
			const u = units.find(x => x.program === patch.program);
			this.drill('card', `${__('Offers')} · ${u ? u.unit : patch.program}`, { card: 'reach_offer', programs: [patch.program] });
		};
		const box = (title, sub, body, legend = '', tip = '') => `
			<div class="pod-tl-chart">
				<div class="pod-tl-chart-head">
					<div><div class="pod-tl-chart-title">${esc(title)} ${this.info_html(tip)}</div>
						<div class="pod-panel-sub">${esc(sub)}</div></div>
					${legend}
				</div>${body}</div>`;
		const legend = (series) => `<div class="pod-legend">${series.map(x =>
			`<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`).join('')}</div>`;
		const empty = `<div class="pod-empty">${__('No offers for these filters.')}</div>`;
		const cats = units.map(u => ({ key: u.program, label: u.unit }));

		// 1. number of offers per unit (one series → no legend)
		const c1 = units.length ? this.svg_bars(cats, [{ key: 'offers', label: __('Offers'), color: 'var(--pipe-open)' }],
			units.map(u => ({ offers: u.offers }))) : empty;

		// 2. where each offer stands (validated order: green · amber · blue · red)
		const OC = { joined: POD_TONES.good, awaiting: POD_TONES.time, accepted: '#256ABF', declined: POD_TONES.bad };
		const s2 = (s.groups || []).map(g => ({ key: g.key, label: __(g.label), color: OC[g.key] }));
		const c2 = units.length ? this.svg_bars(cats, s2, units) : empty;

		// 3. gender (violet · aqua · yellow); a unit whose form has no gender field is marked
		const s3 = [{ key: 'Female', label: __('Female'), color: '#6250D6' }, { key: 'Male', label: __('Male'), color: '#1BAF7A' },
			{ key: 'Other', label: __('Other'), color: '#EDA100' }];
		const gunits = units.filter(u => u.has_gender);
		const not_given = gunits.reduce((a, u) => a + ((u.gender || {})['Not given'] || 0), 0);
		const c3 = gunits.length ? this.svg_bars(gunits.map(u => ({ key: u.program, label: u.unit })), s3, gunits.map(u => u.gender || {}))
			+ `<div class="pod-tl-note pod-muted">${[not_given ? __('{0} offers have no gender filled in', [this.n(not_given)]) : '',
				units.some(u => !u.has_gender) ? __('Not captured on the form: {0}', [units.filter(u => !u.has_gender).map(u => u.unit).join(', ')]) : '']
				.filter(Boolean).map(esc).join(' · ')}</div>` : empty;

		// 4. median days from application to offer (dot per unit)
		const munits = units.filter(u => u.median_days !== null);
		const estimated = munits.some(u => (u.median_from_history || 0) < (u.median_n || 0));
		const c4 = munits.length ? this.svg_dots(munits.map(u => ({ key: u.program, label: u.unit })), munits.map(u => u.median_days))
			+ (estimated ? `<div class="pod-tl-note pod-muted">${esc(__('Where no status change to an offer is recorded yet, the day the record was last updated is used — so these are estimates until changes are logged.'))}</div>` : '')
			: empty;

		// 5. how they heard about the opening (donut, top 4 + Other)
		const SC = ['#2A78D6', '#EB6834', '#1BAF7A', '#EDA100'];
		const src = (s.sources || []).map((x, i) => Object.assign({}, x, { color: x.label === 'Other' ? '#8A96A3' : SC[i] }));
		const c5 = src.length ? this.svg_donut(src) : empty;

		// 6. posting location by state (map of India, drawn once the shapes load)
		const c6 = s.total ? `<div class="pod-india"><div class="pod-empty">${__('Loading map…')}</div></div>` : empty;

		$o.html(`
			<div class="pod-offers-head">
				<div class="pod-tl-chart-title">${__('Offer update')}</div>
				<div class="pod-panel-sub">${esc(__('{0} applicants have been made an offer, within the filters above · click a unit\'s bars to list its offers', [this.n(s.total)]))}</div>
			</div>
			<div class="pod-grid-3">
				${box(__('Number of offers'), __('Per unit'), c1, '', __('Applicants whose status is at offer or beyond: offer made, accepted, declined, onboarding, joined.'))}
				${box(__('Offer status'), __('Where each offer stands now'), c2, legend(s2), __('Joined = joined or ERP ID stage. Awaiting reply = offer sent. Accepted = accepted / addendum / pre-joining / IT email. Declined / did not join = offer declined or not joined.'))}
				${box(__('Gender'), __('Of the applicants made an offer'), c3, legend(s3))}
				${box(__('Median days to offer'), __('From application date to offer, per unit'), c4, '', __('Half the offers took fewer days than this, half took more. The offer day is when the Application Status first changed to an offer status.'))}
				${box(__('Source of information'), __('How they heard about the opening'), c5)}
				${box(__('Posting location — state'), __('Offers per state · darker = more offers · hover a state'), c6, '', __('The state comes from the Location on the registration (e.g. "Itki, Ranchi, Jharkhand, India" → Jharkhand). Map boundaries: DataMeet, following the Survey of India.'))}
			</div>`);

		// interactions: hover tooltips + click a unit to filter the list
		const $tip = this.$root.find('#pod-tip');
		const tipon = (e, html) => $tip.html(html).css({ display: 'block', left: e.clientX + 14, top: e.clientY + 14 });
		$o.find('[data-tip-html]').on('mousemove', (e) => tipon(e, $(e.currentTarget).attr('data-tip-html')))
			.on('mouseleave', () => $tip.hide());
		$o.find('[data-cat]').on('click', (e) => { $tip.hide(); set({ program: String($(e.currentTarget).data('cat')) }); });
		if (s.total) this.india_map($o.find('.pod-india'), s.states || [], tipon, $tip);
	}

	// Map of India by state (official Survey of India boundaries, via
	// DataMeet), shaded on one blue ramp by number of offers, count on each
	// state that has any. Non-state buckets (not given / all states / other)
	// are listed underneath.
	india_map($el, states, tipon, $tip, noun = __('offers')) {
		const esc = (v) => this.esc(v);
		const key = (v) => String(v || '').toLowerCase().replace(/&/g, 'and').replace(/\s+islands?$/, '').replace(/\s+/g, ' ').trim();
		if (!POD_INDIA_MAP) {
			POD_INDIA_MAP = fetch(POD_INDIA_URL, { credentials: 'same-origin' })
				.then(r => (r.ok ? r.json() : Promise.reject(r.status)))
				.catch((e) => { POD_INDIA_MAP = null; throw e; });
		}
		POD_INDIA_MAP.then((geo) => {
			if (!$el.closest('body').length) return;            // redrawn meanwhile
			const n = {};
			states.forEach(x => { n[key(x.state)] = x.n; });
			const shapes = geo.states || [];
			const max = Math.max(1, ...shapes.map(sh => n[key(sh.name)] || 0));
			const ramp = ['#CDE2FB', '#9EC5F4', '#6DA7EC', '#3987E5', '#1C5CAB'];
			const step = (v) => (v ? Math.min(4, Math.floor((v / max) * 5 - 1e-9)) : -1);
			const paths = shapes.map(sh => {
				const v = n[key(sh.name)] || 0;
				const st = step(v);
				return `<path d="${sh.d}" fill="${st < 0 ? 'var(--border)' : ramp[st]}" class="pod-state"
					data-tip-html="${esc(`<b>${esc(sh.name)}</b>: ${esc(this.n(v))} ${esc(noun)}`)}"></path>`;
			}).join('');
			const labels = shapes.filter(sh => n[key(sh.name)]).map(sh => {
				const v = n[key(sh.name)];
				return `<text x="${sh.cx}" y="${sh.cy + 4}" text-anchor="middle" class="pod-state-n ${step(v) >= 3 ? 'is-dark' : ''}">${esc(this.n(v))}</text>`;
			}).join('');
			const known = new Set(shapes.map(sh => key(sh.name)));
			const extra = states.filter(x => !known.has(key(x.state)));
			$el.html(`<svg viewBox="0 0 ${geo.w} ${geo.h}" class="pod-india-svg" role="img" aria-label="${esc(__('{0} by state, map of India', [noun]))}">${paths}${labels}</svg>
				<div class="pod-tile-legend"><span class="pod-muted">${__('Fewer')}</span>${ramp.map(c => `<i style="background:${c}"></i>`).join('')}<span class="pod-muted">${__('More')}</span></div>
				${extra.length ? `<div class="pod-tl-note pod-muted">${extra.map(x => `${esc(__(x.state))}: ${esc(this.n(x.n))}`).join(' · ')}</div>` : ''}
				<div class="pod-map-credit">${__('Map')}: <a href="https://github.com/datameet/maps" target="_blank" rel="noopener">DataMeet India community</a>
					(<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noopener">CC BY 4.0</a>), ${__('Survey of India boundaries')}</div>`);
			$el.find('[data-tip-html]').on('mousemove', (e) => tipon(e, $(e.currentTarget).attr('data-tip-html')))
				.on('mouseleave', () => $tip.hide());
		}).catch(() => {
			$el.html(`<div class="pod-empty">${__('Could not load the map.')}</div>`);
		});
	}

	// Grouped columns: one group per category, one bar per series, 2px gap
	// between bars, value on top, rounded data end. Hover a group for all its
	// values; the group carries data-cat for click-to-filter.
	svg_bars(cats, series, rows) {
		const esc = (v) => this.esc(v);
		const W = 420, H = 230, L = 34, R = 6, T = 18, B = 42;
		const ph = H - T - B;
		const max = Math.max(1, ...rows.flatMap(r => series.map(x => +r[x.key] || 0)));
		const nice = (v) => { const m = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1)))); const f = v / m;
			return (f <= 1 ? 1 : f <= 1.25 ? 1.25 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * m; };
		const top = nice(max);
		const band = (W - L - R) / Math.max(1, cats.length);
		const inner = Math.min(band * 0.78, series.length * 34);
		const bw = Math.max(3, inner / series.length - 2);
		const y = (v) => T + ph * (1 - v / top);
		const bar = (x, v, color) => {
			const yy = y(v), h = T + ph - yy;
			if (h <= 0) return '';
			const r = Math.min(3, bw / 2, h);
			return `<path d="M${x},${T + ph} V${yy + r} Q${x},${yy} ${x + r},${yy} H${x + bw - r} Q${x + bw},${yy} ${x + bw},${yy + r} V${T + ph} Z" fill="${color}"></path>`;
		};
		const wrap = (label, cx) => {
			const words = String(label).split(' ');
			const lines = [''];
			words.forEach(w => { if ((lines[lines.length - 1] + ' ' + w).trim().length > 13 && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = (lines[lines.length - 1] + ' ' + w).trim(); });
			return `<text x="${cx}" y="${T + ph + 14}" text-anchor="middle" class="pod-axis">${lines.slice(0, 2).map((l, i) =>
				`<tspan x="${cx}" dy="${i ? 12 : 0}">${esc(l)}</tspan>`).join('')}</text>`;
		};
		const groups = cats.map((c, i) => {
			const x0 = L + i * band + (band - inner) / 2;
			const r = rows[i] || {};
			const tip = `<b>${esc(c.label)}</b>` + series.map(x => `<br><span class="pod-legend-dot" style="background:${x.color}"></span>${esc(x.label)}: <b>${esc(this.n(+r[x.key] || 0))}</b>`).join('');
			return `<g class="pod-tbar" data-cat="${esc(c.key)}" data-tip-html="${esc(tip)}">
				<rect x="${L + i * band}" y="${T}" width="${band}" height="${ph + 30}" fill="transparent"></rect>
				${series.map((x, j) => {
					const v = +r[x.key] || 0;
					const bx = x0 + j * (bw + 2);
					return bar(bx, v, x.color) + (v ? `<text x="${bx + bw / 2}" y="${y(v) - 4}" text-anchor="middle" class="pod-axis pod-axis-v">${esc(this.n(v))}</text>` : '');
				}).join('')}
				${wrap(c.label, L + i * band + band / 2)}
			</g>`;
		}).join('');
		return `<svg viewBox="0 0 ${W} ${H}" class="pod-svg" role="img">
			${[0, top / 2, top].map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="pod-grid"></line>
				<text x="${L - 5}" y="${y(t) + 4}" text-anchor="end" class="pod-axis">${esc(this.n(Math.round(t)))}</text>`).join('')}
			${groups}</svg>`;
	}

	// One dot per category on a shared scale (a dot, not a line: units are
	// separate categories, not a sequence), value beside each dot.
	svg_dots(cats, vals) {
		const esc = (v) => this.esc(v);
		const W = 420, H = 230, L = 34, R = 6, T = 18, B = 42;
		const ph = H - T - B;
		const max = Math.max(1, ...vals);
		const top = Math.ceil(max / 10) * 10 || 10;
		const band = (W - L - R) / Math.max(1, cats.length);
		const y = (v) => T + ph * (1 - v / top);
		return `<svg viewBox="0 0 ${W} ${H}" class="pod-svg" role="img">
			${[0, top / 2, top].map(t => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="pod-grid"></line>
				<text x="${L - 5}" y="${y(t) + 4}" text-anchor="end" class="pod-axis">${esc(this.n(Math.round(t)))}</text>`).join('')}
			${cats.map((c, i) => {
				const cx = L + i * band + band / 2, v = vals[i];
				const tip = `<b>${esc(c.label)}</b><br>${esc(__('Median: {0} days', [this.n(v)]))}`;
				return `<g class="pod-tbar" data-cat="${esc(c.key)}" data-tip-html="${esc(tip)}">
					<rect x="${L + i * band}" y="${T}" width="${band}" height="${ph + 30}" fill="transparent"></rect>
					<line x1="${cx}" x2="${cx}" y1="${T + ph}" y2="${y(v)}" stroke="var(--pipe-ended)" stroke-width="2"></line>
					<circle cx="${cx}" cy="${y(v)}" r="5" fill="var(--pipe-open)" stroke="var(--bg)" stroke-width="2"></circle>
					<text x="${cx}" y="${y(v) - 10}" text-anchor="middle" class="pod-axis pod-axis-v">${esc(this.n(v))}</text>
					<text x="${cx}" y="${T + ph + 14}" text-anchor="middle" class="pod-axis">${String(c.label).split(' ').reduce((acc, w) => {
						const last = acc[acc.length - 1];
						if (last && (last + ' ' + w).length <= 13) acc[acc.length - 1] = last + ' ' + w; else acc.push(w);
						return acc; }, []).slice(0, 2).map((l, k) => `<tspan x="${cx}" dy="${k ? 12 : 0}">${esc(l)}</tspan>`).join('')}</text>
				</g>`;
			}).join('')}</svg>`;
	}

	// Donut (≤ 5 slices: top 4 + Other) with a legend that carries the
	// numbers, so nothing is read from angle alone; 2px surface gap between slices.
	svg_donut(items) {
		const esc = (v) => this.esc(v);
		const total = items.reduce((a, x) => a + x.n, 0) || 1;
		const R = 80, r = 48, C = 90;
		let a0 = -Math.PI / 2;
		const pt = (rad, ang) => `${C + rad * Math.cos(ang)},${C + rad * Math.sin(ang)}`;
		const arcs = items.map(x => {
			const a1 = a0 + (x.n / total) * Math.PI * 2;
			const large = a1 - a0 > Math.PI ? 1 : 0;
			const d = items.length === 1
				? `M${C},${C - R} A${R},${R} 0 1 1 ${C - 0.01},${C - R} L${C - 0.01},${C - r} A${r},${r} 0 1 0 ${C},${C - r} Z`
				: `M${pt(R, a0)} A${R},${R} 0 ${large} 1 ${pt(R, a1)} L${pt(r, a1)} A${r},${r} 0 ${large} 0 ${pt(r, a0)} Z`;
			const tip = `<b>${esc(x.label)}</b>: ${esc(this.n(x.n))} (${this.pct(x.n, total)}%)` +
				(x.parts ? x.parts.map(p => `<br><span class="pod-muted">${esc(p.label)}: ${esc(this.n(p.n))}</span>`).join('') : '');
			a0 = a1;
			return `<path d="${d}" fill="${x.color}" stroke="var(--bg)" stroke-width="2" class="pod-slice" data-tip-html="${esc(tip)}"></path>`;
		}).join('');
		return `<div class="pod-donut">
			<svg viewBox="0 0 180 180" class="pod-donut-svg" role="img">${arcs}
				<text x="${C}" y="${C - 2}" text-anchor="middle" class="pod-donut-total">${esc(this.n(total))}</text>
				<text x="${C}" y="${C + 14}" text-anchor="middle" class="pod-axis">${__('offers')}</text></svg>
			<div class="pod-donut-legend">${items.map(x => `
				<div data-tip-html="${esc(`<b>${esc(x.label)}</b>` + (x.parts ? x.parts.map(p => `<br>${esc(p.label)}: ${esc(this.n(p.n))}`).join('') : ''))}">
					<i style="background:${x.color}"></i><span class="lbl">${esc(x.label)}</span>
					<b>${esc(this.n(x.n))}</b><span class="pod-muted">${this.pct(x.n, total)}%</span></div>`).join('')}</div>
		</div>`;
	}

	draw_tl_charts($c, s) {
		const esc = (v) => this.esc(v);
		// patch = { pipe, days: 'min-max', stage } → that list, longest in pipeline first
		const set = (patch, label) => {
			const ex = { show_days: 1, sort_by: 'days', sort_dir: 'desc' };
			if (patch.pipe) ex.pipe = patch.pipe;
			if (patch.stage) ex.stage = patch.stage;
			if (patch.days) {
				const [a, b] = String(patch.days).split('-');
				ex.days_min = a;
				if (b) ex.days_max = b;
			}
			this.drill('registrations', label, ex);
		};
		const kpi = (label, value, sub, tone, patch, tip) => `
			<div class="pod-tl-kpi ${patch ? 'is-click' : ''}" style="--c:${POD_TONES[tone]}" ${patch ? `role="button" tabindex="0" data-patch="${esc(JSON.stringify(patch))}"` : ''}>
				<div class="pod-tl-kpi-top"><span>${esc(label)}</span>${this.info_html(tip)}</div>
				<b>${value}</b><small>${esc(sub || '')}</small>
			</div>`;
		const pct = (a) => s.total ? `${this.pct(a, s.total)}%` : '';
		const kpis = [
			kpi(__('Average days in pipeline'), s.avg_days === null ? '—' : esc(__('{0} days', [this.n(s.avg_days)])),
				s.avg_open_days === null ? '' : __('{0} days for those still in it', [this.n(s.avg_open_days)]), 'info', null,
				__('From the application date to today, or — for applicants who joined or were not selected — to the day their record was last updated.')),
			kpi(__('Still in pipeline'), esc(this.n(s.open)), __('{0} of these applicants', [pct(s.open)]), 'info', { pipe: 'open', days: '' },
				__('Not joined yet and not rejected: still somewhere between registration and joining. Click to list them.')),
			kpi(__('Waiting over 30 days'), esc(this.n(s.open_over30)), __('still in pipeline, 30+ days'), s.open_over30 ? 'action' : 'neutral',
				s.open_over30 ? { pipe: 'open', days: '31-' } : null,
				__('Still in the pipeline and applied more than 30 days ago — the ones to follow up first. Click to list them, longest first.')),
			kpi(__('Ended'), esc(this.n(s.ended)), __('{0} joined or not selected', [pct(s.ended)]), 'neutral', { pipe: 'ended', days: '' },
				__('Journey is over: joined (or ERP ID stage) or not selected (reject / regret / no-show / declined / duplicate / blocklisted).'))
		];

		// ── chart 1: days in pipeline, stacked (open | ended) per bucket ──
		const bk = s.buckets || [];
		const W = 600, H = 240, L = 46, R = 8, T = 22, B = 30;
		// round the axis top up to 1 / 2 / 2.5 / 5 / 10 × a power of ten (10.8K → 12.5K, not 20K)
		const nice = (v) => {
			const m = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1))));
			const f = v / m;
			return (f <= 1 ? 1 : f <= 1.25 ? 1.25 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * m;
		};
		const top = nice(Math.max(1, ...bk.map(b => b.open + b.ended)));
		const ph = H - B - T;
		const band = (W - L - R) / Math.max(1, bk.length);
		const bw = Math.min(64, band * 0.62);
		const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
		// a segment with only its top corners rounded (data end), square at the base
		const seg = (x, y, w, h, round) => {
			if (h <= 0) return '';
			const r = round ? Math.min(4, w / 2, h) : 0;
			return `M${x},${y + h} V${y + r} ${r ? `Q${x},${y} ${x + r},${y}` : ''} H${x + w - r} ${r ? `Q${x + w},${y} ${x + w},${y + r}` : ''} V${y + h} Z`;
		};
		const ticks = [0, top / 2, top];
		const cols = bk.map((b, i) => {
			const x = L + i * band + (band - bw) / 2;
			const ho = (b.open / top) * ph, he = (b.ended / top) * ph;
			const gap = ho > 0 && he > 0 ? 2 : 0;
			const yo = H - B - ho, ye = yo - gap - he;
			const total = b.open + b.ended;
			const range = `${b.min}-${b.max === null ? '' : b.max}`;
			return `<g class="pod-tbar" data-i="${i}" data-range="${range}">
				<rect x="${L + i * band}" y="${T}" width="${band}" height="${ph}" fill="transparent"></rect>
				<path data-pipe="open" d="${seg(x, yo, bw, ho, he <= 0)}" fill="var(--pipe-open)"></path>
				<path data-pipe="ended" d="${seg(x, ye, bw, he, true)}" fill="var(--pipe-ended)"></path>
				${total ? `<text x="${x + bw / 2}" y="${Math.min(yo, ye) - 6}" text-anchor="middle" class="pod-axis pod-axis-v">${esc(compact.format(total))}</text>` : ''}
				<text x="${L + i * band + band / 2}" y="${H - B + 16}" text-anchor="middle" class="pod-axis">${esc(__(b.label))}</text>
			</g>`;
		}).join('');
		const chart1 = `<svg viewBox="0 0 ${W} ${H}" class="pod-svg" role="img" aria-label="${esc(__('Applicants by days in pipeline'))}">
			${ticks.map(t => `<line x1="${L}" x2="${W - R}" y1="${T + ph * (1 - t / top)}" y2="${T + ph * (1 - t / top)}" class="pod-grid"></line>
				<text x="${L - 6}" y="${T + ph * (1 - t / top) + 4}" text-anchor="end" class="pod-axis">${esc(compact.format(t))}</text>`).join('')}
			${cols}</svg>`;

		// ── chart 2: average days by current stage ──
		const st = (s.stages || []).filter(x => x.count);
		const maxavg = Math.max(1, ...st.map(x => x.avg || 0));
		const chart2 = st.length ? st.map(x => `
			<div class="pod-bar-row is-click" data-stage="${esc(x.stage)}" role="button" tabindex="0">
				<div class="pod-bar-label"><span class="pod-dot" style="--c:${POD_STAGE_COLORS[x.stage]}"></span>${esc(__(x.stage))}</div>
				<div class="pod-bar-track"><div class="pod-bar" style="width:${Math.max(1.5, (x.avg / maxavg) * 100)}%;--c:${POD_STAGE_COLORS[x.stage]}"></div></div>
				<div class="pod-bar-val"><b>${esc(__('{0} days', [this.n(x.avg)]))}</b> <span class="pod-muted">${esc(__('avg · {0} people', [this.n(x.count)]))}</span></div>
			</div>`).join('') : `<div class="pod-empty">${__('Nobody matches these filters.')}</div>`;

		$c.html(`
			<div class="pod-tl-kpis">${kpis.join('')}</div>
			<div class="pod-grid-2">
				<div class="pod-tl-chart">
					<div class="pod-tl-chart-head">
						<div><div class="pod-tl-chart-title">${__('Days in pipeline')}</div>
							<div class="pod-panel-sub">${__('How long applicants have been in the process · click a column (or one colour of it) to list them')}</div></div>
						<div class="pod-legend">
							<span><i style="background:var(--pipe-open)"></i>${__('Still in pipeline')}</span>
							<span><i style="background:var(--pipe-ended)"></i>${__('Ended')}</span>
						</div>
					</div>
					${s.total ? chart1 : `<div class="pod-empty">${__('Nobody matches these filters.')}</div>`}
				</div>
				<div class="pod-tl-chart">
					<div class="pod-tl-chart-head"><div>
						<div class="pod-tl-chart-title">${__('Average days by current stage')}</div>
						<div class="pod-panel-sub">${__('Where the time goes · click a stage to list its applicants')}</div></div>
					</div>
					<div class="pod-tl-stagebars">${chart2}</div>
				</div>
			</div>`);

		// interactions
		this.bind_click($c.find('.pod-tl-kpi.is-click'), (el) =>
			set(JSON.parse($(el).attr('data-patch')), $(el).find('.pod-tl-kpi-top span').first().text()));
		this.bind_click($c.find('.pod-tl-stagebars .pod-bar-row'), (el) =>
			set({ stage: String($(el).data('stage')) }, __('{0} · days in pipeline', [__(String($(el).data('stage')))])));
		const $tip = this.$root.find('#pod-tip');
		$c.find('.pod-tbar').on('mousemove', (e) => {
			const b = bk[$(e.currentTarget).data('i')];
			const tot = b.open + b.ended;
			$tip.html(`<b>${esc(__(b.label))}</b> · ${esc(this.n(tot))} ${__('applicants')}<br>
				<span class="pod-legend-dot" style="background:var(--pipe-open)"></span>${__('Still in pipeline')}: <b>${esc(this.n(b.open))}</b><br>
				<span class="pod-legend-dot" style="background:var(--pipe-ended)"></span>${__('Ended')}: <b>${esc(this.n(b.ended))}</b>`)
				.css({ display: 'block', left: e.clientX + 14, top: e.clientY + 14 });
		}).on('mouseleave', () => $tip.hide()).on('click', (e) => {
			$tip.hide();
			const $g = $(e.currentTarget);
			const p = $(e.target).closest('path[data-pipe]').data('pipe');
			const b = bk[$g.data('i')];
			set({ days: String($g.data('range')), pipe: p ? String(p) : '' },
				`${__(b.label)} ${__('in pipeline')}${p ? ' · ' + (p === 'open' ? __('Still in pipeline') : __('Ended')) : ''}`);
		});
	}

	// ── Analytics tab ──────────────────────────────────────────────────────
	// The next level after the counts: the same filtered, permission-scoped
	// registrations sliced by unit, job description, source, referrer,
	// gender, education, age and home state; time per step and who it waits
	// on; feedback turnaround; interviewer outcomes; recorded reasons; and
	// how complete the underlying data is. One server call (cached 10 min,
	// Refresh bypasses it), made only while this tab is open. Every number
	// with a list behind it opens that list (same drilldown as everywhere).
	// Second batch of the management review (server: analytics_extra.py) — loads after the main charts.
	load_analytics_extra($a) {
		const my = this.an_x_seq = (this.an_x_seq || 0) + 1;
		frappe.call({
			method: 'ms_calendar.ms_calendar.page.pathways_overall_dashboard.analytics_extra.get_analytics_extra',
			args: this.args(this.filters || this.current_filters(), { refresh: this.an_x_refresh ? 1 : 0 }),
			callback: (r) => { if (my === this.an_x_seq && r.message) this.draw_analytics_extra($a, r.message); },
			error: () => $a.find('#pod-an-x-div, #pod-an-x-dist, #pod-an-x-com').html(`<div class="pod-empty">${__('Could not load this section.')}</div>`)
		});
		this.an_x_refresh = false;
	}

	draw_analytics_extra($a, x) {
		const esc = (v) => this.esc(v);
		const n = (v) => this.n(v);
		const pc = (a, b) => (b ? `${this.pct(a, b)}%` : '<span class="pod-muted">—</span>');
		const empty = (t) => `<div class="pod-empty">${esc(t)}</div>`;

		// diversity by unit
		const dv = x.diversity || [];
		$a.find('#pod-an-x-div').html(!dv.length ? empty(__('No units in scope.')) : `<div class="pod-table-scroll"><table class="pod-table">
			<thead><tr><th>${__('Unit')}</th><th>${__('Applicants')}</th><th>${__('Women')}</th><th>${__('Women at offer')}</th>
				<th>${__('Home states')}</th><th>${__('Smaller districts')}</th></tr></thead>
			<tbody>${dv.map(u => {
				const w1 = u.gender_known ? u.women / u.gender_known : null;
				const w2 = u.offers_gender_known ? u.offers_women / u.offers_gender_known : null;
				const trend = w1 !== null && w2 !== null ? (w2 >= w1 ? '<span class="pod-an-up">▲</span>' : '<span class="pod-an-down">▼</span>') : '';
				return `<tr><td><b>${esc(u.unit)}</b></td><td>${n(u.reg)}</td>
					<td>${u.gender_known ? pc(u.women, u.gender_known) : `<span class="pod-muted">${__('not recorded')}</span>`}</td>
					<td>${u.offers_gender_known ? `${pc(u.offers_women, u.offers_gender_known)} ${trend}` : '<span class="pod-muted">—</span>'}
						<small class="pod-muted">${u.offers ? esc(__('of {0} offers', [n(u.offers)])) : ''}</small></td>
					<td>${u.states === null ? `<span class="pod-muted">${__('not recorded')}</span>` : n(u.states)}</td>
					<td title="${esc(u.district_known ? __('{0} of {1} applicants with a home district', [n(u.smaller_districts), n(u.district_known)]) : '')}">${u.smaller_districts === null
						? `<span class="pod-muted">${__('not recorded')}</span>` : pc(u.smaller_districts, u.district_known)}</td></tr>`;
			}).join('')}</tbody></table></div>`);

		// home district type
		const ds = x.districts || {};
		const known = (ds.rows || []).filter(r => r.key);
		const known_tot = known.reduce((a, r) => a + r.reg, 0);
		const not_given = (ds.rows || []).find(r => !r.key) || { reg: 0 };
		$a.find('#pod-an-x-dist').html(!(ds.captured_units || []).length ? empty(__('No unit in scope records the home district.'))
			: !known_tot ? empty(__('Home district is not filled in for these applicants.')) : `<div class="pod-table-scroll"><table class="pod-table">
			<thead><tr><th>${__('District type')}</th><th>${__('Applicants')}</th><th>${__('Share')}</th><th>${__('CV shortlisted')}</th><th>${__('Offers')}</th><th>${__('Joined')}</th></tr></thead>
			<tbody>${known.map(r => `<tr><td><b>${esc(__(r.label))}</b></td><td>${n(r.reg)}</td><td>${pc(r.reg, known_tot)}</td>
				<td>${n(r.reach_cv)} <small class="pod-muted">${r.reg ? this.pct(r.reach_cv, r.reg) + '%' : ''}</small></td>
				<td>${n(r.reach_offer)}</td><td>${n(r.reach_joined)}</td></tr>`).join('')}</tbody></table></div>
			<div class="pod-an-note pod-muted">${esc(__('{0} of {1} applicants ({2}) have a home district recorded — {3}.',
				[n(known_tot), n(known_tot + not_given.reg), this.pct(known_tot, known_tot + not_given.reg) + '%', (ds.captured_units || []).join(', ')]))}</div>`);

		// interviewer comment themes
		const c = x.comments || {};
		const bo = c.by_outcome || {};
		if (!c.total) {
			$a.find('#pod-an-x-com').html(empty(__('No interviewer comments recorded on the feedback forms for these applicants.')));
			return;
		}
		const themes = (c.themes || []).filter(t => t.n).sort((a, b) => b.n - a.n);
		// Comparing selects with rejects only means something with enough comments on both sides.
		const enough = (bo.Select || 0) >= 10 && (bo.Reject || 0) >= 10;
		const diff = (t) => (!enough || t.pct_select === null || t.pct_reject === null ? null : t.pct_select - t.pct_reject);
		const row = (t) => {
			const d = diff(t);
			return `<tr><td><b>${esc(__(t.label))}</b></td><td>${n(t.n)} <small class="pod-muted">${this.pct(t.n, c.total)}%</small></td>
				<td>${t.pct_select === null ? '—' : `${t.pct_select}%`}</td><td>${t.pct_reject === null ? '—' : `${t.pct_reject}%`}</td>
				<td>${d === null ? '<span class="pod-muted">—</span>' : d >= 5 ? `<span class="pod-an-up">${esc(__('more in selects'))}</span>`
					: d <= -5 ? `<span class="pod-an-down">${esc(__('more in rejects'))}</span>` : `<span class="pod-muted">${esc(__('similar'))}</span>`}</td></tr>`;
		};
		const looks_for = themes.filter(t => t.key !== 'concern' && (diff(t) || 0) >= 5).slice(0, 3).map(t => __(t.label));
		const words = c.words || [];
		$a.find('#pod-an-x-com').html(`
			<div class="pod-tl-kpis">
				${[[__('Comments analysed'), n(c.total), Object.entries(c.per_unit || {}).map(([u, v]) => `${u} ${n(v)}`).join(' · ')],
					[__('On selected applicants'), n(bo.Select || 0), pc(bo.Select || 0, c.total) + ' ' + __('of comments')],
					[__('On rejected applicants'), n(bo.Reject || 0), pc(bo.Reject || 0, c.total) + ' ' + __('of comments')],
					[__('What managers look for'), looks_for.length ? esc(looks_for.join(', ')) : '—',
						looks_for.length ? __('mentioned more often for selected applicants')
							: enough ? __('no theme stands out yet') : __('needs at least 10 comments on both selected and rejected applicants')]]
					.map(([l, v, sub]) => `<div class="pod-tl-kpi" style="--c:${POD_TONES.info}"><div class="pod-tl-kpi-top"><span>${esc(l)}</span></div>
						<b>${v}</b><small>${sub}</small></div>`).join('')}
			</div>
			<div class="pod-grid-2">
				<div class="pod-tl-chart"><div class="pod-tl-chart-head"><div><div class="pod-tl-chart-title">${esc(__('Themes in the comments'))}
					${this.info_html(__('Each comment is checked for words that belong to a theme (e.g. Communication: communicate, articulate, fluent, English…). % = share of comments on selected / rejected applicants that mention the theme. A theme mentioned much more for selected applicants is what panels reward; "Concerns raised" more often for rejects shows what they turn down. Keyword-based, not AI — read it as a pointer for HR, not a verdict.'))}</div>
					<div class="pod-panel-sub">${esc(__('Share of comments mentioning each theme, for selected vs rejected applicants'))}</div></div></div>
					${themes.length ? `<div class="pod-table-scroll"><table class="pod-table"><thead><tr><th>${__('Theme')}</th><th>${__('Comments')}</th>
						<th>${__('Selected')}</th><th>${__('Rejected')}</th><th>${__('Pattern')}</th></tr></thead><tbody>${themes.map(row).join('')}</tbody></table></div>`
						: empty(__('No known themes found in these comments.'))}
				</div>
				<div class="pod-tl-chart"><div class="pod-tl-chart-head"><div><div class="pod-tl-chart-title">${esc(__('Most used words'))}
					${this.info_html(__('Words used in the most comments (common words and anything that looks like a name are left out).'))}</div>
					<div class="pod-panel-sub">${esc(__('Number of comments using the word'))}</div></div></div>
					${words.length ? `<div class="pod-an-words">${words.map(w => `<span class="pod-an-word" title="${esc(__('{0} comments · {1} on selects · {2} on rejects', [n(w.n), n(w.Select), n(w.Reject)]))}">${esc(w.word)} <b>${n(w.n)}</b></span>`).join('')}</div>`
						: empty(__('Not enough comments yet.'))}
				</div>
			</div>
			<div class="pod-an-note pod-muted">${esc(__('Free keyword analysis on this server — no comment text leaves the system. A deeper AI reading of the comments (patterns in what managers look for, in their own words) can be switched on later with a paid AI key, the same one the Ask AI chat uses.'))}</div>`);
	}

	render_analytics() {
		this.an_dirty = false;
		const refresh = !!this.an_refresh;
		this.an_refresh = false;
		if (refresh) this.an_x_refresh = true;
		const $a = this.$root.find('#pod-an');
		if (!$a.children().length) $a.html(`<div class="pod-empty">${__('Loading analytics…')}</div>`);
		$a.addClass('pod-st-loading');
		const my = this.an_seq = (this.an_seq || 0) + 1;
		frappe.call({
			method: POD_API + 'get_analytics',
			args: this.args(this.filters || this.current_filters(), { refresh: refresh ? 1 : 0 }),
			callback: (r) => { if (my === this.an_seq && r.message) this.draw_analytics($a, r.message); },
			always: () => { if (my === this.an_seq) $a.removeClass('pod-st-loading'); }
		});
	}

	draw_analytics($a, s) {
		const esc = (v) => this.esc(v);
		const n = (v) => this.n(v);
		const ms = s.milestones || [];
		const steps = [{ key: 'reg', label: __('Registered') }].concat(ms.map(m => ({ key: m.key, label: __(m.label) })));
		const label_of = (k) => (steps.find(x => x.key === k) || {}).label || k;
		const units = s.units || [];
		const pc =(a, b) => (b ? `${this.pct(a, b)}%` : '—');
		const days = (v) => (v === null || v === undefined ? '—' : __('{0} d', [n(Math.round(v * 10) / 10)]));
		const OWN = { hr: 'var(--an-hr)', unit: 'var(--an-unit)', approver: 'var(--an-appr)', candidate: 'var(--an-cand)' };
		const GEN = { Female: 'var(--an-f)', Male: 'var(--an-m)', Other: 'var(--an-o)' };
		// light → dark blue ramp; dark text on the light steps, white on the dark ones
		const RAMP = ['#E3EEFC', '#CDE2FB', '#9EC5F4', '#6DA7EC', '#3987E5', '#1C5CAB'];
		const heat = (t) => {
			const i = Math.max(0, Math.min(RAMP.length - 1, Math.floor(t * RAMP.length - 1e-9)));
			return `background:${RAMP[i]};color:${i >= 4 ? '#fff' : '#1A2B3C'}`;
		};
		// a drillable element: data-drill = {kind, title, extra} → this.drill()
		const dd = (kind, title, extra = {}) =>
			`data-drill="${esc(JSON.stringify({ kind, title, extra }))}" role="button" tabindex="0"`;
		const ms_drill = (k, title, extra = {}) => (k === 'reg' ? dd('registrations', title, extra)
			: dd('card', title, Object.assign({ card: k }, extra)));
		const box = (title, sub, body, tip = '', tools = '', cls = '') => `
			<div class="pod-tl-chart ${cls}">
				<div class="pod-tl-chart-head">
					<div><div class="pod-tl-chart-title">${esc(title)} ${this.info_html(tip)}</div>
						${sub ? `<div class="pod-panel-sub">${esc(sub)}</div>` : ''}</div>
					${tools}
				</div>${body}</div>`;
		const group = (title, lead, id = '') => `<div class="pod-group-title" ${id ? `id="pod-an-g-${id}"` : ''}>${esc(title)}</div>
			${lead ? `<div class="pod-an-lead">${esc(lead)}</div>` : ''}`;
		const empty = (t) => `<div class="pod-empty">${esc(t || __('No data for these filters.'))}</div>`;
		const legend = (items) => `<div class="pod-legend">${items.map(x =>
			`<span><i style="background:${x.color}"></i>${esc(x.label)}</span>`).join('')}</div>`;
		// horizontal bars: label | bar | value (+ muted note); optional drill on the row
		const hbars = (items, opts = {}) => {
			if (!items.length) return empty(opts.empty);
			const max = Math.max(1, ...items.map(x => x.v || 0));
			return `<div class="pod-an-bars">${items.map(x => `
				<div class="pod-bar-row ${x.drill ? 'is-click' : ''}" ${x.drill || ''}>
					<div class="pod-bar-label" title="${esc(x.label)}">${x.dot ? `<span class="pod-dot" style="--c:${x.dot}"></span>` : ''}${esc(x.label)}</div>
					<div class="pod-bar-track">${x.v ? `<div class="pod-bar" style="width:${Math.max(1.5, (x.v / max) * 100)}%;--c:${x.color || 'var(--pipe-open)'}"></div>` : ''}</div>
					<div class="pod-bar-val"><b>${esc(x.vtext === undefined ? n(x.v) : x.vtext)}</b>${x.note ? ` <span class="pod-muted">${esc(x.note)}</span>` : ''}</div>
				</div>`).join('')}</div>`;
		};
		// one 100% bar split into parts, 2px gaps; hover a part for its number
		const stack = (parts) => {
			const tot = parts.reduce((a, p) => a + (p.v || 0), 0);
			if (!tot) return `<div class="pod-an-stack is-empty"></div>`;
			return `<div class="pod-an-stack">${parts.filter(p => p.v).map(p => `<span style="flex:${p.v};background:${p.color}"
				data-tip-html="${esc(`<b>${esc(p.label)}</b>: ${esc(n(p.v))} (${this.pct(p.v, tot)}%)`)}"></span>`).join('')}</div>`;
		};

		// ── 1. Conversion by unit ────────────────────────────────────────
		const all = { program: '', unit: __('All units') };
		steps.forEach(st => { all[st.key] = units.reduce((a, u) => a + (u[st.key] || 0), 0); });
		const conv_rows = (units.length > 1 ? [all] : []).concat(units);
		const conv = !all.reg ? empty() : `<div class="pod-table-scroll"><table class="pod-table pod-an-conv">
			<thead><tr><th>${__('Unit')}</th>${steps.map(st => `<th>${esc(st.label)}</th>`).join('')}<th>${__('Registered → joined')}</th></tr></thead>
			<tbody>${conv_rows.map(u => `<tr class="${u.program ? '' : 'is-total'}"><td><b>${esc(u.unit)}</b></td>${steps.map((st, i) => {
				const v = u[st.key] || 0;
				const prev = i ? (u[steps[i - 1].key] || 0) : null;
				const rate = prev ? v / prev : null;
				const title = i ? __('{0} of {1} {2} reached {3}', [n(v), n(prev), steps[i - 1].label, st.label]) : '';
				const extra = u.program ? { programs: [u.program] } : {};
				return `<td class="pod-an-cell ${v ? 'is-click' : ''}" ${v ? ms_drill(st.key, `${st.label} · ${u.unit}`, extra) : ''}
					${rate !== null ? `style="${heat(rate)}"` : ''} title="${esc(title)}"><b>${n(v)}</b>${prev ? `<small>${this.pct(v, prev)}%</small>` : ''}</td>`;
			}).join('')}<td>${pc(u.reach_joined, u.reg)}</td></tr>`).join('')}</tbody></table></div>
			<div class="pod-an-ramp"><span class="pod-muted">${__('Share who moved on from the step before')}:</span>
				${['0–17%', '17–33%', '33–50%', '50–67%', '67–83%', '83–100%'].map((l, i) => `<i style="background:${RAMP[i]}"></i><span class="pod-muted">${l}</span>`).join('')}</div>`;

		// ── 2. Job descriptions ──────────────────────────────────────────
		const jds = (s.jds || []).map((j, i) => Object.assign({ i }, j, {
			label: [j.role || __('(no role)'), j.job_code].filter(Boolean).join(' · '),
			sl_rate: j.reg ? j.reach_cv / j.reg : 0,
			acc_rate: (j.reach_accepted + j.declined) ? j.reach_accepted / (j.reach_accepted + j.declined) : null
		}));
		const jd_extra = (j) => Object.assign({ programs: [j.program] }, j.job_code ? { job_codes: [j.job_code] } : {},
			j.role ? { roles: [j.role] } : {});
		const jd_ok = (j) => !!(j.job_code || j.role);
		const jd_cell = (j, k, title) => {
			const v = j[k] || 0;
			return v && jd_ok(j) ? `<a class="pod-an-num" ${ms_drill(k, `${title} · ${j.label}`, jd_extra(j))}>${n(v)}</a>` : n(v);
		};
		const most = jds.slice(0, 10);
		const fewest = jds.filter(j => j.reg > 0).slice(-10).reverse();
		const jd_bar = (j) => ({ label: j.label, v: j.reg, note: j.unit,
			drill: jd_ok(j) ? dd('registrations', `${__('Applications')} · ${j.label}`, jd_extra(j)) : '' });
		const hm = s.jd_heat || { months: [], rows: [] };
		const hmax = Math.max(1, ...hm.rows.flatMap(r => r.cells));
		const mon = (m) => frappe.datetime.str_to_obj(m + '-01').toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
		const heat_tbl = !hm.rows.length ? empty() : `<div class="pod-table-scroll"><table class="pod-table pod-an-heat">
			<thead><tr><th>${__('Job description')}</th>${hm.months.map(m => `<th>${esc(mon(m))}</th>`).join('')}</tr></thead>
			<tbody>${hm.rows.map(r => `<tr><td title="${esc(r.unit)}"><b>${esc([r.role || __('(no role)'), r.job_code].filter(Boolean).join(' · '))}</b></td>${r.cells.map((c, i) =>
				`<td class="pod-an-hcell" style="${c ? heat(c / hmax) : ''}" title="${esc(`${mon(hm.months[i])}: ${n(c)} ${__('applications')}`)}">${c ? n(c) : ''}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;

		// ── 3. Time ──────────────────────────────────────────────────────
		const tt = Object.fromEntries((s.time_to || []).map(t => [t.key, t]));
		const cov = s.coverage || {};
		const hist_pct = cov.moved ? this.pct(cov.history_docs, cov.moved) : 0;
		const kpi = (label, value, sub, tip) => `
			<div class="pod-tl-kpi" style="--c:${POD_TONES.info}">
				<div class="pod-tl-kpi-top"><span>${esc(label)}</span>${this.info_html(tip)}</div>
				<b>${esc(value)}</b><small>${esc(sub || '')}</small>
			</div>`;
		const tkpi = (k, label) => {
			const t = (tt[k] || {}).all || [null, null, 0];
			return kpi(label, days(t[0]), t[2] ? __('median · {0} applicants · avg {1}', [n(t[2]), days(t[1])]) : __('no recorded changes yet'),
				__('Half the applicants took fewer days than this, half took more — from the application date to the day their Application Status first reached this step (from the change history).'));
		};
		const time_kpis = `<div class="pod-tl-kpis">
			${tkpi('reach_offer', __('Application → offer'))}
			${tkpi('reach_accepted', __('Application → offer accepted'))}
			${tkpi('reach_joined', __('Application → joined'))}
			${kpi(__('Change history available'), `${hist_pct}%`, __('{0} of {1} applicants past "New"', [n(cov.history_docs), n(cov.moved)]),
				__('Time is measured from the Application Status change history (Version). Applicants moved before changes were tracked, or bulk-updated outside the form, have no history and are left out of the time figures.'))}
		</div>`;
		const to_rows = (units.length > 1 ? [{ program: '', unit: __('All units') }] : []).concat(units);
		const to_tbl = `<div class="pod-table-scroll"><table class="pod-table pod-an-conv">
			<thead><tr><th>${__('Unit')}</th>${(s.time_to || []).map(t => `<th>${esc(__(t.label))}</th>`).join('')}</tr></thead>
			<tbody>${to_rows.map(u => `<tr class="${u.program ? '' : 'is-total'}"><td><b>${esc(u.unit)}</b></td>${(s.time_to || []).map(t => {
				const v = u.program ? (t.units || {})[u.program] : t.all;
				return `<td title="${esc(v && v[2] ? __('median of {0} applicants · average {1}', [n(v[2]), days(v[1])]) : '')}">${v && v[2]
					? `<b>${esc(days(v[0]))}</b><small>${esc(__('n={0}', [n(v[2])]))}</small>` : '<span class="pod-muted">—</span>'}</td>`;
			}).join('')}</tr>`).join('')}</tbody></table></div>`;
		const st = s.steps || [];
		const owners = s.owners || [];
		const step_bars = hbars(st.map(x => ({
			label: __(x.label), v: x.median || 0, vtext: x.n ? days(x.median) : '—', color: OWN[x.owner], dot: OWN[x.owner],
			note: x.n ? __('avg {0} · {1} stays', [days(x.avg), n(x.n)]) + (x.open ? ' · ' + __('{0} there now', [n(x.open)]) : '')
				: (x.open ? __('{0} there now', [n(x.open)]) : __('no recorded stays'))
		})), { empty: __('No status changes recorded for these applicants yet.') });
		const own_tot = owners.map(o => ({ key: o.key, label: __(o.label), color: OWN[o.key],
			v: st.filter(x => x.owner === o.key).reduce((a, x) => a + (x.total_days || 0), 0) }));
		const own_sum = own_tot.reduce((a, o) => a + o.v, 0);
		const owner_box = !own_sum ? empty(__('No status changes recorded for these applicants yet.')) : `
			${stack(own_tot)}
			<div class="pod-an-ownlist">${own_tot.map(o => `<div><i style="background:${o.color}"></i><span>${esc(o.label)}</span>
				<b>${this.pct(o.v, own_sum)}%</b><span class="pod-muted">${esc(__('{0} applicant-days', [n(o.v)]))}</span></div>`).join('')}</div>`;
		const ta = s.turnaround || [];
		const ta_tbl = !ta.length ? empty(__('No interviews with feedback forms for these filters.')) : `<div class="pod-table-scroll"><table class="pod-table">
			<thead><tr><th>${__('Unit')}</th><th>${__('Median')}</th><th>${__('Average')}</th><th>${__('Within 2 days')}</th><th>${__('No feedback yet')}</th></tr></thead>
			<tbody>${ta.map(t => `<tr><td><b>${esc(t.unit)}</b></td><td>${esc(days(t.median))}</td><td>${esc(days(t.avg))}</td>
				<td>${t.n ? `${this.pct(t.within2, t.n)}%` : '—'} <span class="pod-muted">${esc(__('of {0}', [n(t.n)]))}</span></td>
				<td>${t.pending ? `<a class="pod-an-num" ${dd('pending', `${__('Feedback pending')} · ${t.unit}`, { programs: [t.program] })}>${n(t.pending)}</a>` : '0'}</td></tr>`).join('')}
			</tbody></table></div>`;

		// ── 4. Sources & referrals ──────────────────────────────────────
		const src = s.sources || [];
		const src_tot = src.reduce((a, x) => a + x.reg, 0);
		const src_max = Math.max(1, ...src.map(x => x.reg));
		const dim_num = (dim, row, k, title) => {
			const v = row[k] || 0;
			return v ? `<a class="pod-an-num" ${ms_drill(k, `${title} · ${row.label}`, { dim, dim_value: row.value })}>${n(v)}</a>` : '0';
		};
		const src_tbl = !src.length ? empty() : `<div class="pod-table-scroll pod-short"><table class="pod-table">
			<thead><tr><th>${__('Source')}</th><th>${__('Applicants')}</th><th>${__('CV shortlisted')}</th><th>${__('Offers')}</th><th>${__('Joined')}</th><th>${__('Offer rate')}</th></tr></thead>
			<tbody>${src.map(x => `<tr><td title="${esc(x.label)}"><b>${esc(x.label)}</b></td>
				<td><span class="pod-an-inbar"><i style="width:${(x.reg / src_max) * 100}%"></i></span>${dim_num('source', x, 'reg', __('Applicants'))} <span class="pod-muted">${pc(x.reg, src_tot)}</span></td>
				<td>${dim_num('source', x, 'reach_cv', __('CV shortlisted'))} <span class="pod-muted">${pc(x.reach_cv, x.reg)}</span></td>
				<td>${dim_num('source', x, 'reach_offer', __('Offers'))}</td>
				<td>${dim_num('source', x, 'reach_joined', __('Joined'))}</td>
				<td>${x.reg ? esc(__('{0} per 1,000', [n(Math.round((x.reach_offer / x.reg) * 10000) / 10)])) : '—'}</td></tr>`).join('')}</tbody></table></div>`;
		const refs = s.referrers || [];
		const ref_tbl = !refs.length ? empty(__('No applicant named an employee referrer for these filters.')) : `<div class="pod-table-scroll pod-short"><table class="pod-table">
			<thead><tr><th>${__('Referred by')}</th><th>${__('Referred')}</th><th>${__('CV shortlisted')}</th><th>${__('Offers')}</th><th>${__('Joined')}</th></tr></thead>
			<tbody>${refs.map(x => `<tr><td title="${esc(x.value)}"><b>${esc(x.label)}</b></td>
				<td>${dim_num('referrer', x, 'reg', __('Referred'))}</td>
				<td>${dim_num('referrer', x, 'reach_cv', __('CV shortlisted'))} <span class="pod-muted">${pc(x.reach_cv, x.reg)}</span></td>
				<td>${dim_num('referrer', x, 'reach_offer', __('Offers'))}</td><td>${dim_num('referrer', x, 'reach_joined', __('Joined'))}</td></tr>`).join('')}</tbody></table></div>`;

		// ── 5. Diversity ─────────────────────────────────────────────────
		const g = Object.fromEntries((s.gender || []).map(x => [x.value, x]));
		const gkeys = ['Female', 'Male', 'Other'];
		const g_rows = steps.map(stp => {
			const parts = gkeys.map(k => ({ label: __(k), v: (g[k] || {})[stp.key] || 0, color: GEN[k] }));
			const known = parts.reduce((a, p) => a + p.v, 0);
			return `<div class="pod-an-grow"><span class="pod-an-glabel">${esc(stp.label)}</span>${stack(parts)}
				<span class="pod-an-gval">${known ? `<b>${this.pct(parts[0].v, known)}%</b> ${esc(__('women'))}` : '—'}</span></div>`;
		}).join('');
		const g_missing = (g[''] || {}).reg || 0;
		const g_box = !(s.gender || []).length ? empty(__('Gender is not captured for the units in scope.')) : `${g_rows}
			${g_missing ? `<div class="pod-tl-note pod-muted">${esc(__('{0} applicants have no gender filled in; they are left out of the shares.', [n(g_missing)]))}</div>` : ''}`;
		const gu_keys = ['reg', 'reach_cv', 'reach_offer', 'reach_joined'];
		const w_share = (rows, k) => {
			const f = (rows.Female || {})[k] || 0;
			const known = gkeys.reduce((a, x) => a + ((rows[x] || {})[k] || 0), 0);
			return known ? { pct: this.pct(f, known), f, known } : null;
		};
		const gu_tbl = `<div class="pod-table-scroll"><table class="pod-table pod-an-conv">
			<thead><tr><th>${__('Unit')}</th>${gu_keys.map(k => `<th>${esc(label_of(k))}</th>`).join('')}<th title="${esc(__('Change in the share of women from registration to offer'))}">${__('Change')}</th></tr></thead>
			<tbody>${(s.gender_units || []).map(u => {
				if (!u.captured) return `<tr><td><b>${esc(u.unit)}</b></td><td colspan="${gu_keys.length + 1}" class="pod-muted">${__('Gender is not captured on this unit\'s form')}</td></tr>`;
				const sh = gu_keys.map(k => w_share(u.rows, k));
				const d = sh[0] && sh[2] ? Math.round((sh[2].pct - sh[0].pct) * 10) / 10 : null;
				return `<tr><td><b>${esc(u.unit)}</b></td>${sh.map((x, i) => `<td title="${esc(x ? __('{0} women of {1} with gender filled in', [n(x.f), n(x.known)]) : '')}">${x
					? `<a class="pod-an-num" ${ms_drill(gu_keys[i], `${label_of(gu_keys[i])} · ${__('Women')} · ${u.unit}`, { programs: [u.program], dim: 'gender', dim_value: 'Female' })}>${x.pct}%</a>`
					: '—'}</td>`).join('')}
					<td>${d === null ? '—' : `<b class="${d < 0 ? 'pod-an-down' : ''}">${d > 0 ? '+' : ''}${d} ${__('pts')}</b>`}</td></tr>`;
			}).join('')}</tbody></table></div>`;
		// filled-in values as bars (biggest first); past `top`, the rest fold into one "Other" bar
		const dim_bars = (dim, rows, title, top = 8) => {
			const filled = rows.filter(x => x.value);
			const items = filled.slice(0, top).map(x => ({
				label: __(x.label), v: x.reg, note: __('{0} shortlisted', [pc(x.reach_cv, x.reg)]),
				drill: dd('registrations', `${title} · ${x.label}`, { dim, dim_value: x.value })
			}));
			const rest = filled.slice(top);
			if (rest.length) {
				const v = rest.reduce((a, x) => a + x.reg, 0);
				const cv = rest.reduce((a, x) => a + x.reach_cv, 0);
				items.push({ label: __('Other ({0} values)', [rest.length]), v, note: __('{0} shortlisted', [pc(cv, v)]) });
			}
			return hbars(items, { empty: __('Not filled in for these applicants.') });
		};
		const not_given = (rows) => {
			const x = rows.find(r => !r.value);
			return x && x.reg ? `<div class="pod-tl-note pod-muted">${esc(__('Not filled in: {0}', [n(x.reg)]))}</div>` : '';
		};
		const edu = s.education || [];
		const age = s.age_band || [];
		const hs = (s.home_state || []).filter(x => x.value);

		// ── 6. Interviewers ──────────────────────────────────────────────
		const ivs = (s.interviewers || []).filter(x => x.forms);
		const iv_dec = ivs.reduce((a, x) => a + x.decided, 0);
		const iv_sel = ivs.reduce((a, x) => a + x.Select, 0);
		const iv_avg = iv_dec ? (iv_sel / iv_dec) * 100 : null;

		// ── 7. Reasons ───────────────────────────────────────────────────
		const decl = (s.decline || []).map(x => ({ label: x.value, v: x.n,
			drill: dd('registrations', `${__('Decline reason')} · ${x.value}`, { stage: 'Not selected', dim: 'decline_reason', dim_value: x.value }) }));
		const rej = (s.reject || []).map(x => ({ label: x.value, v: x.n, note: __(x.phase),
			drill: dd('registrations', `${__('Rejection reason')} · ${x.value}`, { stage: 'Not selected', dim: 'reject_reason', dim_value: x.value }) }));

		// ── 8. Data coverage ─────────────────────────────────────────────
		const FIELD_LABELS = { source: __('How they heard (source)'), gender: __('Gender'), education: __('Education'),
			age_band: __('Age (age / date of birth)'), home_state: __('Home state'), referrer: __('Employee referrer'),
			decline_reason: __('Offer decline reason'), reject_reason: __('Rejection reason') };
		const FIELD_NOTES = { referrer: __('Only filled when someone was referred.'),
			decline_reason: __('Share of declined offers / not joined with a reason.'), reject_reason: __('Share of rejected applicants with a reason.') };
		const all_units = cov.all_units || [];
		const cov_rows = (cov.fields || []).map(x => ({
			what: FIELD_LABELS[x.key] || x.key,
			where: x.units.length ? (x.units.length === all_units.length ? __('All units') : x.units.join(', ')) : __('Not captured'),
			missing: all_units.filter(u => !x.units.includes(u)).join(', '),
			pct: x.total ? this.pct(x.filled, x.total) : null, filled: x.filled, total: x.total, note: FIELD_NOTES[x.key] || ''
		})).concat([
			{ what: __('Application Status change history'), where: __('All units'), pct: hist_pct, filled: cov.history_docs, total: cov.moved,
				note: __('Needed for every time figure above.') },
			{ what: __('Interviewer named on the interview'), where: __('All units'), pct: cov.interviews ? this.pct(cov.interviews_named, cov.interviews) : null,
				filled: cov.interviews_named, total: cov.interviews, note: '' },
			{ what: __('Urban / rural, city tier (1, 2, 3)'), where: __('Not captured'), missing: '', pct: null, filled: 0, total: 0,
				note: __('No form asks for it yet — add a field to analyse it.') }
		]);
		const cov_tbl = `<div class="pod-table-scroll"><table class="pod-table pod-an-cov">
			<thead><tr><th>${__('Data')}</th><th>${__('Captured on')}</th><th>${__('Filled in')}</th><th>${__('Note')}</th></tr></thead>
			<tbody>${cov_rows.map(r => `<tr><td><b>${esc(r.what)}</b></td>
				<td title="${esc(r.missing ? __('Not on: {0}', [r.missing]) : '')}">${esc(r.where)}${r.missing && r.where !== __('Not captured') ? ` <span class="pod-muted">· ${esc(__('not on {0}', [r.missing]))}</span>` : ''}</td>
				<td>${r.pct === null ? '<span class="pod-muted">—</span>' : `<span class="pod-an-inbar ${r.pct < 50 ? 'is-low' : ''}"><i style="width:${r.pct}%"></i></span><b>${r.pct}%</b> <span class="pod-muted">${esc(__('{0} of {1}', [n(r.filled), n(r.total)]))}</span>`}</td>
				<td class="pod-muted" title="${esc(r.note)}">${esc(r.note)}</td></tr>`).join('')}</tbody></table></div>`;

		// ── Management review (2026-11-24): offer acceptance by unit ─────
		const acc_u = {};
		jds.forEach(j => {
			const u = acc_u[j.unit] = acc_u[j.unit] || { unit: j.unit, program: j.program, offers: 0, accepted: 0, declined: 0 };
			u.offers += j.reach_offer || 0; u.accepted += j.reach_accepted || 0; u.declined += j.declined || 0;
		});
		const acc_rows = Object.values(acc_u).filter(u => u.offers).sort((a, b) => b.offers - a.offers);
		const acc_tbl = !acc_rows.length ? empty(__('No offers made within these filters.')) : `<div class="pod-table-scroll"><table class="pod-table">
			<thead><tr><th>${__('Unit')}</th><th>${__('Offers made')}</th><th>${__('Accepted')}</th><th>${__('Declined / not joined')}</th>
				<th>${__('Still deciding')}</th><th>${__('Acceptance')}</th></tr></thead>
			<tbody>${acc_rows.map(u => {
				const decided = u.accepted + u.declined;
				return `<tr><td><b>${esc(u.unit)}</b></td>
					<td><a class="pod-an-num" ${dd('card', `${__('Offers')} · ${u.unit}`, { card: 'reach_offer', programs: [u.program] })}>${n(u.offers)}</a></td>
					<td><a class="pod-an-num" ${dd('card', `${__('Accepted')} · ${u.unit}`, { card: 'reach_accepted', programs: [u.program] })}>${n(u.accepted)}</a></td>
					<td>${n(u.declined)}</td><td>${n(Math.max(0, u.offers - decided))}</td>
					<td>${decided ? `<b>${this.pct(u.accepted, decided)}%</b>` : '<span class="pod-muted">—</span>'}</td></tr>`;
			}).join('')}</tbody></table></div>`;

		// ── where time could be saved (from the step + feedback numbers) ──
		const own_label = Object.fromEntries((s.owners || []).map(o => [o.key, __(o.label)]));
		const slow = (s.steps || []).filter(x => x.n && x.total_days).sort((a, b) => (b.total_days || 0) - (a.total_days || 0)).slice(0, 3);
		const fb_late = (s.turnaround || []).filter(t => t.n && t.median !== null && t.median > 2);
		const fb_pending = (s.turnaround || []).reduce((a, t) => a + (t.pending || 0), 0);
		const tips = [];
		slow.forEach(x => tips.push(__('<b>{0}</b>: {1} applicant-days of waiting in total — {2} stays, {3} on average each — owned by {4}.',
			[esc(__(x.label)), esc(n(x.total_days)), esc(n(x.n)), esc(days(x.avg)), esc(own_label[x.owner] || x.owner)])));
		fb_late.forEach(t => tips.push(__('<b>{0}</b>: feedback takes a median of {1} after the interview (target: within 2 days).',
			[esc(t.unit), esc(days(t.median))])));
		if (fb_pending) tips.push(__('<b>{0}</b> interviews have no feedback form yet — chasing these shortens the interview stage directly.', [esc(n(fb_pending))]));
		const save_box = tips.length ? `<ul class="pod-an-tips">${tips.map(t => `<li>${t}</li>`).join('')}</ul>`
			: empty(__('Not enough recorded status changes yet to point at a slow step.'));

		// ── review checklist: every point of the management review and where it is answered ──
		const RV = { done: __('Built'), new: __('New'), data: __('Needs data'), free: __('Free version'), review: __('To review') };
		const review = [
			['review', __('Box titles make sense to users'), __('Every card has an ⓘ and the Card guide; titles still to be checked with users'), ''],
			['done', __('(i) Time at each stage, and application → acceptance for each successful candidate'), __('Time taken'), 'time'],
			['done', __('(ii) Conversion rate at each stage'), __('Conversion'), 'conversion'],
			['done', __('(iii) Conversion by unit'), __('Conversion'), 'conversion'],
			['new', __('(iv) Offer → acceptance for each job description and each unit'), __('Job descriptions (by JD and, new, by unit)'), 'jd'],
			[decl.length ? 'done' : 'data', __('(v) Why applicants declined the offer'), __('Reasons — fill "Decline Reason" when marking Offer Declined'), 'reasons'],
			['done', __('(vi) Sources and influencers (referrers)'), __('Sources & referrals'), 'sources'],
			['new', __('(viii) Diversity: gender, education, home state, urban / rural'), __('Diversity & inclusion (home district type is new; few forms record the district)'), 'diversity'],
			['done', __('(ix) Application density per job over time; most / fewest applications'), __('Job descriptions'), 'jd'],
			['done', __('(x) Success rate by interviewer'), __('Interviewers'), 'interviewers'],
			['new', __('(xi) Which unit does more for diversity and inclusion'), __('Diversity & inclusion → Diversity by unit'), 'diversity'],
			['new', __('(xii) HR vs unit time, and where it can be made faster'), __('Time taken → Where time could be saved'), 'time'],
			['free', __('Anonymised analysis of interviewer comments'), __('Interviewer comments (keyword themes; AI analysis needs a paid API key)'), 'comments']
		];
		const review_box = `<details class="pod-an-review"><summary>${esc(__('Management review — where each point is answered ({0} points)', [review.length]))}</summary>
			<table class="pod-table"><thead><tr><th>${__('Point')}</th><th>${__('Where on this tab')}</th><th>${__('Status')}</th></tr></thead>
			<tbody>${review.map(([st, pt, where, id]) => `<tr><td>${esc(pt)}</td>
				<td>${id ? `<a class="pod-an-goto" data-goto="${id}">${esc(where)}</a>` : esc(where)}</td>
				<td><span class="pod-an-st is-${st}">${esc(RV[st])}</span></td></tr>`).join('')}</tbody></table></details>`;

		const updated = String(s.generated_at || '').slice(11, 16);
		$a.html(`
			<div class="pod-an-head pod-muted">${esc(__('Every chart follows the filters above · click any number or bar for its list · numbers cached up to 10 minutes (Refresh for fresh ones) · updated {0}', [updated]))}</div>

			${review_box}

			${group(__('Conversion'), __('How many applicants move on from each step, and how that differs between units.'), 'conversion')}
			${box(__('Step-by-step conversion, by unit'), __('Number reaching each step; small % = share of the step before; darker = more moved on'), conv,
				__('Each step counts everyone who got at least that far, even if rejected later, so the numbers only narrow left to right. The % under a number is the share of the step before who reached it — compare a column across units to see where one unit loses more applicants.'))}

			${group(__('Job descriptions'), __('Which openings draw applications, and how their offers turn out.'), 'jd')}
			${box(__('Offer acceptance by unit'), __('Offers made, accepted and declined per unit'), acc_tbl,
				__('Acceptance = accepted (including everyone now onboarding or joined) ÷ (accepted + declined / not joined). "Still deciding" = offers with no answer yet, left out of the rate.'))}
			${box(__('Applications, offers and acceptance by job description'), __('Every job code / role in scope · click a column to sort, a number for its list'),
				`<div class="pod-an-tools"><input type="search" class="pod-an-jdsearch" placeholder="${esc(__('Filter by role, job code or unit…'))}" aria-label="${esc(__('Filter job descriptions'))}"></div><div class="pod-table-scroll pod-short" id="pod-an-jd"></div>`,
				__('Acceptance = offers accepted (including everyone now onboarding or joined) ÷ (accepted + declined / not joined). Offers still awaiting a reply are left out of it. Months = calendar months in which this job received applications.'))}
			<div class="pod-grid-2">
				${box(__('Most applications'), __('Top 10 job descriptions'), hbars(most.map(jd_bar)))}
				${box(__('Fewest applications'), __('Bottom 10 job descriptions (with at least one)'), hbars(fewest.map(jd_bar)))}
			</div>
			${box(__('Applications per month'), __('The 10 most-applied job descriptions · darker = more applications that month'), heat_tbl)}

			${group(__('Time taken'), __('How long each part of the process takes, and who the waiting is on.'), 'time')}
			${time_kpis}
			${box(__('Days from application to each step, by unit'), __('Median days · n = applicants with a recorded change'), to_tbl,
				__('From the application date to the day the Application Status first reached that step. Reaching a later step counts as having reached the earlier ones by then.'))}
			<div class="pod-grid-2">
				${box(__('Time spent at each step'), __('Median days per stay, coloured by who the step waits on'), step_bars,
					__('A stay = from the day an applicant entered a step until their status moved to a different step. Consecutive statuses of the same step (e.g. Recruiter Round → Scheduled → Select) are one stay. "There now" = still at that step.'),
					legend(owners.map(o => ({ label: __(o.label), color: OWN[o.key] }))))}
				${box(__('Who the waiting is on'), __('Share of all recorded days applicants spent waiting'), owner_box,
					__('All completed stays added up per owner. HR team = screening, test, recruiter round, documents, offer letter, onboarding. Interview panel (unit) = functional and leadership rounds. Approvers = compensation approval. Candidate = deciding on the offer. This split is a starting assumption — tell us if a step belongs to someone else.'))}
			</div>
			${box(__('Where time could be saved'), __('Read from the numbers on this tab — the biggest waits first'), save_box,
				__('The steps with the most applicant-days of waiting, feedback that takes more than 2 days, and interviews still without feedback. A starting point for a conversation with HR and the units, not a verdict.'))}
			${box(__('Feedback turnaround'), __('Days from the interview to the first feedback form submitted after it'), ta_tbl,
				__('For every interview held (not cancelled): the days until the applicant\'s first feedback form dated on or after the interview day. "No feedback yet" = no form since that interview; click it for the list.'))}
			${box(__('Successful candidates'), __('Everyone who accepted an offer · days from application · click a name for their profile'),
				`<div class="pod-table-scroll pod-short" id="pod-an-succ"></div>`,
				__('Days come from the status change history; "—" means the change was not recorded.'))}

			${group(__('Sources & referrals'), __('Where applicants heard about the opening, and which sources and employees bring people who get through.'), 'sources')}
			${box(__('Source quality'), __('Applicants per source and how far they get'), src_tbl,
				__('Offer rate = offers made per 1,000 applicants from that source, so small and large sources compare fairly.'))}
			${box(__('Employee referrers'), (s.referrer_count || 0) > refs.length ? __('Top {0} of {1} employees who referred someone', [refs.length, s.referrer_count]) : __('Employees named as the referrer'), ref_tbl,
				__('From "If yes — employee name" on the registration (Field). The people who bring in applicants who get shortlisted and hired are your strongest influencers.'))}

			${group(__('Diversity & inclusion'), __('Who applies, and whether that mix holds as applicants move through the process.'), 'diversity')}
			<div class="pod-grid-2">
				${box(__('Diversity by unit'), __('Which unit reaches a wider mix of applicants, and keeps it through to the offer'),
					`<div id="pod-an-x-div">${empty(__('Loading…'))}</div>`,
					__('Women = share of applicants with gender filled in. "At offer" = the same share among applicants made an offer — a unit whose share holds or rises is doing more for gender balance. Home states = how many states its applicants come from. Smaller districts = share of applicants whose home district is not a metro or large city (only where the form records the district).'))}
				${box(__('Home district type (urban / rural)'), __('Applicants by the kind of district they come from'),
					`<div id="pod-an-x-dist">${empty(__('Loading…'))}</div>`,
					__('No form asks "urban or rural" directly, so this groups the home district: Metro (Tier 1: Mumbai, Delhi, Bengaluru Urban, Chennai, Kolkata, Hyderabad, Pune, Ahmedabad), Large city (Tier 2, about 100 big-city districts) and Other districts (smaller towns and rural areas). Field: Native District · Health: City / District. Grants and Scholarship do not record a district.'))}
			</div>
			<div class="pod-grid-2">
				${box(__('Gender at each step'), __('Share of women, men and other at each step (gender filled in)'), g_box, '',
					legend(gkeys.map(k => ({ label: __(k), color: GEN[k] }))))}
				${box(__('Women\'s share by unit'), __('% women at each step · last column = change from registration to offer'), gu_tbl,
					__('A unit whose share of women rises (or holds) from registration to offer is doing more for gender balance than one where it falls. Click a % for those women.'))}
			</div>
			<div class="pod-grid-3">
				${box(__('Education'), __('Highest qualification · click for the list'), dim_bars('education', edu, __('Education')) + not_given(edu))}
				${box(__('Age group'), __('At application · click for the list'), dim_bars('age_band', age, __('Age')) + not_given(age),
					__('From the Age field, or the date of birth on the application date. Placeholder values (0, 1900-01-01, future dates) count as not filled in.'))}
				${box(__('Home state'), __('Where applicants come from · darker = more'), hs.length ? '<div class="pod-india pod-an-map"></div>' : empty(__('Home state is not filled in for these applicants.')),
					__('Field: Native State · Health: State / Union territory · Scholarship: State of residence. Grants does not capture it.'))}
			</div>

			${group(__('Interviewers'), __('How outcomes vary between interviewers — names hidden by default.'), 'interviewers')}
			${box(__('Interviewer outcomes'), iv_avg === null ? '' : __('Average select rate across all interviewers: {0}%', [Math.round(iv_avg * 10) / 10]),
				`<div class="pod-table-scroll pod-short" id="pod-an-iv"></div>`,
				__('From the result on each feedback form, per panelist. Select rate = Select ÷ (Select + Reject + On hold). Interviewers see different candidates and rounds, so read a big difference as a prompt for a calibration conversation, not a verdict; fewer than 5 decisions is too few to compare.'),
				`<label class="pod-an-toggle"><input type="checkbox" class="pod-an-names"> ${__('Show names')}</label>`)}

			${group(__('Interviewer comments'), __('What interviewers write about applicants — anonymised: only themes and common words are shown, never a comment, an applicant or an interviewer.'), 'comments')}
			<div id="pod-an-x-com">${empty(__('Loading…'))}</div>

			${group(__('Reasons'), __('What is recorded about why applicants decline or are turned down.'), 'reasons')}
			<div class="pod-grid-2">
				${box(__('Why offers were declined'), __('Decline reason recorded on the registration'),
					hbars(decl, { empty: __('No decline reasons recorded yet. Filling "Decline Reason" when marking Offer Declined makes this chart work (compensation, location, another offer…).') }))}
				${box(__('Recorded rejection reasons'), __('"Reasons for reject" / "Reason for regret" on the registration'), hbars(rej, { empty: __('No rejection reasons recorded for these applicants.') }))}
			</div>

			${group(__('Data coverage'), __('How complete the data behind these charts is — the gaps to close for better analytics.'), 'coverage')}
			${box(__('What is captured, and how much is filled in'), __('For the applicants in scope'), cov_tbl)}
		`);

		$a.find('.pod-an-goto').on('click', (e) => {
			const el = $a.find(`#pod-an-g-${$(e.currentTarget).data('goto')}`)[0];
			if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
		});
		this.load_analytics_extra($a);

		// job descriptions table (client-side sort + filter over all rows)
		const jd_cols = [
			{ key: 'unit', label: __('Unit') },
			{ key: 'job_code', label: __('Job code'), nw: true },
			{ key: 'role', label: __('Role') },
			{ key: 'reg', label: __('Applications'), render: (j) => jd_cell(j, 'reg', __('Applications')) },
			{ key: 'reach_cv', label: __('CV shortlisted'), render: (j) => `${jd_cell(j, 'reach_cv', __('CV shortlisted'))} <span class="pod-muted">${pc(j.reach_cv, j.reg)}</span>` },
			{ key: 'reach_offer', label: __('Offers'), render: (j) => jd_cell(j, 'reach_offer', __('Offers')) },
			{ key: 'reach_accepted', label: __('Accepted'), render: (j) => jd_cell(j, 'reach_accepted', __('Accepted')) },
			{ key: 'declined', label: __('Declined'), render: (j) => n(j.declined) },
			{ key: 'acc_rate', label: __('Acceptance'), sort: (j) => (j.acc_rate === null ? -1 : j.acc_rate),
				render: (j) => (j.acc_rate === null ? '<span class="pod-muted">—</span>' : `<b>${Math.round(j.acc_rate * 1000) / 10}%</b>`) },
			{ key: 'active_months', label: __('Months'), render: (j) => `${n(j.active_months)} <span class="pod-muted">${esc(j.first ? `${mon(j.first)} – ${mon(j.last)}` : '')}</span>` }
		];
		const $jd = $a.find('#pod-an-jd');
		const draw_jd = () => {
			const q = String($a.find('.pod-an-jdsearch').val() || '').toLowerCase().trim();
			const rows = q ? jds.filter(j => `${j.unit} ${j.job_code} ${j.role}`.toLowerCase().includes(q)) : jds;
			this.sortable_table($jd, jd_cols, rows, { default_sort: 'reg', default_dir: -1, empty: __('No job descriptions match.') });
		};
		draw_jd();
		let jt = null;
		$a.find('.pod-an-jdsearch').on('input', () => { clearTimeout(jt); jt = setTimeout(draw_jd, 200); });

		// successful candidates
		this.sortable_table($a.find('#pod-an-succ'), [
			{ key: 'name', label: __('Applicant'), render: (r) => this.cand_link(r) },
			{ key: 'unit', label: __('Unit') },
			{ key: 'role', label: __('Role') },
			{ key: 'applied', label: __('Applied'), nw: true, render: (r) => esc(this.fmt_date(r.applied)) },
			...[['to_offer', __('Days to offer')], ['to_accept', __('Days to accept')], ['to_join', __('Days to join')]].map(([k, l]) => ({
				key: k, label: l, nw: true, sort: (r) => (r[k] === null || r[k] === undefined ? 1e9 : r[k]),
				render: (r) => (r[k] === null || r[k] === undefined ? '<span class="pod-muted">—</span>' : `<b>${n(r[k])}</b>`) })),
			{ key: 'status', label: __('Status') }
		], s.successes || [], { default_sort: 'applied', default_dir: -1, empty: __('Nobody has accepted an offer within these filters.') });

		// interviewers (anonymised unless "Show names" is ticked)
		const draw_iv = () => {
			const show = $a.find('.pod-an-names').prop('checked');
			const rows = ivs.map((x, i) => Object.assign({}, x, {
				who: show ? x.label : __('Interviewer {0}', [String(i + 1).padStart(2, '0')]),
				rate: x.decided ? (x.Select / x.decided) * 100 : null
			}));
			this.sortable_table($a.find('#pod-an-iv'), [
				{ key: 'who', label: __('Interviewer'), render: (r) => (show && r.by
					? `<a class="pod-an-num" ${dd('feedback', `${__('Feedback by')} ${r.label}`, { search: r.by })}>${esc(r.who)}</a>` : `<b>${esc(r.who)}</b>`) },
				{ key: 'units', label: __('Units'), render: (r) => esc((r.units || []).join(', ')) },
				{ key: 'forms', label: __('Feedback forms'), render: (r) => n(r.forms) },
				{ key: 'Select', label: __('Select'), render: (r) => n(r.Select) },
				{ key: 'Reject', label: __('Reject'), render: (r) => n(r.Reject) },
				{ key: 'On hold', label: __('On hold'), render: (r) => n(r['On hold']) },
				{ key: 'rate', label: __('Select rate'), sort: (r) => (r.rate === null ? -1 : r.rate), render: (r) => (r.rate === null ? '<span class="pod-muted">—</span>'
					: `<b>${Math.round(r.rate * 10) / 10}%</b>${r.decided < 5 ? ` <span class="pod-muted">${esc(__('only {0}', [n(r.decided)]))}</span>` : ''}`) },
				{ key: 'diff', label: __('vs average'), sort: (r) => (r.rate === null || iv_avg === null ? -1e9 : r.rate - iv_avg), render: (r) => {
					if (r.rate === null || iv_avg === null || r.decided < 5) return '<span class="pod-muted">—</span>';
					const d = Math.round((r.rate - iv_avg) * 10) / 10;
					return `<span class="${d < 0 ? 'pod-an-down' : ''}">${d > 0 ? '+' : ''}${d} ${__('pts')}</span>`;
				} }
			], rows, { default_sort: 'forms', default_dir: -1, empty: __('No feedback forms for these filters.') });
		};
		draw_iv();
		$a.find('.pod-an-names').on('change', draw_iv);

		// home state map
		const $tip = this.$root.find('#pod-tip');
		const tipon = (e, html) => $tip.html(html).css({ display: 'block', left: e.clientX + 14, top: e.clientY + 14 });
		if (hs.length) this.india_map($a.find('.pod-an-map'), hs.map(x => ({ state: x.value, n: x.reg })), tipon, $tip, __('applicants'));

		// interactions: hover tooltips, and every [data-drill] opens its list
		$a.find('[data-tip-html]').on('mousemove', (e) => tipon(e, $(e.currentTarget).attr('data-tip-html')))
			.on('mouseleave', () => $tip.hide());
		const open = (el) => {
			try {
				const d = JSON.parse(el.getAttribute('data-drill'));
				$tip.hide();
				this.drill(d.kind, d.title, d.extra || {});
			} catch (err) { /* malformed attribute — ignore */ }
		};
		$a.off('click.pan keydown.pan')
			.on('click.pan', '[data-drill]', (e) => { if (!$(e.target).closest('.pod-info').length) open(e.currentTarget); })
			.on('keydown.pan', '[data-drill]', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e.currentTarget); } });
		// applicant names (.pod-cand) are already handled by the page root's delegated click
	}

	open_timeline(program, id) {
		if (!program || !id) return;
		frappe.call({
			method: POD_API + 'get_candidate_timeline',
			args: { program, name: id },
			freeze: true,
			callback: (r) => { if (r.message) this.timeline_dialog(r.message); }
		});
	}

	// Timeline popup, oldest first, grouped by day: the time, then a card
	// whose colour says what kind of event it is (registration, form, status
	// change, interview, feedback). Outcomes (new status, feedback result)
	// are pills in the meaning colours used on the cards. "N days later"
	// shows the wait between days; a "Today" line separates interviews still
	// to come.
	timeline_dialog(t) {
		const esc = (v) => this.esc(v);
		const KINDS = {
			registered: [__('Registration'), '#64748B'], form: [__('Form'), '#2C5F8A'],
			status: [__('Status change'), '#6D4FA3'], interview: [__('Interview'), '#0F7A8A'],
			feedback: [__('Feedback'), '#2F7D4F']
		};
		const day = (at) => String(at || '').slice(0, 10);
		const evs = t.events || [];
		const today = day(t.now);
		const first = evs.length ? day(evs[0].at) : null;
		const past = evs.filter(e => day(e.at) <= today);
		const last = past.length ? day(past[past.length - 1].at) : first;
		const span = first ? frappe.datetime.get_diff(t.ended ? last : today, first) : 0;
		const counts = {};
		evs.forEach(e => { counts[e.kind] = (counts[e.kind] || 0) + 1; });
		const pill = (v, tone) => `<span class="pod-pill" style="--c:${POD_TONES[tone] || POD_TONES.neutral}">${esc(v || __('(blank)'))}</span>`;

		const item = (e) => {
			const [kl, kc] = KINDS[e.kind] || [e.kind, POD_TONES.neutral];
			const future = day(e.at) > today;
			let title, body = '';
			if (e.kind === 'status') {
				// one line: old → new (the reason, if any, underneath)
				title = `<span class="pod-tli-flow is-inline">${pill(e.old, 'neutral')}<span class="pod-tli-arrow">→</span>${pill(e.new, e.tone)}</span>`;
				body = e.reason ? `<div class="pod-tli-meta">${esc(__('Reason'))}: ${esc(e.reason)}</div>` : '';
			} else if (e.kind === 'feedback') {
				title = esc(e.form || __('Feedback'));
				body = e.result ? `<div class="pod-tli-flow">${pill(e.result, e.tone)}</div>` : `<div class="pod-tli-meta">${__('No result recorded')}</div>`;
			} else {
				title = esc(e.title);
				if (e.detail) body = `<div class="pod-tli-meta">${esc(e.detail)}</div>`;
			}
			const flags = (e.cancelled ? `<span class="pod-flag" style="--c:${POD_TONES.bad}">${__('Cancelled')}</span>` : '')
				+ (future && !e.cancelled ? `<span class="pod-flag" style="--c:${POD_TONES.time}">${__('Upcoming')}</span>` : '');
			// "by …" underneath; the record link sits at the right of the title row
			const foot = e.by ? __('by {0}', [esc(e.by)]) : '';
			const link = e.doc ? `<a class="pod-tli-doc" target="_blank" rel="noopener" href="/app/${esc(e.route)}/${encodeURIComponent(e.doc)}"
				title="${esc(__('Open record'))}">${esc(e.doc)} ↗</a>` : '';
			return `<div class="pod-tli ${future ? 'is-future' : ''} ${e.cancelled ? 'is-cancelled' : ''}" data-kind="${esc(e.kind)}" style="--k:${kc}">
				<div class="pod-tli-time">${e.date_only ? '' : esc(String(e.at).slice(11, 16))}</div>
				<div class="pod-tli-card">
					<div class="pod-tli-top"><span class="pod-tli-kind">${esc(kl)}</span><span class="pod-tli-title">${title}</span>${flags}${link}</div>
					${body}
					${foot ? `<div class="pod-tli-foot">${foot}</div>` : ''}
				</div>
			</div>`;
		};

		// group by day
		const groups = [];
		evs.forEach(e => {
			const g = groups[groups.length - 1];
			if (g && g.day === day(e.at)) g.items.push(e);
			else groups.push({ day: day(e.at), items: [e] });
		});
		const fmt_day = (d) => {
			const m = moment(d);
			return `<b>${esc(m.format('DD MMM'))}</b><span>${esc(m.format('YYYY · ddd'))}</span>`;
		};
		let html = '', prev = null, today_drawn = false;
		const gap_html = (n) => n > 0 ? `<div class="pod-tlg-gap">${n === 1 ? __('1 day later') : __('{0} days later', [this.n(n)])}</div>` : '';
		groups.forEach(g => {
			if (!today_drawn && g.day > today) {
				html += gap_html(prev ? frappe.datetime.get_diff(today, prev) : 0);
				html += `<div class="pod-tl-today"><span>${__('Today')} · ${esc(this.fmt_date(today))}</span></div>`;
				today_drawn = true;
				prev = today;
			}
			html += gap_html(prev ? frappe.datetime.get_diff(g.day, prev) : 0);
			prev = g.day;
			html += `<div class="pod-tlg"><div class="pod-tlg-date">${fmt_day(g.day)}</div>
				<div class="pod-tlg-items">${g.items.map(item).join('')}</div></div>`;
		});
		if (!today_drawn && !t.ended && prev) html += gap_html(frappe.datetime.get_diff(today, prev));
		const end_tone = t.stage === 'Not selected' ? 'bad' : t.ended ? 'good' : 'info';
		html += `<div class="pod-tlg pod-tlg-end"><div class="pod-tlg-date"><b>${t.ended ? __('End') : __('Now')}</b></div>
			<div class="pod-tlg-items"><div class="pod-tli" style="--k:${POD_TONES[end_tone]}"><div class="pod-tli-time"></div>
				<div class="pod-tli-card"><div class="pod-tli-top"><span class="pod-tli-kind">${t.ended ? __('Final status') : __('Current status')}</span></div>
				<div class="pod-tli-flow">${pill(t.status, end_tone)}</div></div></div></div></div>`;

		// where they got to on the funnel (same steps as the top cards)
		const reached = t.reached || [];
		const steps = [this.step(__('Registered'), true)]
			.concat((t.steps || []).map(s => this.step(__(s.label), reached.includes(s.key))));
		if (t.stage === 'Not selected') steps.push(this.step(__('Not selected'), true, true));

		const d = new frappe.ui.Dialog({ title: esc(`${t.name} · ${__('Timeline')}`), size: 'extra-large' });
		d.$wrapper.find('.modal-dialog').addClass('modal-dialog-centered pod-modal-tl');
		d.$body.html(`<style>${POD_CSS}</style>
			<div class="pod-root pod-tlp">
				<div class="pod-tlp-head">
					<div class="pod-tlp-who">
						<div class="pod-tlp-avatar" style="--c:${POD_PROGRAM_COLORS[t.program] || '#64748B'}">${esc(String(t.name || '?').trim().charAt(0).toUpperCase())}</div>
						<div>
							<div class="pod-tlp-name">${esc(t.name)}
								<a class="pod-idlink" target="_blank" rel="noopener" href="/app/${esc(t.route)}/${encodeURIComponent(t.id)}">${esc(t.id)} ↗</a></div>
							<div class="pod-tlp-pills">${this.program_pill(t.program)} ${this.stage_pill(t.stage)} <span class="pod-muted">${esc(t.status)}</span></div>
						</div>
					</div>
					<button class="btn btn-default btn-xs pod-tl-detail">${__('Full details')}</button>
				</div>
				<div class="pod-tlp-stats">
					<div style="--c:#64748B"><span>${__('Started')}</span><b>${first ? esc(this.fmt_date(first)) : '—'}</b></div>
					<div style="--c:#2C5F8A"><span>${t.ended ? __('Ended') : __('Last activity')}</span><b>${last ? esc(this.fmt_date(last)) : '—'}</b></div>
					<div style="--c:#A16207"><span>${t.ended ? __('Total time') : __('In pipeline')}</span><b>${first ? __('{0} days', [this.n(span)]) : '—'}</b></div>
					<div style="--c:#0F7A8A"><span>${__('Events')}</span><b>${this.n(evs.length)}</b></div>
				</div>
				<div class="pod-journey pod-tlp-journey">${steps.join('')}</div>
				<div class="pod-tlp-filter">
					<button type="button" class="pod-tlf is-on" data-k="all">${__('All')} <span>${this.n(evs.length)}</span></button>
					${['status', 'interview', 'feedback', 'form'].map(k => `
						<button type="button" class="pod-tlf" data-k="${k}" style="--k:${KINDS[k][1]}" ${counts[k] ? '' : 'disabled'}>
							<i class="pod-dot" style="--c:${KINDS[k][1]}"></i>${esc(KINDS[k][0])} <span>${counts[k] || 0}</span></button>`).join('')}
				</div>
				<div class="pod-tlp-scroll"><div class="pod-tl2">${html}</div>
					${!counts.status ? `<div class="pod-tl-note pod-muted">${__('No status changes are recorded for this applicant yet — they are logged from now on whenever the Application Status is edited.')}</div>` : ''}
				</div>
			</div>`);
		d.$body.find('.pod-tl-detail').on('click', () => { d.hide(); this.open_candidate(t.program, t.id); });
		d.$body.find('.pod-tlp-filter').on('click', '.pod-tlf', (e) => {
			const k = String($(e.currentTarget).data('k'));
			d.$body.find('.pod-tlf').removeClass('is-on');
			$(e.currentTarget).addClass('is-on');
			const $tl = d.$body.find('.pod-tl2').toggleClass('is-filtered', k !== 'all');
			$tl.find('.pod-tli[data-kind]').each((_, el) => { $(el).toggleClass('is-hidden', k !== 'all' && $(el).data('kind') !== k); });
			$tl.find('.pod-tlg:not(.pod-tlg-end)').each((_, g) => { $(g).toggleClass('is-hidden', !$(g).find('.pod-tli:not(.is-hidden)').length); });
		});
		d.show();
	}

	step(label, done, bad = false) {
		return `<div class="pod-step ${done ? 'is-done' : ''} ${bad ? 'is-bad' : ''}">
			<div class="pod-step-dot">${done ? (bad ? '✖' : '✓') : ''}</div><div class="pod-step-label">${this.esc(label)}</div></div>`;
	}

	feedback_body_html(f) {
		const esc = (v) => this.esc(v);
		const sections = (f.sections || []).map(s => `
			<div class="pod-fb-sec">
				${s.title ? `<div class="pod-fb-sec-title">${esc(s.title)}</div>` : ''}
				<div class="pod-fb-grid">${(s.fields || []).map(x => `
					<div class="${x.long ? 'is-long' : ''}"><div class="pod-muted">${esc(x.label)}</div>
					<div class="pod-fb-val">${esc(x.value).replace(/\n/g, '<br>')}</div></div>`).join('')}
				</div>
				${(s.tables || []).map(tb => `
					<div class="pod-muted" style="margin-top:6px;">${esc(tb.label)}</div>
					<table class="pod-table pod-fb-child"><thead><tr>${tb.columns.map(c => `<th>${esc(c)}</th>`).join('')}</tr></thead>
					<tbody>${tb.rows.map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`).join('')}
			</div>`).join('');
		return `<details class="pod-fb-card">
			<summary class="pod-fb-head">
				<span><b>${esc(f.doctype)}</b> · ${esc(this.fmt_dt(f.submitted_on))} · ${__('by')} ${esc(f.by)} ${this.result_pill(f.result)}</span>
				<a target="_blank" href="/app/${esc(f.route)}/${encodeURIComponent(f.name)}">${__('Open record')} ↗</a>
			</summary>
			${sections || `<div class="pod-muted">${__('No answers filled in.')}</div>`}
		</details>`;
	}

	// ── CSV ────────────────────────────────────────────────────────────────
	// Exports exactly the rows passed in (already permission-scoped by the
	// server). Cells starting with = + - @ are prefixed with ' so a
	// spreadsheet never evaluates them as formulas.
	export_csv(name, columns, rows) {
		const cols = columns.filter(c => !c.hidden);
		const cell = (v) => {
			let s = v === null || v === undefined ? '' : String(v);
			if (/^[=+\-@]/.test(s)) s = "'" + s;
			return '"' + s.replace(/"/g, '""') + '"';
		};
		const lines = [cols.map(c => cell(c.label)).join(',')].concat(rows.map(r =>
			cols.map(c => cell(c.csv ? c.csv(r) : r[c.key])).join(',')));
		const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = String(name).replace(/[^\w\-]+/g, '_').slice(0, 80) + '.csv';
		document.body.appendChild(a);
		a.click();
		setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
	}
}

// Colours are role tokens on .pod-root, re-stepped for Frappe's dark theme
// (html[data-theme="dark"]) rather than flipped automatically.
const POD_CSS = `
.pod-root { --page:#E9EFF6; --bg:#FFFFFF; --bg-soft:#F8FAFC; --border:#DDE3EA; --border-soft:#EDF1F5; --text:#1A2B3C;
	--text-2:#3E4C59; --muted:#6B7A8A; --head:#1F3A5A; --head-2:#2C5282; --link:#1F5FA6; --hover:#F5F8FB; --grid:#E4E9EF;
	--brand:#1F4E79; --brand-2:#1F4E79; --shadow:0 1px 2px rgba(16,24,40,.04);
	color:var(--text); }
:root[data-theme="dark"] .pod-root { --page:#141619; --bg:#1C1F24; --bg-soft:#22262C; --border:#343A42; --border-soft:#2A2F36;
	--text:#E8ECF1; --text-2:#C3CBD5; --muted:#8C98A6; --head:#25364D; --head-2:#2F4A6B; --link:#8DB8E8; --hover:#23272E; --grid:#343A42;
	--brand:#5B8FC7; --brand-2:#5B8FC7; --shadow:none; }
.pod-root { padding: 18px 22px 48px; transition: opacity .15s; background:var(--page); min-height:100%; }
.modal-body .pod-root { background:transparent; }
.pod-root.pod-loading, .pod-loading .pod-root { opacity:.6; }
.modal-body .pod-root { padding: 0; }
.pod-filters { background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:12px 16px 14px; margin-bottom:16px; box-shadow:var(--shadow); }
#pod-apply { background:var(--brand); border-color:var(--brand); color:#fff; }
#pod-apply:hover { filter:brightness(1.08); }
.pod-preset.is-on { background:var(--brand); border-color:var(--brand); color:#fff; }
.pod-presets { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; }
.pod-preset { border:1px solid var(--border); background:var(--bg-soft); color:var(--text-2); border-radius:20px; padding:3px 12px;
	font-size:12px; font-weight:600; cursor:pointer; }
.pod-preset:hover { border-color:var(--brand); color:var(--brand); }
.pod-preset.is-on:hover { color:#fff; }
.pod-filter-row { display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end; }
.pod-f { display:flex; flex-direction:column; gap:3px; }
.pod-f label { font-size:10.5px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.05em; margin:0; }
.pod-f input[type=date] { height:32px; border:1px solid var(--border); border-radius:8px; padding:0 8px; font-size:12.5px; background:var(--bg); color:var(--text); }
.pod-f-btns { flex-direction:row; gap:6px; margin-left:auto; }
.pod-ms { position:relative; min-width:170px; max-width:240px; }
.pod-ms-box { display:flex; flex-wrap:wrap; align-items:center; gap:4px; padding:3px 8px; border:1px solid var(--border);
	border-radius:8px; background:var(--bg); cursor:pointer; min-height:32px; }
.pod-ms.open .pod-ms-box { border-color:var(--brand); box-shadow:0 0 0 3px color-mix(in srgb, var(--brand) 18%, transparent); }
.pod-ms-ph { font-size:12.5px; color:var(--muted); }
.pod-ms-chip { display:inline-flex; align-items:center; gap:4px; background:color-mix(in srgb, var(--brand) 12%, transparent); color:var(--text-2); border-radius:6px;
	padding:1px 5px 1px 7px; font-size:11px; font-weight:600; max-width:120px; }
.pod-ms-chip .txt { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pod-ms-chip .x { cursor:pointer; opacity:.7; }
.pod-ms-more { font-size:11px; color:var(--muted); font-weight:600; }
.pod-ms-panel { display:none; position:absolute; top:calc(100% + 4px); left:0; z-index:60; background:var(--bg);
	border:1px solid var(--border); border-radius:10px; box-shadow:0 10px 24px -8px rgba(16,24,40,.25);
	width:max(100%,270px); max-width:min(360px,90vw); max-height:300px; overflow-y:auto; }
.pod-ms.open .pod-ms-panel { display:block; }
.pod-ms-search { position:sticky; top:0; background:var(--bg); padding:6px; border-bottom:1px solid var(--border-soft); }
.pod-ms-search input { width:100%; padding:5px 8px; border:1px solid var(--border); border-radius:6px; font-size:12px; background:var(--bg); color:var(--text); }
.pod-ms-actions { display:flex; justify-content:space-between; padding:5px 8px; border-bottom:1px solid var(--border-soft); font-size:11px; }
.pod-ms-actions a { color:var(--link); cursor:pointer; font-weight:600; }
.pod-ms-opt { display:flex; gap:8px; padding:6px 10px; font-size:12px; cursor:pointer; margin:0; font-weight:400; color:var(--text); }
.pod-ms-opt:hover { background:var(--hover); }
.pod-ms-empty { padding:10px; font-size:12px; color:var(--muted); text-align:center; }
/* ── cards: flat, bordered, colour only where it means something ── */
.pod-cards { margin-bottom:18px; }
.pod-headline { display:grid; grid-template-columns:repeat(6, minmax(0,1fr)); gap:12px; }
/* the rejects card sits beside the funnel, not in it: no arrow into it, red top line */
.pod-headline.is-funnel .pod-kpi:has(+ .is-aside)::after { display:none; }
/* funnel: a small chevron between steps */
.pod-headline.is-funnel { column-gap:18px; }
.pod-headline.is-funnel .pod-kpi:not(:last-child)::after { content:'›'; position:absolute; right:-14px; top:38px; width:10px;
	text-align:center; font-size:20px; line-height:1; color:var(--muted); pointer-events:none; }
.pod-kpi-value .pod-share { font-size:15px; color:var(--text-2); margin-left:8px; }
/* funnel bars */
.pod-fun { display:flex; flex-direction:column; gap:2px; }
.pod-fun-row { display:grid; grid-template-columns:150px minmax(0,1fr) 80px 120px 90px 150px; align-items:center; gap:12px;
	padding:6px 6px; border-radius:6px; font-size:12.5px; color:var(--text); }
.pod-fun-row.is-click { cursor:pointer; }
.pod-fun-row.is-click:hover, .pod-fun-row.is-click:focus-visible { background:var(--hover); outline:none; }
.pod-fun-label { font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-fun-track { height:18px; background:var(--border-soft); border-radius:0 4px 4px 0; overflow:hidden; }
.pod-fun-bar { height:100%; background:#2C5F8A; border-radius:0 4px 4px 0; }
:root[data-theme="dark"] .pod-fun-bar { background:#5B8FC7; }
.pod-fun-row.is-click:hover .pod-fun-bar { opacity:.85; }
.pod-fun-val { text-align:right; font-variant-numeric:tabular-nums; font-size:13px; }
.pod-fun-pct { white-space:nowrap; font-variant-numeric:tabular-nums; }
.pod-fun-pct.pod-muted { font-size:12px; }
.pod-fun-lost { font-size:11.5px; color:var(--muted); white-space:nowrap; font-variant-numeric:tabular-nums; }
@media (max-width: 900px) { .pod-fun-row { grid-template-columns:110px minmax(0,1fr) 64px; row-gap:2px; }
	.pod-fun-pct, .pod-fun-lost { grid-column:2 / -1; } .pod-fun-pct:empty, .pod-fun-lost:empty { display:none; } }
/* card names a little bigger */
.pod-root .pod-kpi-label, .pod-root .pod-tile-title { font-size:13.5px; font-weight:650; color:var(--text); }
.pod-root .pod-half-label { font-size:12.5px; color:var(--text); }
.pod-headline.is-funnel .pod-kpi::after { top:30px; }
/* unit cards at the top of a drilldown popup */
.pod-dd-units { display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:8px; margin-bottom:12px; }
.pod-dd-unit { display:flex; flex-direction:column; align-items:flex-start; gap:2px; text-align:left; cursor:pointer;
	border:1px solid var(--border); border-radius:8px; background:var(--bg); padding:8px 12px; color:var(--text); }
.pod-dd-unit:hover:not(:disabled) { border-color:var(--brand); }
.pod-dd-unit.is-on { border-color:var(--brand); box-shadow:inset 0 0 0 1px var(--brand);
	background:color-mix(in srgb, var(--brand) 7%, var(--bg)); }
.pod-dd-unit:disabled { opacity:.5; cursor:default; }
.pod-dd-unit-name { font-size:12px; font-weight:600; color:var(--text-2); }
.pod-dd-unit-v { display:flex; align-items:baseline; gap:6px; }
.pod-dd-unit-v b { font-size:18px; font-variant-numeric:tabular-nums; }
.pod-dd-unit-v small { font-size:11.5px; color:var(--muted); }
.pod-fun-table td { white-space:nowrap; }
/* tabs */
.pod-tabs { display:flex; gap:2px; margin-bottom:12px; border-bottom:1px solid var(--border); }
.pod-tab { background:none; border:0; border-bottom:2px solid transparent; margin-bottom:-1px; padding:7px 16px;
	font-size:13px; font-weight:600; color:var(--muted); cursor:pointer; }
.pod-tab:hover { color:var(--text); }
.pod-tab.is-on { color:var(--brand); border-bottom-color:var(--brand); }
.pod-tab:focus-visible { outline:2px solid var(--brand); outline-offset:-2px; }
.pod-pane[hidden] { display:none !important; }
/* timeline tab: full-width list; the timeline itself opens in a popup */
/* timeline tab charts */
.pod-root { --pipe-open:#256ABF; --pipe-ended:#9EC5F4; }
:root[data-theme="dark"] .pod-root { --pipe-open:#5598E7; --pipe-ended:#2B4C78; }
.pod-tl-charts { padding:14px; border-top:1px solid var(--border-soft); transition:opacity .15s; }
.pod-tl-charts.pod-st-loading { opacity:.55; }
.pod-tl-charts:empty { display:none; }
.pod-tl-charts .pod-grid-2 { gap:12px; }
.pod-tl-kpis { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:12px; margin-bottom:12px; }
.pod-tl-kpi { border:1px solid var(--border); border-top:3px solid var(--c); border-radius:8px; padding:10px 12px; background:var(--bg);
	display:flex; flex-direction:column; gap:2px; min-width:0; }
.pod-tl-kpi.is-click { cursor:pointer; }
.pod-tl-kpi.is-click:hover, .pod-tl-kpi.is-click:focus-visible { background:var(--hover); outline:none; }
.pod-tl-kpi-top { display:flex; align-items:center; gap:6px; }
.pod-tl-kpi-top span { font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); }
.pod-tl-kpi b { font-size:22px; color:var(--text); font-variant-numeric:tabular-nums; letter-spacing:-.01em; }
.pod-tl-kpi small { font-size:11.5px; color:var(--muted); }
.pod-tl-chart { border:1px solid var(--border); border-radius:8px; padding:12px 14px; background:var(--bg); min-width:0; }
.pod-tl-chart-head { display:flex; justify-content:space-between; align-items:flex-start; gap:10px; flex-wrap:wrap; margin-bottom:8px; }
.pod-tl-chart-title { font-size:13.5px; font-weight:700; color:var(--text); }
.pod-legend { display:flex; gap:12px; font-size:11.5px; color:var(--text-2); }
.pod-legend span { display:inline-flex; align-items:center; gap:5px; white-space:nowrap; }
.pod-legend i, .pod-legend-dot { display:inline-block; width:10px; height:10px; border-radius:2px; }
.pod-legend-dot { margin-right:5px; vertical-align:-1px; }
.pod-svg .pod-axis-v { fill:var(--text-2); font-weight:600; }
.pod-tl-stagebars .pod-bar-row { grid-template-columns:120px minmax(0,1fr) 190px; }
.pod-days { font-weight:600; font-variant-numeric:tabular-nums; }
.pod-days.is-long { color:#B7651B; }
@media (max-width: 900px) { .pod-tl-kpis { grid-template-columns:repeat(2, minmax(0,1fr)); } }
@media (max-width: 600px) { .pod-tl-stagebars .pod-bar-row { grid-template-columns:90px minmax(0,1fr); }
	.pod-tl-stagebars .pod-bar-val { grid-column:1 / -1; text-align:left; } }
/* offer update charts */
.pod-offers-head { margin:0 2px 10px; }
.pod-grid-3 { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:12px; }
.pod-tl-chart-title .pod-info { margin-left:6px; display:inline-block; vertical-align:-2px; }
.pod-offers [data-cat] { cursor:pointer; }
.pod-offers [data-cat]:hover rect:first-child { fill:var(--hover); }
.pod-donut { display:flex; align-items:center; gap:14px; flex-wrap:wrap; }
.pod-donut-svg { width:170px; height:170px; flex:none; }
.pod-donut-svg .pod-slice:hover { opacity:.85; }
.pod-donut-total { font-size:20px; font-weight:700; fill:var(--text); }
.pod-donut-legend { flex:1; min-width:150px; display:flex; flex-direction:column; gap:6px; font-size:12px; color:var(--text-2); }
.pod-donut-legend > div { display:grid; grid-template-columns:10px minmax(0,1fr) auto 42px; align-items:center; gap:8px; }
.pod-donut-legend i { width:10px; height:10px; border-radius:2px; }
.pod-donut-legend .lbl { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.pod-donut-legend b { color:var(--text); font-variant-numeric:tabular-nums; }
.pod-donut-legend .pod-muted { text-align:right; }
.pod-india-svg { display:block; width:100%; max-height:420px; margin:0 auto; }
.pod-state { stroke:var(--bg); stroke-width:0.8; stroke-linejoin:round; }
.pod-state:hover { stroke:var(--text); stroke-width:1.4; }
.pod-state-n { font-size:24px; font-weight:700; fill:#1A2B3C; paint-order:stroke; stroke:rgba(255,255,255,.75); stroke-width:5px;
	pointer-events:none; font-variant-numeric:tabular-nums; }
.pod-state-n.is-dark { fill:#fff; stroke:rgba(16,40,80,.55); }
.pod-map-credit { font-size:10.5px; color:var(--muted); text-align:right; margin-top:4px; }
.pod-map-credit a { color:var(--muted); text-decoration:underline; }
.pod-tile-legend { display:flex; align-items:center; gap:3px; justify-content:center; margin-top:6px; }
.pod-tile-legend i { width:20px; height:8px; border-radius:2px; }
.pod-tile-legend span { margin:0 4px; }
@media (max-width: 1250px) { .pod-grid-3 { grid-template-columns:repeat(2, minmax(0,1fr)); } }
@media (max-width: 760px) { .pod-grid-3 { grid-template-columns:minmax(0,1fr); } }
.pod-tl-tools { display:flex; align-items:flex-end; gap:10px; flex-wrap:wrap; padding:10px 14px; border-bottom:1px solid var(--border-soft);
	background:var(--bg-soft); }
.pod-tl-tool { display:flex; flex-direction:column; gap:3px; margin:0; }
.pod-tl-tool span { font-size:10.5px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.05em; }
.pod-tl-tool select { height:32px; min-width:170px; max-width:260px; border:1px solid var(--border); border-radius:8px; padding:0 8px;
	font-size:12.5px; background:var(--bg); color:var(--text); }
.pod-tl-tool-wide select { min-width:240px; max-width:340px; }
.pod-tl-tool select:focus { border-color:var(--brand); outline:none; box-shadow:0 0 0 3px color-mix(in srgb, var(--brand) 16%, transparent); }
.pod-tl-clear { height:32px; }
@media (max-width: 600px) { .pod-tl-tool, .pod-tl-tool select { width:100%; max-width:none; } }
.pod-tl-list .pod-cand { text-decoration:underline; text-decoration-color:color-mix(in srgb, var(--link) 35%, transparent); text-underline-offset:3px; }
.modal-dialog.pod-modal-tl { max-width:min(1040px, 94vw); width:94vw; }
.pod-tlp-head { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:14px; }
.pod-tlp-who { display:flex; align-items:center; gap:12px; min-width:0; }
.pod-tlp-avatar { flex:none; width:42px; height:42px; border-radius:50%; display:grid; place-items:center; font-size:17px; font-weight:700;
	color:color-mix(in srgb, var(--c) 85%, #000); background:color-mix(in srgb, var(--c) 14%, var(--bg));
	border:1px solid color-mix(in srgb, var(--c) 35%, transparent); }
:root[data-theme="dark"] .pod-tlp-avatar { color:color-mix(in srgb, var(--c) 70%, #fff); }
.pod-tlp-name { font-size:16px; font-weight:700; color:var(--text); display:flex; align-items:baseline; gap:10px; flex-wrap:wrap; }
.pod-tlp-name .pod-idlink { font-size:12.5px; }
.pod-tlp-pills { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:4px; }
.pod-tlp-stats { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:10px; }
.pod-tlp-stats > div { border:1px solid var(--border); border-top:3px solid var(--c); border-radius:8px; padding:9px 12px;
	background:color-mix(in srgb, var(--c) 4%, var(--bg)); display:flex; flex-direction:column; gap:2px; }
.pod-tlp-stats span { font-size:10.5px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:var(--muted); }
.pod-tlp-stats b { font-size:16px; color:var(--text); font-variant-numeric:tabular-nums; }
.pod-tlp-journey { margin:16px 0 6px; }
.pod-tlp-filter { display:flex; gap:6px; flex-wrap:wrap; padding:10px 0; border-top:1px solid var(--border-soft); margin-top:8px; }
.pod-tlf { display:inline-flex; align-items:center; border:1px solid var(--border); background:var(--bg); color:var(--text-2);
	border-radius:20px; padding:3px 11px; font-size:12px; font-weight:600; cursor:pointer; }
.pod-tlf .pod-dot { width:7px; height:7px; margin-right:6px; }
.pod-tlf span { margin-left:5px; color:var(--muted); font-weight:500; font-variant-numeric:tabular-nums; }
.pod-tlf:hover:not(:disabled) { border-color:var(--k, var(--brand)); }
.pod-tlf.is-on { background:color-mix(in srgb, var(--k, var(--brand)) 12%, var(--bg)); border-color:var(--k, var(--brand)); color:var(--text); }
.pod-tlf:disabled { opacity:.45; cursor:default; }
.pod-tlp-scroll { max-height:58vh; overflow:auto; overscroll-behavior:contain; border:1px solid var(--border); border-radius:10px;
	background:var(--bg-soft); padding:16px 18px 6px; }
.pod-tlg { display:grid; grid-template-columns:86px minmax(0,1fr); gap:14px; }
.pod-tlg.is-hidden, .pod-tli.is-hidden, .pod-tl2.is-filtered .pod-tlg-gap { display:none; }
.pod-tlg-date { text-align:right; padding-top:9px; display:flex; flex-direction:column; line-height:1.25; }
.pod-tlg-date b { font-size:13.5px; color:var(--text); }
.pod-tlg-date span { font-size:11px; color:var(--muted); }
.pod-tlg-items { border-left:2px solid var(--border); padding:0 0 4px 18px; display:flex; flex-direction:column; gap:8px; }
.pod-tlg-end .pod-tlg-items { border-left-style:dashed; padding-bottom:12px; }
.pod-tli { position:relative; display:grid; grid-template-columns:40px minmax(0,1fr); gap:8px; align-items:start; }
.pod-tli::before { content:''; position:absolute; left:-25px; top:12px; width:12px; height:12px; border-radius:50%;
	background:var(--k); border:2px solid var(--bg-soft); box-shadow:0 0 0 1px var(--k); }
.pod-tli.is-future::before { background:var(--bg-soft); border:2px dashed var(--k); box-shadow:none; }
.pod-tli-time { font-size:11.5px; color:var(--muted); padding-top:10px; font-variant-numeric:tabular-nums; }
.pod-tli-card { background:var(--bg); border:1px solid var(--border); border-left:3px solid var(--k); border-radius:8px; padding:8px 12px; min-width:0; }
.pod-tli.is-cancelled .pod-tli-card { opacity:.7; }
.pod-tli-top { display:flex; align-items:center; gap:4px 8px; flex-wrap:wrap; }
.pod-tli-kind { font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:.05em; color:color-mix(in srgb, var(--k) 85%, #000);
	background:color-mix(in srgb, var(--k) 11%, transparent); border-radius:4px; padding:1px 6px; }
:root[data-theme="dark"] .pod-tli-kind { color:color-mix(in srgb, var(--k) 65%, #fff); }
.pod-tli-title { font-size:13px; font-weight:650; color:var(--text); }
.pod-tli-top .pod-flag { margin-left:0; }
.pod-tli-flow { display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-top:5px; }
.pod-tli-flow.is-inline { display:inline-flex; margin-top:0; }
/* tighter, calmer timeline cards */
.pod-tlg-items { gap:6px; }
.pod-tli-card { padding:7px 12px; border-color:var(--border-soft); border-left-width:3px; }
.pod-tli[data-kind="status"] .pod-tli-card { padding:6px 12px; background:var(--bg); }
.pod-tli-top { gap:4px 8px; }
.pod-tli-meta { font-size:12px; margin-top:2px; }
.pod-tli-foot { margin-top:2px; }
.pod-tli-time { padding-top:8px; }
.pod-tli::before { top:10px; }
.pod-tli-doc { margin-left:auto; font-size:11.5px; color:var(--link); white-space:nowrap; font-variant-numeric:tabular-nums; }
.pod-tli-doc:hover { text-decoration:underline; }
.pod-tli-arrow { color:var(--muted); font-size:13px; }
.pod-tli-meta { font-size:12px; color:var(--text-2); margin-top:3px; overflow-wrap:anywhere; }
.pod-tli-foot { font-size:11.5px; color:var(--muted); margin-top:4px; overflow-wrap:anywhere; }
.pod-tli-foot a { color:var(--link); }
.pod-tlg-gap { margin:6px 0 6px 100px; padding-left:18px; font-size:11px; color:var(--muted); font-style:italic; }
.pod-tl-today { position:relative; margin:8px 0 12px; text-align:center; }
.pod-tl-today::before { content:''; position:absolute; left:0; right:0; top:50%; border-top:1px dashed #A16207; }
.pod-tl-today span { position:relative; background:var(--bg-soft); padding:0 10px; font-size:11px; font-weight:700; color:#A16207;
	text-transform:uppercase; letter-spacing:.05em; }
.pod-tl-note { padding:4px 0 10px; }
.pod-detail-btns { display:flex; gap:6px; }
@media (max-width: 600px) { .pod-tlp-stats { grid-template-columns:repeat(2, minmax(0,1fr)); }
	.pod-tlg { grid-template-columns:minmax(0,1fr); gap:4px; } .pod-tlg-date { text-align:left; flex-direction:row; gap:6px; padding-top:0; }
	.pod-tlg-gap { margin-left:0; } .pod-tlp-scroll { padding:12px 10px 4px 14px; } .pod-tli { grid-template-columns:minmax(0,1fr); }
	.pod-tli-time:empty { display:none; } .pod-tli-time { padding-top:0; } }
.pod-kpi, .pod-tile { position:relative; background:var(--bg); border:1px solid var(--border); border-radius:8px;
	box-shadow:var(--shadow); min-width:0; }
.pod-kpi { padding:14px 16px 12px; display:flex; flex-direction:column; gap:6px; }
.pod-kpi.is-click, .pod-half.is-click { cursor:pointer; }
.pod-kpi.is-click:hover, .pod-kpi.is-click:focus-visible { border-color:#9FB3C8; outline:none; }
.pod-kpi.is-click:focus-visible, .pod-half.is-click:focus-visible { box-shadow:0 0 0 2px var(--brand); }
.pod-kpi-top, .pod-tile-head { display:flex; align-items:center; gap:8px; min-width:0; }
.pod-kpi-label, .pod-tile-title { font-size:12px; font-weight:600; color:var(--text-2); display:flex; align-items:center; min-width:0;
	white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-kpi-value { font-size:28px; font-weight:700; letter-spacing:-.02em; line-height:1.15; color:var(--text);
	font-variant-numeric:tabular-nums; }
.pod-dot { display:inline-block; flex:none; width:8px; height:8px; border-radius:50%; background:var(--c); margin-right:7px; }

/* unit breakdown under a number */
.pod-units { display:flex; flex-wrap:wrap; gap:3px 12px; margin-top:6px;
	font-size:11px; color:var(--muted); }
.pod-u { white-space:nowrap; }
.pod-u b { color:var(--text-2); font-weight:600; font-variant-numeric:tabular-nums; }
.pod-u.is-zero b { color:var(--muted); font-weight:500; }
.pod-u.is-click { cursor:pointer; border-radius:3px; }
.pod-u.is-click:hover, .pod-u.is-click:focus-visible { color:var(--link); outline:none; text-decoration:underline; }
.pod-u.is-click:hover b { color:var(--link); }
.pod-units-line { margin-top:2px; font-weight:600; color:var(--text-2); }

/* info (i) with a plain tooltip */
.pod-info { margin-left:auto; flex:none; width:16px; height:16px; border-radius:50%; border:1px solid var(--border);
	color:var(--muted); font:600 10px/14px Georgia, serif; text-align:center; font-style:italic; cursor:help; position:relative; }
.pod-info:hover, .pod-info:focus { color:var(--brand); border-color:var(--brand); outline:none; }
.pod-info::after { content:attr(data-tip); position:absolute; right:-6px; top:calc(100% + 8px); z-index:30; width:max-content; max-width:440px;
	white-space:pre-line; text-align:left; font:400 13px/1.5 var(--font-stack, system-ui, sans-serif); font-style:normal;
	color:#F0F4F8; background:#1A2B3C; border-radius:8px; padding:12px 14px; box-shadow:0 6px 18px rgba(16,24,40,.25);
	opacity:0; visibility:hidden; transition:opacity .12s; pointer-events:none; }
.pod-info:hover::after, .pod-info:focus::after { opacity:1; visibility:visible; }

/* hiring-pipeline board */
.pod-range { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.pod-range-presets { display:flex; gap:6px; flex-wrap:wrap; }
.pod-range-f { display:flex; align-items:center; gap:6px; margin:0; font-size:11px; font-weight:700; color:var(--muted);
	text-transform:uppercase; letter-spacing:.04em; }
.pod-range-f input { height:30px; border:1px solid var(--border); border-radius:6px; padding:0 8px; font-size:12.5px;
	background:var(--bg); color:var(--text); text-transform:none; letter-spacing:0; font-weight:400; }
.pod-range-f input:focus { border-color:var(--brand); outline:none; box-shadow:0 0 0 3px color-mix(in srgb, var(--brand) 16%, transparent); }
.pod-topbar { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; margin-bottom:10px; }
.pod-topbar .pod-presets { margin-bottom:0; }
.pod-topbar-right { display:flex; align-items:center; gap:14px; flex-wrap:wrap; font-size:12px; }
.pod-topbar-right b { color:var(--text); font-variant-numeric:tabular-nums; }
/* wider popups: drilldowns, candidate detail, card guide */
.modal-dialog.pod-modal-wide { max-width:min(1500px, 94vw); width:94vw; }
.pod-board-title { font-size:15px; font-weight:700; color:var(--text); }
.pod-board { display:flex; flex-direction:column; gap:16px; margin-bottom:18px; }
.pod-bgroup { min-width:0; }
.pod-group-title { font-size:11px; font-weight:700; letter-spacing:.07em; text-transform:uppercase; color:var(--muted);
	margin:0 2px 8px; }
.pod-row { display:grid; grid-template-columns:repeat(var(--cols), minmax(0,1fr)); gap:12px; }
.pod-row + .pod-row { margin-top:12px; }
.pod-tile { padding:12px 14px 12px; display:flex; flex-direction:column; gap:6px; }
.pod-halves { display:flex; align-items:stretch; gap:24px; }
.pod-half { flex:1; min-width:0; border-radius:6px; padding:4px 6px; margin:-4px -6px; }
.pod-half.is-click:hover { background:var(--hover); }
.pod-half-label { display:flex; align-items:center; gap:0; font-size:11.5px; font-weight:600; color:var(--text-2);
	white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-half-value { font-size:26px; font-weight:700; letter-spacing:-.02em; line-height:1.2; color:var(--text);
	font-variant-numeric:tabular-nums; display:flex; align-items:baseline; gap:8px; }
.pod-share { font-size:12px; font-weight:600; color:var(--muted); letter-spacing:0; }
.pod-half.is-flag .pod-half-value { color:var(--c); }
.pod-half.is-na .pod-half-value { color:var(--muted); }
.pod-half-hint { font-size:11px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-height:15px; }
.pod-flag { margin-left:8px; flex:none; font-size:10px; font-weight:700; letter-spacing:.03em; text-transform:uppercase; color:var(--c);
	border:1px solid color-mix(in srgb, var(--c) 45%, transparent); border-radius:3px; padding:0 5px; line-height:15px; }
.pod-red { color:#B83232; }
.pod-chips { display:flex; flex-wrap:wrap; gap:6px; }
.pod-history { border-left:2px solid var(--border); margin-left:6px; padding-left:14px; display:flex; flex-direction:column; gap:10px; }
.pod-hist-row { position:relative; font-size:12.5px; color:var(--text); }
.pod-hist-dot { position:absolute; left:-21px; top:4px; width:10px; height:10px; border-radius:50%; background:var(--brand); border:2px solid var(--bg); }
.pod-guide-sec { font-size:11px; font-weight:700; letter-spacing:.07em; text-transform:uppercase; color:var(--muted);
	margin:16px 0 4px; padding-bottom:4px; border-bottom:1px solid var(--border); }
.pod-guide-row { display:grid; grid-template-columns:200px minmax(0,1fr); gap:12px; padding:7px 0; border-bottom:1px solid var(--border-soft);
	font-size:12.5px; color:var(--text-2); }
.pod-guide-row b { color:var(--text); display:flex; align-items:center; }
@media (max-width: 1250px) { .pod-headline { grid-template-columns:repeat(3, minmax(0,1fr)); }
	.pod-headline.is-funnel .pod-kpi:nth-child(3n)::after { display:none; }
	.pod-row { grid-template-columns:repeat(auto-fill, minmax(200px,1fr)); } }
@media (max-width: 600px) { .pod-row { grid-template-columns:minmax(0,1fr); } .pod-tile { grid-column:auto !important; }
	.pod-headline { grid-template-columns:minmax(0,1fr); } .pod-headline.is-funnel .pod-kpi::after { display:none; }
	.pod-guide-row { grid-template-columns:minmax(0,1fr); gap:2px; } .pod-info::after { max-width:240px; } }
.pod-grid-2 { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:14px; }
.pod-panel { background:var(--bg); border:1px solid var(--border); border-radius:10px; margin-bottom:16px; overflow:hidden; min-width:0; box-shadow:var(--shadow); }
.pod-panel-head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;
	padding:11px 14px; border-bottom:1px solid var(--border-soft); }
.pod-panel-title { font-size:14px; font-weight:750; color:var(--text); display:flex; align-items:center; gap:8px; }
.pod-panel-sub { font-size:11.5px; color:var(--muted); }
.pod-panel-tools { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
.pod-panel-body { padding:12px 14px; }
.pod-search { height:28px; border:1px solid var(--border); border-radius:7px; padding:0 9px; font-size:12px; width:220px; background:var(--bg); color:var(--text); }
.pod-bar-row { display:grid; grid-template-columns:130px minmax(0,1fr) 110px; align-items:center; gap:10px; padding:7px 4px; border-radius:8px; }
.pod-bar-row.is-click { cursor:pointer; }
.pod-bar-row.is-click:hover { background:var(--hover); }
.pod-bar-label { font-size:12.5px; font-weight:600; color:var(--text); white-space:nowrap; }
.pod-bar-track { height:14px; background:var(--border-soft); border-radius:0 4px 4px 0; overflow:hidden; }
.pod-bar { height:100%; background:var(--c); border-radius:0 4px 4px 0; }
.pod-bar-val { font-size:12.5px; text-align:right; color:var(--text); white-space:nowrap; }
.pod-dot { display:inline-block; width:9px; height:9px; border-radius:50%; background:var(--c); margin-right:7px; }
.pod-svg { width:100%; height:auto; max-height:280px; display:block; margin:0 auto; }
.pod-svg .pod-grid { stroke:var(--grid); stroke-width:1; }
.pod-svg .pod-axis { fill:var(--muted); font-size:10.5px; }
.pod-svg .pod-tbar { cursor:pointer; }
.pod-svg .pod-tbar:hover path { opacity:.8; }
.pod-tip { display:none; position:fixed; z-index:1100; pointer-events:none; background:var(--bg); color:var(--text); border:1px solid var(--border);
	box-shadow:0 8px 20px rgba(15,23,42,.18); border-radius:8px; padding:6px 10px; font-size:12px; }
.pod-table-scroll { max-height:520px; overflow:auto; }
.pod-table-scroll.pod-short { max-height:360px; }
.pod-dd-scroll { max-height:72vh; overflow:auto; border:1px solid var(--border); border-radius:8px; overscroll-behavior:contain; }
.pod-table { width:100%; border-collapse:collapse; font-size:12.5px; color:var(--text); }
.pod-table th { position:sticky; top:0; z-index:2; background:var(--head); color:#fff; text-align:left; font-weight:600;
	padding:8px 10px; white-space:nowrap; cursor:pointer; user-select:none; font-size:11.5px; }
.pod-table th.is-sorted { background:var(--head-2); }
.pod-sort { opacity:.6; font-size:9px; margin-left:3px; }
.pod-table td { padding:7px 10px; border-bottom:1px solid var(--border-soft); vertical-align:top; }
.pod-table td.nw { white-space:nowrap; }
.pod-table tbody tr:hover td { background:var(--hover); }
.pod-pill { display:inline-block; border:1px solid color-mix(in srgb, var(--c) 45%, transparent); color:color-mix(in srgb, var(--c) 80%, #000);
	background:color-mix(in srgb, var(--c) 10%, transparent); border-radius:20px; padding:1px 8px; font-size:10.5px; font-weight:700; white-space:nowrap; }
:root[data-theme="dark"] .pod-pill { color:color-mix(in srgb, var(--c) 70%, #fff); }
.pod-cand { font-weight:600; cursor:pointer; color:var(--link); }
.pod-idlink { font-weight:600; color:var(--link); white-space:nowrap; font-variant-numeric:tabular-nums; }
.pod-idlink:hover { text-decoration:underline; }
.pod-muted { color:var(--muted); font-size:11px; }
.pod-num { font-weight:700; cursor:pointer; color:var(--link); }
.pod-num.is-red { color:#d03b3b; }
.pod-zero { color:var(--muted); opacity:.6; }
.pod-empty { padding:24px; text-align:center; color:var(--muted); font-size:13px; }
.pod-dd-bar { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px; }
.pod-dd-tools { display:flex; gap:6px; align-items:center; }
.pod-detail-top { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; }
.pod-sec { font-size:11px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.07em; margin:16px 0 6px; }
.pod-journey { display:flex; gap:0; overflow-x:auto; padding:4px 2px; }
.pod-step { flex:1; min-width:110px; position:relative; text-align:center; }
.pod-step::before { content:''; position:absolute; top:13px; left:-50%; width:100%; height:3px; background:var(--border); z-index:0; }
.pod-step:first-child::before { display:none; }
.pod-step.is-done::before { background:#0ca30c; }
.pod-step-dot { position:relative; z-index:1; width:28px; height:28px; margin:0 auto 4px; border-radius:50%; background:var(--bg);
	border:3px solid var(--border); color:#fff; font-size:13px; font-weight:800; line-height:22px; }
.pod-step.is-done .pod-step-dot { background:#0ca30c; border-color:#0ca30c; }
.pod-step.is-bad .pod-step-dot { background:#d03b3b; border-color:#d03b3b; }
.pod-step-label { font-size:11.5px; font-weight:600; color:var(--text-2); }
.pod-profile { display:grid; grid-template-columns:repeat(auto-fill,minmax(190px,1fr)); gap:8px 16px;
	background:var(--bg-soft); border:1px solid var(--border); border-radius:10px; padding:12px 14px; max-height:300px; overflow:auto; }
.pod-pv { font-size:13px; font-weight:600; color:var(--text); overflow-wrap:anywhere; }
.pod-pdfs { display:flex; flex-wrap:wrap; gap:8px; }
.pod-pdf { border:1px solid rgba(42,120,214,.35); background:rgba(42,120,214,.08); color:var(--link); border-radius:8px; padding:5px 10px; font-size:12px; font-weight:600; }
.pod-ivs { display:grid; grid-template-columns:repeat(auto-fill,minmax(200px,1fr)); gap:8px; }
.pod-iv { border:1px solid var(--border); border-left:4px solid #2a78d6; border-radius:8px; padding:8px 10px; background:var(--bg); }
.pod-iv.is-cancelled { border-left-color:var(--muted); opacity:.65; }
.pod-iv-round { font-size:12.5px; font-weight:700; color:var(--text); }
.pod-fb-card { border:1px solid var(--border); border-radius:10px; background:var(--bg); padding:8px 14px; margin-bottom:8px; }
.pod-fb-card[open] { padding-bottom:12px; }
.pod-fb-head { display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; align-items:center; font-size:12.5px; cursor:pointer; }
.pod-fb-card[open] .pod-fb-head { border-bottom:1px solid var(--border-soft); padding-bottom:7px; margin-bottom:6px; }
.pod-fb-sec-title { font-size:11px; font-weight:700; color:var(--link); text-transform:uppercase; letter-spacing:.05em; margin:8px 0 4px; }
.pod-fb-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(200px,1fr)); gap:6px 16px; }
.pod-fb-grid > .is-long { grid-column:1 / -1; }
.pod-fb-val { font-size:12.5px; color:var(--text); font-weight:500; overflow-wrap:anywhere; }
.pod-fb-child th { position:static; cursor:default; }
.pod-st-bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 14px; border-bottom:1px solid var(--border-soft); }
.modal-body .pod-st-bar { padding:0 0 8px; border:0; }
.pod-st-info { flex:1; font-size:11.5px; }
/* search box: bigger, icon, widens + glows on focus, spinner while loading */
.pod-sbox { position:relative; display:flex; align-items:center; margin:0; width:380px; max-width:100%;
	transition:width .25s ease; }
.pod-sbox:focus-within { width:500px; }
.pod-sbox-sm { width:260px; } .pod-sbox-sm:focus-within { width:340px; }
.pod-sbox input { width:100%; height:38px; border:1px solid var(--border); border-radius:8px; background:var(--bg); color:var(--text);
	padding:0 12px 0 38px; font-size:13.5px; outline:none;
	transition:border-color .2s ease, box-shadow .2s ease, background-color .2s ease; }
.pod-sbox input::placeholder { color:var(--muted); }
.pod-sbox input:hover { border-color:#B8C4D0; }
.pod-sbox input:focus { border-color:var(--brand); box-shadow:0 0 0 3px color-mix(in srgb, var(--brand) 16%, transparent); }
.pod-sbox-ic { position:absolute; left:12px; width:16px; height:16px; color:var(--muted); pointer-events:none;
	transition:color .2s ease, transform .2s ease; }
.pod-sbox:focus-within .pod-sbox-ic { color:var(--brand); transform:scale(1.1); }
.pod-sbox-glass { width:16px; height:16px; display:block; transition:opacity .15s ease; }
.pod-sbox-spin { position:absolute; inset:0; border:2px solid color-mix(in srgb, var(--brand) 25%, transparent);
	border-top-color:var(--brand); border-radius:50%; opacity:0; transition:opacity .15s ease; }
.pod-st-loading .pod-sbox-glass { opacity:0; }
.pod-st-loading .pod-sbox-spin { opacity:1; animation:pod-spin .7s linear infinite; }
@keyframes pod-spin { to { transform:rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .pod-sbox, .pod-sbox input, .pod-sbox-ic { transition:none; }
	.pod-st-loading .pod-sbox-spin { animation:none; } }
@media (max-width: 600px) { .pod-sbox, .pod-sbox:focus-within { width:100%; } }
.pod-st-tools { display:flex; gap:6px; }
.pod-st-pager { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; padding:8px 14px;
	border-top:1px solid var(--border-soft); font-size:12px; color:var(--text-2); }
.modal-body .pod-st-pager { padding:8px 0 0; border:0; }
.pod-st-nav { display:flex; align-items:center; gap:4px; }
.pod-st-page { width:72px; height:26px; border:1px solid var(--border); border-radius:6px; padding:0 6px; font-size:12px; background:var(--bg); color:var(--text); }
.pod-st-size select { height:26px; border:1px solid var(--border); border-radius:6px; font-size:12px; background:var(--bg); color:var(--text); margin-left:4px; }
.pod-st-loading .pod-st-body { opacity:.5; pointer-events:none; }
@media (max-width: 1000px) { .pod-grid-2 { grid-template-columns:minmax(0,1fr); } }
@media (max-width: 900px) { .pod-f-btns { margin-left:0; } }
@media (max-width: 600px) { .pod-root { padding:12px 10px 40px; } .pod-search { width:100%; } .pod-ms { max-width:none; width:100%; }
	.pod-f { width:100%; } .pod-bar-row { grid-template-columns:100px minmax(0,1fr) 80px; } }

/* ── every card the same size ──
   The board uses the top row's grid (6 equal columns, same gaps), so a
   single card is exactly as wide as a top-row card and a pair exactly two;
   rows no longer stretch to fill the width. All cards share one height and
   the number sits at the bottom, so numbers line up across a row. */
.pod-row { grid-template-columns:repeat(6, minmax(0,1fr)); column-gap:18px; row-gap:12px; }
/* card size: roomy padding, large numbers, one short grey line under each */
.pod-kpi, .pod-tile { min-height:116px; padding:14px 18px; gap:5px; }
.pod-root .pod-kpi-label, .pod-root .pod-tile-title { font-size:14px; }
.pod-root .pod-half-label { font-size:13px; overflow:visible; }
.pod-half-label .pod-flag { margin-left:6px; padding:0 4px; }
.pod-kpi-value { font-size:28px; line-height:1.15; }
.pod-half-value { font-size:26px; line-height:1.15; }
.pod-kpi-value .pod-share, .pod-half-value .pod-share { font-size:13px; }
.pod-kpi-sub, .pod-half-hint { font-size:12px; color:var(--muted); min-height:16px; line-height:16px;
	white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-half-label { margin-bottom:1px; }
.pod-headline.is-funnel .pod-kpi::after { top:44px; }
.pod-kpi-value { margin-top:auto; }
.pod-tile .pod-halves { margin-top:auto; }
@media (max-width: 1250px) { .pod-row { grid-template-columns:repeat(3, minmax(0,1fr)); } }
@media (max-width: 600px) { .pod-row { grid-template-columns:minmax(0,1fr); } }

/* ── full width on every Frappe version: v15 caps the page body at ~1,260 px
   (v16 already uses the full width), which squeezed the cards ── */
#page-pathways-overall-dashboard .page-body.container,
#page-pathways-overall-dashboard .page-head .container { max-width:none !important; width:100% !important; }
/* columns follow the space the dashboard actually gets (sidebar open, v15's
   narrower page, small laptops), not the screen width: 6 per row when wide,
   3 below ~1,200 px, 1 on a phone. The container is each tab pane (not
   .pod-root), so the fixed-position hover tooltip keeps working. */
.pod-pane { container-type:inline-size; container-name:podpane; }
@container podpane (max-width: 1200px) {
	.pod-headline { grid-template-columns:repeat(3, minmax(0,1fr)); }
	.pod-headline.is-funnel .pod-kpi:nth-child(3n)::after,
	.pod-headline.is-funnel .pod-kpi:has(+ .is-aside)::after { display:none; }
	.pod-row { grid-template-columns:repeat(3, minmax(0,1fr)); }
}
@container podpane (max-width: 560px) {
	.pod-headline, .pod-row { grid-template-columns:minmax(0,1fr); }
	.pod-tile { grid-column:auto !important; }
	.pod-headline.is-funnel .pod-kpi::after { display:none !important; }
}
.pod-kpi-value, .pod-half-value { flex-wrap:wrap; row-gap:2px; }
/* card names and the grey line wrap onto a second line instead of being cut */
.pod-root .pod-kpi-label, .pod-root .pod-tile-title { white-space:normal; overflow:visible; text-overflow:clip; line-height:1.25; }
.pod-kpi-sub, .pod-half-hint { white-space:normal; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }

/* ── whole-page finish ── */
/* the page background reaches the bottom of the screen on short tabs */
.pod-root { min-height:calc(100vh - 60px); }
/* filters: one even grid (one row on a wide screen, wrapping evenly when narrower) */
.pod-filter-row { display:grid; grid-template-columns:repeat(auto-fit, minmax(132px, 1fr)); gap:10px; align-items:end; }
.pod-filter-row .pod-f { min-width:0; width:auto; }
.pod-filter-row .pod-ms { min-width:0; max-width:none; width:100%; }
.pod-filter-row .pod-f input[type=date] { width:100%; min-width:0; }
.pod-filter-row .pod-f-btns { margin-left:0; justify-content:flex-end; flex-direction:row; }
.pod-topbar-right .btn { white-space:nowrap; }
/* tables: one line per row; long text is shortened and shown in full on hover */
.pod-table:not(.pod-fb-child) td { white-space:nowrap; max-width:260px; overflow:hidden; text-overflow:ellipsis; }
.pod-table:not(.pod-fb-child) tbody tr { height:38px; }
/* India map: sized to sit level with the charts beside it */
.pod-india-svg { max-height:250px; }

/* ── card polish: soft corners and shadow, % as a quiet pill ── */
.pod-kpi, .pod-tile { border-radius:12px; border-color:#E1E7EE; box-shadow:0 1px 2px rgba(16,24,40,.05), 0 1px 1px rgba(16,24,40,.03); }
:root[data-theme="dark"] .pod-kpi, :root[data-theme="dark"] .pod-tile { border-color:var(--border); box-shadow:none; }
.pod-root .pod-kpi-label, .pod-root .pod-tile-title { color:var(--text-2); font-weight:600; letter-spacing:.005em; }
.pod-kpi-value, .pod-half-value { font-weight:750; letter-spacing:-.025em; display:flex; align-items:center; gap:8px; }
.pod-kpi-value .pod-share, .pod-half-value .pod-share { display:inline-block; font-size:12px; font-weight:600; letter-spacing:0;
	color:var(--text-2); background:var(--bg-soft); border:1px solid var(--border-soft); border-radius:999px; padding:1px 8px; line-height:18px; }
.pod-half.is-click:hover { background:var(--bg-soft); }

/* ── card finish: one number size everywhere, divider in pair cards,
   section headings with a hairline, quiet zeros ── */
.pod-root .pod-kpi-label, .pod-root .pod-tile-title { color:var(--text); font-weight:600; }
.pod-kpi-value, .pod-half-value { font-size:28px; }
.pod-tile.is-pair .pod-halves { gap:0; }
.pod-tile.is-pair .pod-half { margin:-4px 0; padding:4px 14px 4px 0; border-radius:6px; }
.pod-tile.is-pair .pod-half + .pod-half { border-left:1px solid var(--border-soft); padding-left:18px; border-radius:0 6px 6px 0; }
.pod-group-title { display:flex; align-items:center; gap:10px; margin:6px 2px 10px; }
.pod-group-title::after { content:''; flex:1; height:1px; background:var(--border); }
.pod-count.is-zero { color:var(--muted); font-weight:600; }
.pod-half.is-flag .pod-count.is-zero { color:var(--muted); }
.pod-kpi:focus-visible, .pod-half.is-click:focus-visible { outline:2px solid var(--brand); outline-offset:2px; }

/* ── motion: subtle, quick, and off for anyone who prefers reduced motion ── */
@keyframes pod-rise { from { opacity:0; transform:translateY(10px); } to { opacity:1; transform:none; } }
@keyframes pod-fade { from { opacity:0; } to { opacity:1; } }
@keyframes pod-grow-x { from { transform:scaleX(0); } to { transform:scaleX(1); } }
@keyframes pod-grow-y { from { transform:scaleY(0); } to { transform:scaleY(1); } }
/* cards rise in one after another */
.pod-kpi, .pod-tile { animation:pod-rise .45s cubic-bezier(.2,.7,.2,1) both; animation-delay:calc(var(--i, 0) * 45ms); }
/* clickable cards lift a little on hover */
.pod-kpi, .pod-tile { transition:transform .18s ease, box-shadow .18s ease, border-color .18s ease; }
.pod-kpi.is-click:hover, .pod-tile:has(.pod-half.is-click):hover { transform:translateY(-3px);
	box-shadow:0 10px 22px -12px rgba(16,24,40,.35); border-color:#B8C7D6; }
.pod-half { transition:background-color .15s ease; }
/* bars grow from the left, chart columns rise from the baseline */
.pod-fun-bar, .pod-bar { transform-origin:left center; animation:pod-grow-x .7s cubic-bezier(.2,.7,.2,1) both; }
.pod-svg .pod-tbar path { transform-box:fill-box; transform-origin:bottom; animation:pod-grow-y .6s cubic-bezier(.2,.7,.2,1) both; }
.pod-svg .pod-tbar:nth-child(n+2) path { animation-delay:.05s; }
.pod-svg .pod-tbar:nth-child(n+4) path { animation-delay:.1s; }
.pod-svg .pod-tbar:nth-child(n+6) path { animation-delay:.15s; }
.pod-svg circle { animation:pod-fade .5s ease .3s both; }
.pod-donut-svg, .pod-india-svg, .pod-donut-legend, .pod-tl-kpi { animation:pod-fade .5s ease both; }
/* switching tabs fades the content in */
.pod-pane:not([hidden]) { animation:pod-fade .25s ease both; }
/* popups: unit cards fade in */
.pod-dd-unit { animation:pod-rise .35s cubic-bezier(.2,.7,.2,1) both; }
@media (prefers-reduced-motion: reduce) {
	.pod-root *, .pod-root *::before, .pod-root *::after { animation:none !important; transition:none !important; }
	.pod-kpi.is-click:hover, .pod-tile:hover { transform:none; }
}

/* ── Analytics tab ── */
/* categorical slots (validated, light + dark steps): who a step waits on, and gender */
.pod-root { --an-hr:#2A78D6; --an-unit:#1BAF7A; --an-appr:#EDA100; --an-cand:#6250D6;
	--an-f:#6250D6; --an-m:#1BAF7A; --an-o:#EDA100; --an-down:#B83232; }
:root[data-theme="dark"] .pod-root { --an-hr:#3987E5; --an-unit:#199E70; --an-appr:#C98500; --an-cand:#9085E9;
	--an-f:#9085E9; --an-m:#199E70; --an-o:#C98500; --an-down:#E66767; }
.pod-an { transition:opacity .15s; }
.pod-an.pod-st-loading { opacity:.55; pointer-events:none; }
.pod-an > .pod-tl-chart, .pod-an > .pod-grid-2, .pod-an > .pod-grid-3, .pod-an > .pod-tl-kpis { margin-bottom:12px; }
.pod-an .pod-grid-2, .pod-an .pod-grid-3 { gap:12px; }
.pod-an .pod-group-title { margin:20px 2px 2px; }
.pod-an-head { font-size:12px; color:var(--muted); margin:0 2px 2px; }
.pod-an-lead { font-size:12.5px; color:var(--text-2); margin:0 2px 10px; }
.pod-an-review { background:var(--bg); border:1px solid var(--border); border-radius:8px; margin:4px 0 6px; }
.pod-an-review > summary { cursor:pointer; padding:10px 14px; font-size:13px; font-weight:650; color:var(--text); }
.pod-an-review[open] > summary { border-bottom:1px solid var(--border-soft); }
.pod-an-review .pod-table td { white-space:normal !important; max-width:none !important; vertical-align:middle; }
.pod-an-goto { cursor:pointer; color:var(--link); }
.pod-an-st { display:inline-block; padding:1px 8px; border-radius:999px; font-size:11px; font-weight:600; border:1px solid var(--border); white-space:nowrap; }
.pod-an-st.is-done { color:#2F7D4F; border-color:#B9DCC6; background:#F1F8F3; }
.pod-an-st.is-new { color:#1F5FA6; border-color:#BCD3EE; background:#F1F6FC; }
.pod-an-st.is-data, .pod-an-st.is-review { color:#9A5A12; border-color:#EBD3B2; background:#FCF6EE; }
.pod-an-st.is-free { color:#5B4BA0; border-color:#D5CFEE; background:#F6F4FC; }
.pod-an-tips { margin:4px 0 0; padding-left:18px; font-size:13px; line-height:1.6; color:var(--text); }
.pod-an-up { color:#2F7D4F; font-weight:600; } .pod-an-down { color:#B83232; font-weight:600; }
.pod-an-note { font-size:12px; margin:8px 2px 0; }
.pod-an-words { display:flex; flex-wrap:wrap; gap:6px; }
.pod-an-word { border:1px solid var(--border); border-radius:999px; padding:2px 9px; font-size:12px; color:var(--text-2); background:var(--bg); }
.pod-an-word b { color:var(--text); margin-left:2px; font-variant-numeric:tabular-nums; }
/* Top of the page easier to see (2026-11-25): tabs in a white bar, active tab filled;
   filter labels, date presets and inputs a little larger / darker. */
.pod-tabs { display:inline-flex; gap:4px; padding:4px; margin-bottom:14px; background:var(--bg); border:1px solid var(--border);
	border-radius:10px; box-shadow:var(--shadow); }
.pod-tab { font-size:14px; font-weight:650; color:var(--text-2); padding:8px 20px; border:0; border-radius:7px; margin:0;
	transition:background-color .15s ease, color .15s ease; }
.pod-tab:hover { background:var(--bg-soft); color:var(--text); }
.pod-tab.is-on { background:var(--brand); color:#fff; }
.pod-tab.is-on:hover { background:var(--brand); color:#fff; }
/* Guide tab — documentation layout */
.pod-gd-hero { display:flex; justify-content:space-between; align-items:flex-end; gap:20px; flex-wrap:wrap; background:var(--bg);
	border:1px solid var(--border); border-left:4px solid var(--brand); border-radius:10px; padding:20px 24px; margin-bottom:12px; }
.pod-gd-eyebrow { font-size:11px; font-weight:700; letter-spacing:.08em; text-transform:uppercase; color:var(--brand); }
.pod-gd-hero h2 { font-size:20px; font-weight:700; color:var(--text); margin:4px 0 6px; }
.pod-gd-hero p { font-size:13.5px; color:var(--text-2); margin:0; max-width:760px; line-height:1.55; }
.pod-gd-units { display:flex; flex-wrap:wrap; gap:6px; }
.pod-gd-units span { font-size:12px; font-weight:600; color:var(--text-2); border:1px solid var(--border); background:var(--bg-soft);
	border-radius:6px; padding:3px 10px; }
.pod-gd-steps { list-style:none; display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:0; margin:0 0 16px; padding:0;
	background:var(--bg); border:1px solid var(--border); border-radius:10px; overflow:hidden; }
.pod-gd-steps li { display:flex; align-items:center; gap:12px; padding:14px 18px; border-right:1px solid var(--border-soft); }
.pod-gd-steps li:last-child { border-right:0; }
.pod-gd-steps li > span { flex:none; width:28px; height:28px; border-radius:50%; border:2px solid var(--brand); color:var(--brand);
	font-weight:700; font-size:13px; display:flex; align-items:center; justify-content:center; }
.pod-gd-steps b { display:block; font-size:13.5px; color:var(--text); }
.pod-gd-steps small { display:block; font-size:12px; color:var(--muted); margin-top:2px; }
.pod-gd-body { display:grid; grid-template-columns:200px minmax(0,1fr); gap:18px; align-items:start; }
.pod-gd-nav { position:sticky; top:72px; display:flex; flex-direction:column; gap:2px; background:var(--bg); border:1px solid var(--border);
	border-radius:10px; padding:12px; }
.pod-gd-nav-title { font-size:11px; font-weight:700; letter-spacing:.07em; text-transform:uppercase; color:var(--muted); padding:0 8px 6px; }
.pod-gd-nav a { font-size:13px; color:var(--text-2); padding:6px 8px; border-radius:6px; cursor:pointer; text-decoration:none; }
.pod-gd-nav a:hover { background:var(--bg-soft); color:var(--text); }
.pod-gd-nav .btn { margin-top:10px; }
.pod-gd-main { display:flex; flex-direction:column; gap:12px; }
.pod-gd-sec { background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:18px 22px; scroll-margin-top:72px; }
.pod-gd-head { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; margin-bottom:12px; }
.pod-gd-num { display:inline-block; font-size:11px; font-weight:700; color:var(--muted); font-variant-numeric:tabular-nums; margin-right:8px; }
.pod-gd-head h3 { display:inline; font-size:15.5px; font-weight:700; color:var(--text); margin:0; }
.pod-gd-head p { font-size:13px; color:var(--muted); margin:4px 0 0; }
.pod-gd-go { flex:none; font-size:13px; font-weight:600; color:var(--link); cursor:pointer; text-decoration:none; white-space:nowrap; }
.pod-gd-go:hover { text-decoration:underline; }
.pod-gd-dl { display:grid; grid-template-columns:190px minmax(0,1fr); margin:0; border-top:1px solid var(--border-soft); }
.pod-gd-dl dt, .pod-gd-dl dd { padding:9px 0; border-bottom:1px solid var(--border-soft); margin:0; font-size:13px; line-height:1.55; }
.pod-gd-dl dt { font-weight:650; color:var(--text); padding-right:16px; }
.pod-gd-dl dd { color:var(--text-2); }
.pod-gd-dl dt:nth-last-of-type(1), .pod-gd-dl dd:last-of-type { border-bottom:0; }
.pod-gd-stage-tbl td { white-space:normal !important; max-width:none !important; vertical-align:middle; }
.pod-gd-stage-tbl td:first-child { width:190px; }
@container podpane (max-width: 1100px) { .pod-gd-steps { grid-template-columns:repeat(2, minmax(0,1fr)); }
	.pod-gd-steps li:nth-child(2) { border-right:0; } .pod-gd-steps li:nth-child(-n+2) { border-bottom:1px solid var(--border-soft); } }
@container podpane (max-width: 860px) { .pod-gd-body { grid-template-columns:minmax(0,1fr); } .pod-gd-nav { position:static; } }
@container podpane (max-width: 620px) { .pod-gd-steps { grid-template-columns:minmax(0,1fr); } .pod-gd-steps li { border-right:0; }
	.pod-gd-dl { grid-template-columns:minmax(0,1fr); } .pod-gd-dl dt { border-bottom:0; padding-bottom:0; } }
.pod-f label { font-size:11.5px; color:var(--text-2); }
.pod-preset { font-size:12.5px; padding:4px 13px; color:var(--text); border-color:#C9D3DE; }
.pod-topbar-right { font-size:12.5px; color:var(--text-2); }
.pod-f input[type=date], .pod-ms-box { border-color:#C9D3DE; }
.pod-f input[type=date] { font-size:13px; }
:root[data-theme="dark"] .pod-preset, :root[data-theme="dark"] .pod-f input[type=date], :root[data-theme="dark"] .pod-ms-box { border-color:var(--border); }
@media (prefers-reduced-motion: reduce) { .pod-tab { transition:none; } }
.pod-an-bars .pod-bar-row { grid-template-columns:minmax(110px, 36%) minmax(0,1fr) auto; padding:5px 4px; }
.pod-an-bars .pod-bar-label { overflow:hidden; text-overflow:ellipsis; }
.pod-an-bars .pod-bar-val { font-variant-numeric:tabular-nums; }
.pod-an-bars .pod-bar-val .pod-muted { font-size:11.5px; }
.pod-an .pod-bar-row:focus-visible, .pod-an-cell:focus-visible, .pod-an-num:focus-visible { outline:2px solid var(--brand); outline-offset:-2px; }
/* conversion / time tables: the number, then its small % */
.pod-an-conv td b { font-variant-numeric:tabular-nums; }
.pod-an-conv td small { margin-left:6px; font-size:11px; opacity:.85; }
.pod-an-conv tr.is-total td { font-weight:600; border-bottom:2px solid var(--border); }
.pod-an-cell.is-click { cursor:pointer; }
.pod-an-cell.is-click:hover { box-shadow:inset 0 0 0 2px var(--brand); }
.pod-an-ramp { display:flex; flex-wrap:wrap; align-items:center; gap:4px 6px; margin-top:8px; }
.pod-an-ramp i { display:inline-block; width:14px; height:10px; border-radius:2px; border:1px solid var(--border-soft); }
.pod-an-heat th, .pod-an-heat td { text-align:center; }
.pod-an-heat th:first-child, .pod-an-heat td:first-child { text-align:left; }
.pod-an-hcell { font-size:11.5px; min-width:46px; font-variant-numeric:tabular-nums; }
.pod-an-num { color:var(--link); cursor:pointer; font-weight:600; font-variant-numeric:tabular-nums; }
.pod-an-num:hover { text-decoration:underline; color:var(--link); }
.pod-an-inbar { display:inline-block; width:56px; height:6px; margin-right:8px; vertical-align:middle; overflow:hidden;
	background:var(--border-soft); border-radius:0 3px 3px 0; }
.pod-an-inbar i { display:block; height:100%; background:var(--pipe-open); border-radius:0 3px 3px 0; }
.pod-an-inbar.is-low i { background:#B7651B; }
.pod-an-down { color:var(--an-down); }
/* one 100% bar split into parts (2px surface gaps) */
.pod-an-stack { display:flex; gap:2px; height:16px; min-width:0; overflow:hidden; border-radius:0 4px 4px 0; }
.pod-an-stack.is-empty { background:var(--border-soft); }
.pod-an-stack span { display:block; min-width:2px; }
.pod-an-grow { display:grid; grid-template-columns:130px minmax(0,1fr) 92px; align-items:center; gap:10px; padding:6px 2px; }
.pod-an-glabel { font-size:12.5px; font-weight:600; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-an-gval { font-size:12.5px; text-align:right; white-space:nowrap; font-variant-numeric:tabular-nums; }
.pod-an-ownlist { display:grid; gap:7px; margin-top:14px; }
.pod-an-ownlist div { display:grid; grid-template-columns:12px minmax(0,1fr) auto minmax(110px, auto); gap:8px; align-items:center; font-size:12.5px; }
.pod-an-ownlist i { width:10px; height:10px; border-radius:2px; }
.pod-an-ownlist .pod-muted { text-align:right; font-size:11.5px; }
.pod-an-tools { margin-bottom:8px; }
.pod-an-tools input { width:min(340px, 100%); height:30px; border:1px solid var(--border); border-radius:8px; padding:0 10px;
	font-size:12.5px; background:var(--bg); color:var(--text); }
.pod-an-toggle { display:flex; align-items:center; gap:6px; margin:0; font-size:12px; font-weight:600; color:var(--text-2); cursor:pointer; }
@media (max-width: 600px) {
	.pod-an-grow { grid-template-columns:90px minmax(0,1fr); }
	.pod-an-gval { grid-column:1 / -1; text-align:left; }
	.pod-an-bars .pod-bar-row { grid-template-columns:minmax(80px, 40%) minmax(0,1fr); }
	.pod-an-bars .pod-bar-val { grid-column:1 / -1; text-align:left; }
}
/* Top row = 5 cards (2026-11-24); the picked card filters the board below. */
.pod-headline.is-five { grid-template-columns:repeat(5, minmax(0,1fr)); }
.pod-headline.is-six { grid-template-columns:repeat(6, minmax(0,1fr)); }
.pod-tl-cards { margin-bottom:14px; }
.pod-headline.is-six .pod-kpi.is-on { border-color:var(--c); box-shadow:inset 0 3px 0 var(--c); }
.pod-headline.is-five .pod-kpi.is-on { border-color:var(--c); box-shadow:inset 0 3px 0 var(--c); }
.pod-view-bar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; padding:10px 14px; background:var(--bg);
	border:1px solid var(--border); border-radius:8px; }
.pod-view-title { font-size:14px; font-weight:650; color:var(--text); }
.pod-view-n { font-size:13px; color:var(--text-2); font-variant-numeric:tabular-nums; margin-right:auto; }
.pod-view-hint { margin:2px 2px 0; font-size:12.5px; color:var(--muted); }
/* Top cards — report style (2026-11-25): flat, bordered, small caps label, large tabular number. */
.pod-root .pod-headline.is-five, .pod-root .pod-headline.is-six { gap:14px; }
.pod-root .pod-headline.is-five .pod-kpi, .pod-root .pod-headline.is-six .pod-kpi {
	min-height:132px; padding:18px 20px 16px; gap:0; border-radius:10px; border:1px solid #DCE3EB; background:var(--bg);
	box-shadow:0 1px 2px rgba(16,24,40,.04); transition:border-color .15s ease, box-shadow .15s ease, transform .15s ease; }
.pod-root .pod-headline.is-five .pod-kpi.is-click:hover, .pod-root .pod-headline.is-six .pod-kpi.is-click:hover {
	border-color:#A9BBCD; box-shadow:0 6px 16px rgba(16,24,40,.07); transform:translateY(-1px); }
.pod-root .pod-headline.is-five .pod-kpi-label, .pod-root .pod-headline.is-six .pod-kpi-label {
	font-size:11.5px; font-weight:700; letter-spacing:.07em; text-transform:uppercase; color:var(--text-2); }
.pod-root .pod-headline.is-five .pod-kpi-label .pod-dot, .pod-root .pod-headline.is-six .pod-kpi-label .pod-dot { width:7px; height:7px; margin-right:7px; }
.pod-root .pod-headline.is-five .pod-kpi-value, .pod-root .pod-headline.is-six .pod-kpi-value {
	margin-top:auto; padding-top:14px; font-size:34px; font-weight:700; line-height:1.05; letter-spacing:-.02em;
	font-variant-numeric:tabular-nums; color:#14273A; align-items:baseline; gap:10px; }
.pod-root .pod-headline.is-five .pod-kpi-value .pod-share, .pod-root .pod-headline.is-six .pod-kpi-value .pod-share {
	font-size:12px; font-weight:600; letter-spacing:0; color:var(--text-2); background:var(--bg-soft); border:1px solid var(--border);
	border-radius:4px; padding:1px 7px; transform:translateY(-4px); }
.pod-root .pod-headline.is-five .pod-kpi-sub, .pod-root .pod-headline.is-six .pod-kpi-sub {
	margin-top:8px; padding-top:8px; border-top:1px solid var(--border-soft); font-size:12px; color:var(--muted); }
.pod-root .pod-headline.is-five .pod-kpi.is-on, .pod-root .pod-headline.is-six .pod-kpi.is-on {
	border-color:var(--c); box-shadow:0 0 0 1px var(--c); background:color-mix(in srgb, var(--c) 4%, var(--bg)); transform:none; }
:root[data-theme="dark"] .pod-root .pod-headline.is-five .pod-kpi, :root[data-theme="dark"] .pod-root .pod-headline.is-six .pod-kpi { border-color:var(--border); }
:root[data-theme="dark"] .pod-root .pod-headline.is-five .pod-kpi-value, :root[data-theme="dark"] .pod-root .pod-headline.is-six .pod-kpi-value { color:var(--text); }
@media (prefers-reduced-motion: reduce) { .pod-root .pod-headline .pod-kpi { transition:none; transform:none !important; } }
/* Reject view: step cards + step × unit table. */
.pod-rej-grid { display:grid; grid-template-columns:repeat(var(--cols, 5), minmax(0,1fr)); gap:12px; }
.pod-rej { min-height:108px; }
.pod-rej.is-click { cursor:pointer; }
.pod-rej.is-click:hover, .pod-rej.is-click:focus-visible { border-color:#9FB3C8; outline:none; }
.pod-rej.is-empty .pod-half-value, .pod-rej.is-empty .pod-tile-title { color:var(--muted); }
.pod-rej .pod-tile-head { min-height:36px; align-items:flex-start; }
.pod-rej .pod-tile-head .pod-tile-title { line-height:18px; }
.pod-rej .pod-half-value { margin-top:2px; }
.pod-rej .pod-half-hint { line-height:16px; min-height:16px; white-space:normal; }
.pod-rej-step { display:inline-flex; align-items:center; justify-content:center; min-width:24px; height:20px; padding:0 5px;
	margin-right:8px; border-radius:4px; background:var(--bg-soft); border:1px solid var(--border); color:var(--muted);
	font-size:11px; font-weight:600; font-variant-numeric:tabular-nums; }
.pod-rej-table-wrap { background:var(--bg); border:1px solid var(--border); border-radius:8px; overflow:auto; }
.pod-rej-table th.is-num, .pod-rej-table td.is-num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
.pod-rej-table td { vertical-align:middle; padding:8px 12px; }
.pod-rej-table th { padding:9px 12px; }
.pod-rej-table tr.is-zero-row td { color:var(--muted); }
.pod-rej-table tfoot td { font-weight:700; background:var(--bg-soft); border-top:1px solid var(--border); border-bottom:0; }
.pod-rej-table .pod-num { color:var(--link); }
.pod-src-table td { vertical-align:top; white-space:normal !important; max-width:none !important; overflow:visible !important;
	text-overflow:clip !important; }
.pod-src-table td.nw { white-space:nowrap !important; }
.pod-src-table td.pod-src-card { min-width:220px; background:var(--bg-soft); border-right:1px solid var(--border-soft); }
.pod-src-table td.pod-src-card .pod-muted { font-size:12px; margin:2px 0 0 32px; }
.pod-src-table code { font-size:11.5px; color:var(--text-2); background:var(--bg-soft); padding:1px 5px; border-radius:4px; }
.pod-src-chip { display:inline-block; margin:0 6px 4px 0; padding:2px 8px; border:1px solid var(--border); border-radius:999px;
	font-size:12px; color:var(--text-2); background:var(--bg); white-space:nowrap; }
.pod-src-chip b { color:var(--text); font-variant-numeric:tabular-nums; margin-left:2px; }
.pod-src-chip.is-zero { color:var(--muted); border-style:dashed; }
/* Ask AI side panel */
.pod-ai { position:fixed; top:64px; right:16px; bottom:16px; width:min(500px, calc(100vw - 32px)); z-index:1030;
	display:flex; flex-direction:column; background:var(--bg); border:1px solid var(--border); border-radius:10px;
	box-shadow:0 8px 28px rgba(16,24,40,.16); }
.pod-ai[hidden] { display:none; }
.pod-ai-head { display:flex; align-items:flex-start; gap:8px; padding:12px 14px; border-bottom:1px solid var(--border-soft); }
.pod-ai-head > div { flex:1; min-width:0; }
.pod-ai-title { font-size:15px; font-weight:700; color:var(--text); }
.pod-ai-sub { font-size:11.5px; color:var(--muted); line-height:15px; margin-top:2px; }
.pod-ai-log { flex:1; overflow-y:auto; padding:14px; display:flex; flex-direction:column; gap:10px; background:var(--bg-soft); }
.pod-ai-msg { max-width:92%; padding:9px 12px; border-radius:10px; font-size:13px; line-height:1.5; color:var(--text);
	overflow-wrap:anywhere; }
.pod-ai-msg.is-user { align-self:flex-end; background:var(--head); color:#fff; white-space:pre-wrap; }
.pod-ai-msg.is-ai { align-self:flex-start; background:var(--bg); border:1px solid var(--border); }
.pod-ai-msg.is-error { border-color:#E8B4B4; color:#8A2C2C; }
.pod-ai-msg.is-pending { color:var(--muted); }
.pod-ai-msg p { margin:0 0 6px; } .pod-ai-msg p:last-child { margin-bottom:0; }
.pod-ai-msg ul, .pod-ai-msg ol { margin:0 0 6px; padding-left:18px; }
.pod-ai-msg.has-table { max-width:100%; width:100%; }
.pod-ai-tbl { overflow-x:auto; margin:6px 0; }
.pod-ai-msg table { border-collapse:collapse; margin:0; font-size:12px; width:auto; min-width:100%; font-variant-numeric:tabular-nums; }
.pod-ai-msg th, .pod-ai-msg td { border:1px solid var(--border); padding:4px 8px; text-align:left; white-space:nowrap;
	overflow-wrap:normal; word-break:normal; }
.pod-ai-msg td.is-num, .pod-ai-msg th:not(:first-child) { text-align:right; }
.pod-ai-msg th { background:var(--bg-soft); font-weight:600; }
.pod-ai-used { margin-top:6px; padding-top:6px; border-top:1px dashed var(--border); font-size:11px; color:var(--muted); }
.pod-ai-empty p { font-size:12.5px; color:var(--text-2); margin:0 0 10px; }
.pod-ai-chips { display:flex; flex-wrap:wrap; gap:6px; }
.pod-ai-chip { border:1px solid var(--border); background:var(--bg); color:var(--text-2); border-radius:999px; padding:4px 10px;
	font-size:12px; cursor:pointer; text-align:left; }
.pod-ai-chip:hover { border-color:#9FB3C8; color:var(--text); }
.pod-ai-input { display:flex; gap:8px; align-items:flex-end; padding:10px 12px; border-top:1px solid var(--border-soft); }
.pod-ai-input textarea { flex:1; resize:none; border:1px solid var(--border); border-radius:8px; padding:7px 10px; font-size:13px;
	background:var(--bg); color:var(--text); outline:none; max-height:120px; }
.pod-ai-input textarea:focus { border-color:var(--brand); }
.pod-ai-dots { display:inline-flex; gap:3px; vertical-align:middle; }
.pod-ai-dots i { width:5px; height:5px; border-radius:50%; background:var(--muted); animation:pod-ai-dot 1s infinite ease-in-out; }
.pod-ai-dots i:nth-child(2) { animation-delay:.15s; } .pod-ai-dots i:nth-child(3) { animation-delay:.3s; }
@keyframes pod-ai-dot { 0%, 80%, 100% { opacity:.25; } 40% { opacity:1; } }
@media (prefers-reduced-motion: reduce) { .pod-ai-dots i { animation:none; opacity:.6; } }
.pod-src-chip.is-zero b { color:var(--muted); }
@container podpane (max-width: 1200px) { .pod-headline.is-five, .pod-headline.is-six { grid-template-columns:repeat(3, minmax(0,1fr)); }
	.pod-rej-grid { grid-template-columns:repeat(3, minmax(0,1fr)) !important; } }
@container podpane (max-width: 560px) { .pod-headline.is-five, .pod-headline.is-six, .pod-rej-grid { grid-template-columns:minmax(0,1fr) !important; } }
/* Top row (2026-11-26): 7 cards — Total, New, Select, Reject, In Process, Offer Process, Joined. */
.pod-headline.is-six.is-seven { grid-template-columns:repeat(7, minmax(0,1fr)); }
.pod-root .pod-headline.is-six.is-seven { gap:12px; }
.pod-root .pod-headline.is-six.is-seven .pod-kpi { padding:16px 14px 14px; }
.pod-root .pod-headline.is-six.is-seven .pod-kpi-label { font-size:10.5px; letter-spacing:.015em; }
.pod-root .pod-headline.is-six.is-seven .pod-kpi-label .pod-dot { margin-right:5px; }
.pod-root .pod-headline.is-six.is-seven .pod-kpi-value { font-size:28px; gap:6px; flex-wrap:nowrap; }
.pod-root .pod-headline.is-six.is-seven .pod-kpi-value .pod-share { font-size:11px; padding:1px 5px; }
.pod-root .pod-headline.is-six.is-seven .pod-kpi-sub { font-size:11.5px; }
@container podpane (max-width: 1200px) { .pod-headline.is-six.is-seven { grid-template-columns:repeat(4, minmax(0,1fr)); } }
@container podpane (max-width: 900px) { .pod-headline.is-six.is-seven { grid-template-columns:repeat(2, minmax(0,1fr)); } }
@container podpane (max-width: 560px) { .pod-headline.is-six.is-seven { grid-template-columns:minmax(0,1fr); } }
/* Headcount tab (2026-11-26): own filter bar, six cards, plan-vs-joined bars, biggest gaps, unit / department table. */
.pod-hc-filters { background:var(--bg); border:1px solid var(--border); border-radius:10px; padding:12px 16px 14px; margin-bottom:16px; box-shadow:var(--shadow); }
.pod-hc-filters .pod-filter-row { grid-template-columns:150px minmax(180px, 1fr) minmax(220px, 1.4fr) auto; }
.pod-hc-title { font-size:15px; font-weight:700; color:var(--text); display:flex; align-items:baseline; gap:10px; flex-wrap:wrap; }
.pod-hc-title .pod-muted { font-size:12.5px; font-weight:500; font-variant-numeric:tabular-nums; }
.pod-hc-fy { height:32px; border:1px solid var(--border); border-radius:8px; padding:0 8px; font-size:12.5px; background:var(--bg); color:var(--text); width:100%; }
.pod-hc-cards { margin-bottom:16px; }
.pod-hc-grid { display:grid; grid-template-columns:minmax(0, 1.5fr) minmax(0, 1fr); gap:16px; }
.pod-hc-grid .pod-panel { margin-bottom:16px; }
.pod-hc-legend { display:flex; gap:14px; font-size:12px; color:var(--text-2); }
.pod-hc-legend span { display:inline-flex; align-items:center; gap:6px; }
.pod-hc-sw { width:12px; height:12px; border-radius:3px; display:inline-block; }
.pod-hc-sw.is-plan, .pod-hc-planbar { background:#C9DDF7; }
.pod-hc-sw.is-join, .pod-hc-joinbar { background:#256ABF; }
.pod-hc-chart { padding:10px 16px 14px; }
.pod-hc-bar { display:grid; grid-template-columns:minmax(120px, 30%) minmax(0, 1fr) 150px; gap:12px; align-items:center; padding:7px 6px; border-radius:6px; }
.pod-hc-bar.is-click { cursor:pointer; }
.pod-hc-bar.is-click:hover { background:var(--hover); }
.pod-hc-bar-label { font-size:13px; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-hc-track { position:relative; height:18px; }
.pod-hc-planbar { position:absolute; left:0; top:0; height:18px; border-radius:0 4px 4px 0; }
.pod-hc-joinbar { position:absolute; left:0; top:5px; height:8px; border-radius:0 4px 4px 0; box-shadow:0 0 0 2px var(--bg); }
.pod-hc-bar-val { font-size:12.5px; text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
.pod-hc-pct { display:inline-block; min-width:44px; margin-left:4px; padding:1px 6px; border:1px solid var(--border); border-radius:4px; font-size:11.5px; font-weight:600; color:var(--text-2); text-align:center; }
.pod-hc-pct.is-over { color:#B83232; border-color:color-mix(in srgb, #B83232 40%, transparent); }
.pod-hc-gaps { padding:6px 10px 10px; }
.pod-hc-gap { display:grid; grid-template-columns:auto minmax(0, 1fr) auto; gap:12px; align-items:center; padding:9px 8px; border-bottom:1px solid var(--border-soft); cursor:pointer; border-radius:6px; }
.pod-hc-gap:last-of-type { border-bottom:0; }
.pod-hc-gap:hover { background:var(--hover); }
.pod-hc-gap-name { min-width:0; display:flex; flex-direction:column; }
.pod-hc-gap-name b { font-size:13px; color:var(--text); font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-hc-gap-name small { font-size:11.5px; color:var(--muted); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pod-hc-gap-n { font-size:20px; font-weight:700; color:#B7651B; font-variant-numeric:tabular-nums; text-align:right; line-height:1; }
.pod-hc-gap-n small { display:block; font-size:10.5px; font-weight:600; color:var(--muted); text-transform:uppercase; letter-spacing:.05em; margin-top:3px; }
.pod-hc-more { padding:8px; font-size:12px; }
.pod-hc-tools { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.pod-hc-seg { display:inline-flex; border:1px solid var(--border); border-radius:8px; overflow:hidden; }
.pod-hc-seg button { border:0; background:var(--bg); color:var(--text-2); font-size:12px; font-weight:600; padding:5px 11px; cursor:pointer; }
.pod-hc-seg button + button { border-left:1px solid var(--border); }
.pod-hc-seg button.is-on { background:var(--head); color:#fff; }
.pod-hc-table-wrap { overflow-x:auto; }
.pod-hc-table td, .pod-hc-table th { white-space:nowrap; }
.pod-hc-table td:first-child { max-width:none; }
.pod-hc-table th.is-num, .pod-hc-table td.is-num { width:104px; text-align:right; }
.pod-hc-unit td { background:var(--bg-soft); border-top:1px solid var(--border); font-size:13.5px; cursor:pointer; }
.pod-hc-dept td:first-child { padding-left:38px; color:var(--text); }
.pod-hc-dept.is-flash td { background:color-mix(in srgb, #B7651B 12%, var(--bg)); transition:background .3s ease; }
.pod-hc-none td { color:var(--muted); font-size:12.5px; }
.pod-hc-rem { font-size:11.5px; }
.pod-hc-dname { color:var(--text); }
.pod-hc-guide { background:var(--bg); border:1px solid var(--border); border-left:3px solid #2C5F8A; border-radius:10px; margin-bottom:16px; box-shadow:var(--shadow); }
.pod-hc-guide-head { display:flex; align-items:center; gap:12px; flex-wrap:wrap; padding:11px 16px; }
.pod-hc-guide-title { font-size:14px; font-weight:700; color:var(--text); }
.pod-hc-guide-sum { font-size:12.5px; margin-right:auto; }
.pod-hc-guide-body { display:grid; grid-template-columns:repeat(4, minmax(0,1fr)); gap:18px; padding:4px 16px 12px; border-top:1px solid var(--border-soft); padding-top:14px; }
.pod-hc-guide-foot { padding:9px 16px 12px; font-size:12px; color:var(--muted); border-top:1px solid var(--border-soft); }
.pod-hc-guide.is-closed .pod-hc-guide-body, .pod-hc-guide.is-closed .pod-hc-guide-foot { display:none; }
.pod-hc-step { display:flex; gap:10px; align-items:flex-start; min-width:0; }
.pod-hc-step-n { flex:none; width:22px; height:22px; border-radius:50%; background:var(--head); color:#fff; font-size:12px; font-weight:700; display:grid; place-items:center; }
.pod-hc-step b { font-size:13px; color:var(--text); }
.pod-hc-step p { margin:3px 0 0; font-size:12.5px; line-height:1.5; color:var(--text-2); }
.pod-hc-tags { list-style:none; margin:5px 0 0; padding:0; display:grid; gap:5px; font-size:12px; color:var(--text-2); }
.pod-hc-tags .pod-pill { margin-right:7px; }
@container podpane (max-width: 1100px) { .pod-hc-guide-body { grid-template-columns:repeat(2, minmax(0,1fr)); } }
@container podpane (max-width: 560px) { .pod-hc-guide-body { grid-template-columns:minmax(0,1fr); } }
.pod-hc-table td .pod-hc-roles { margin-top:3px; max-width:680px; font-size:11.5px; line-height:1.45; color:var(--muted); white-space:normal; }
.pod-hc-caret { display:inline-block; width:14px; margin-right:6px; color:var(--muted); font-weight:700; transition:transform .15s ease; }
.pod-hc-caret.is-open { transform:rotate(90deg); }
.pod-hc-cnt { margin-left:8px; font-weight:400; font-size:12px; }
.pod-hc-link { margin-left:12px; font-size:12px; font-weight:600; color:#2C5F8A; cursor:pointer; }
.pod-hc-link:hover { text-decoration:underline; }
.pod-hc-plan { font-weight:600; color:var(--text); }
/* Applicants by department (first panel of the Headcount tab) */
#pod-hc-apps-panel { margin:0 0 16px; }
.pod-hc-apps-sub { margin-top:3px; font-size:11.5px; color:var(--muted); }
#pod-hc-apps-panel .pod-panel-title .pod-info { margin-left:0; }
.pod-hc-sum { display:flex; flex-wrap:wrap; border-bottom:1px solid var(--border-soft); background:var(--bg-soft); }
.pod-hc-sum-i { flex:1 1 140px; display:flex; flex-direction:column; gap:3px; padding:10px 16px; border-right:1px solid var(--border-soft); min-width:0; cursor:default; }
.pod-hc-sum-i:last-child { border-right:0; }
.pod-hc-sum-i span { font-size:10.5px; font-weight:600; letter-spacing:.05em; text-transform:uppercase; color:var(--muted); white-space:nowrap; }
.pod-hc-sum-i b { font-size:19px; font-weight:700; color:var(--text); font-variant-numeric:tabular-nums; line-height:1.1; }
.pod-hc-sum-i.is-pend b { color:#B7651B; }
.pod-hc-apps th.pod-hc-offcol, .pod-hc-apps td.pod-hc-offcol { border-left:1px solid var(--border); }
.pod-hc-apps thead th.pod-hc-offcol { border-left-color:rgba(255,255,255,.22); }
.pod-hc-apps { table-layout:fixed; min-width:1200px; font-variant-numeric:tabular-nums; }
.pod-hc-apps col.pod-hc-c-name { width:17%; }
.pod-hc-apps col.pod-hc-c-roles { width:19%; }
.pod-hc-apps td.pod-hc-rolecell { white-space:normal; font-size:11.5px; line-height:1.4; color:var(--text-2); }
.pod-hc-apps .pod-hc-unit td.pod-hc-rolecell { color:var(--muted); font-size:11.5px; }
.pod-hc-more-roles { color:var(--link); white-space:nowrap; cursor:help; }
.pod-hc-apps .pod-hc-cnt { white-space:nowrap; }
.pod-hc-apps td:first-child, .pod-hc-apps .pod-hc-dname { white-space:normal; }
.pod-hc-planlink { color:var(--text); font-weight:600; cursor:pointer; text-decoration:underline dotted var(--muted); text-underline-offset:3px; }
.pod-hc-planlink:hover { color:var(--link); text-decoration:underline solid; }
.pod-hc-planlink.is-zero { color:var(--muted); font-weight:400; }
.pod-hc-planlink.is-new { color:var(--link); font-weight:600; text-decoration:none; font-size:12px; }
.pod-hc-apps th { cursor:default; }
.pod-hc-apps th.is-num { width:auto; white-space:normal; line-height:1.25; vertical-align:bottom; padding:7px 10px 8px; }
.pod-hc-apps thead tr.pod-hc-grp th { position:static; background:var(--head-2); font-size:10.5px; font-weight:600; letter-spacing:.06em;
	text-transform:uppercase; text-align:center; padding:6px 10px; border-bottom:1px solid rgba(255,255,255,.16); }
.pod-hc-apps thead tr.pod-hc-grp th.pod-hc-th-name { background:var(--head); text-align:left; vertical-align:bottom; font-size:11.5px;
	letter-spacing:0; text-transform:none; padding:8px 12px; }
.pod-hc-apps thead tr + tr th { position:static; }
.pod-hc-apps th.pod-hc-apptot, .pod-hc-apps td.pod-hc-apptot { border-right:1px solid var(--border); }
.pod-hc-apps thead th.pod-hc-apptot { border-right-color:rgba(255,255,255,.22); }
.pod-hc-apps thead th.pod-hc-pendcell, .pod-hc-apps thead tr.pod-hc-grp th + th { border-left:1px solid rgba(255,255,255,.22); }
.pod-hc-apps td.pod-hc-pendcell { border-left:1px solid var(--border); background:color-mix(in srgb, #B7651B 4%, transparent); }
.pod-hc-apps th.pod-hc-pendcell small { display:block; font-weight:400; opacity:.75; font-size:10.5px; }
.pod-hc-apps td { padding:8px 10px; vertical-align:middle; }
.pod-hc-apps td.pod-hc-apptot .pod-num { font-weight:700; }
.pod-hc-apps .pod-hc-unit td { font-size:13px; }
.pod-hc-apps .pod-hc-dept td:first-child { padding-left:36px; }
.pod-hc-apps td.pod-hc-note { color:var(--muted); font-size:11.5px; font-style:italic; text-align:center; border-right:1px solid var(--border-soft); }
.pod-hc-apps tfoot td { background:var(--bg-soft); border-top:2px solid var(--border); border-bottom:0; padding:10px; }
.pod-hc-pend { color:#B7651B; }
.pod-hc-done { color:#2F7D4F; font-weight:600; }
.pod-hc-table tfoot td { font-weight:700; }
/* Voice commands (2026-12-01): mic button at the right of the tab bar + a status line under it */
.pod-tabbar { display:flex; align-items:flex-start; gap:12px; flex-wrap:wrap; }
.pod-tabbar .pod-tabs { margin-bottom:14px; }
.pod-voice-tools { display:inline-flex; align-items:center; gap:4px; padding:4px; background:var(--bg); border:1px solid var(--border);
	border-radius:10px; box-shadow:var(--shadow); }
.pod-voice-btn { display:inline-flex; align-items:center; gap:7px; border:0; border-radius:7px; padding:8px 16px; background:none;
	font-size:14px; font-weight:650; color:var(--text-2); cursor:pointer; transition:background-color .15s ease, color .15s ease; }
.pod-voice-btn:hover { background:var(--bg-soft); color:var(--text); }
.pod-voice-btn.is-on { background:#B83232; color:#fff; }
.pod-voice-btn.is-on svg { animation:pod-voice-pulse 1.1s ease-in-out infinite; }
.pod-voice-btn.is-off { opacity:.55; }
.pod-voice-help { width:28px; height:28px; border:1px solid var(--border); border-radius:50%; background:var(--bg); color:var(--muted);
	font-size:13px; font-weight:700; cursor:pointer; margin-right:4px; }
.pod-voice-help:hover { color:var(--text); background:var(--bg-soft); }
.pod-voice-bubble { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:-6px 0 14px; padding:9px 14px; font-size:13px;
	color:var(--text); background:var(--bg); border:1px solid var(--border); border-left:3px solid #2C5F8A; border-radius:8px; box-shadow:var(--shadow); }
.pod-voice-bubble.is-ok { border-left-color:#2F7D4F; }
.pod-voice-bubble.is-warn { border-left-color:#B7651B; }
.pod-voice-bubble[hidden] { display:none; }
.pod-voice-heard { font-weight:600; }
.pod-voice-bar { display:grid; grid-template-columns:minmax(160px, auto) 70px minmax(200px, 1fr) auto auto; align-items:center; gap:10px;
	margin:-6px 0 14px; padding:8px 10px 8px 14px; background:var(--bg); border:1px solid var(--border); border-left:3px solid #B83232;
	border-radius:8px; box-shadow:var(--shadow); }
.pod-voice-bar[hidden] { display:none; }
.pod-voice-bar[data-state="type"], .pod-voice-bar[data-state="idle"] { border-left-color:#2C5F8A; }
.pod-voice-bar[data-state="warn"] { border-left-color:#B7651B; }
.pod-voice-state { display:flex; align-items:center; gap:8px; font-size:12.5px; color:var(--text-2); min-width:0; }
.pod-voice-bar[data-state="warn"] .pod-voice-state { color:#9A5414; }
.pod-voice-meterbox { height:6px; border-radius:3px; background:var(--bg-soft); border:1px solid var(--border-soft); overflow:hidden; }
.pod-voice-meterbox i { display:block; height:100%; width:0; background:#2F7D4F; transition:width .08s linear; }
.pod-voice-bar input { height:34px; border:1px solid var(--border); border-radius:8px; padding:0 12px; font-size:14px; color:var(--text);
	background:var(--bg); min-width:0; }
.pod-voice-bar input:focus { outline:none; border-color:#2C5F8A; box-shadow:0 0 0 3px color-mix(in srgb, #2C5F8A 18%, transparent); }
@container podpane (max-width: 760px) { .pod-voice-bar { grid-template-columns:minmax(0,1fr) auto auto; }
	.pod-voice-state { grid-column:1 / -1; } .pod-voice-meterbox { display:none; } }
@media (max-width: 760px) { .pod-voice-bar { grid-template-columns:minmax(0,1fr) auto auto; }
	.pod-voice-state { grid-column:1 / -1; } .pod-voice-meterbox { display:none; } }
.pod-voice-ok { color:#2F7D4F; font-weight:700; }
.pod-voice-dot { width:9px; height:9px; border-radius:50%; background:#B83232; animation:pod-voice-pulse 1.1s ease-in-out infinite; }
@keyframes pod-voice-pulse { 0%, 100% { opacity:1; } 50% { opacity:.35; } }
@media (prefers-reduced-motion: reduce) { .pod-voice-btn.is-on svg, .pod-voice-dot { animation:none; } }
/* This year vs last year (2026-12-01): FY older | FY newer | Change per column group */
#pod-hc-cmp-panel { margin:0 0 16px; }
.pod-hc-cmp-pick { display:inline-flex; align-items:center; gap:8px; margin:0; font-size:12px; font-weight:600; color:var(--text-2); white-space:nowrap; }
.pod-hc-cmp-pick .pod-hc-fy { width:auto; min-width:150px; height:28px; }
.pod-hc-cmp-i b em { margin-left:6px; font-style:normal; font-size:11px; font-weight:500; color:var(--muted); }
.pod-hc-cmp-line { display:flex; align-items:baseline; gap:8px; flex-wrap:wrap; font-size:11.5px; }
.pod-hc-cmp-line .pod-muted { font-size:11.5px; font-weight:500; letter-spacing:0; text-transform:none; }
.pod-hc-chg { font-weight:600; color:var(--text-2); white-space:nowrap; font-variant-numeric:tabular-nums; }
.pod-hc-chg small { margin-left:4px; font-size:10.5px; font-weight:500; opacity:.85; }
.pod-hc-chg.is-good { color:#2F7D4F; }
.pod-hc-chg.is-bad { color:#B83232; }
.pod-hc-chg.is-flat { color:var(--muted); font-weight:400; }
.pod-hc-cmp-note { padding:8px 16px; font-size:12px; color:var(--text-2); background:var(--bg-soft); border-bottom:1px solid var(--border-soft); }
.pod-hc-cmp-note a { margin-left:6px; font-weight:600; color:var(--link); cursor:pointer; }
.pod-hc-apps.pod-hc-cmp { min-width:1500px; }
.pod-hc-cmp col.pod-hc-c-name { width:15%; }
.pod-hc-cmp th.pod-hc-cmp-g, .pod-hc-cmp td.pod-hc-cmp-g { border-left:1px solid var(--border); }
.pod-hc-cmp thead th.pod-hc-cmp-g { border-left-color:rgba(255,255,255,.22); }
.pod-hc-cmp td.pod-hc-pendcell { border-left:0; }
.pod-hc-cmp td.pod-hc-pendcell.pod-hc-cmp-g { border-left:1px solid var(--border); }
.pod-hc-cmp td.pod-hc-chgcell { font-size:12px; white-space:normal; overflow:visible; text-overflow:clip; max-width:none; line-height:1.25; }
.pod-hc-cmp td.pod-hc-chgcell .pod-hc-chg small { display:block; margin:1px 0 0; }
.pod-hc-cmp th.pod-hc-chgcell { opacity:.85; }
.pod-hc-cmp td.pod-hc-note.pod-hc-cmp-g { border-left:1px solid var(--border); }
@container podpane (max-width: 1000px) { .pod-hc-grid { grid-template-columns:minmax(0,1fr); } .pod-hc-filters .pod-filter-row { grid-template-columns:repeat(2, minmax(0,1fr)); } }
@container podpane (max-width: 560px) { .pod-hc-bar { grid-template-columns:minmax(0,1fr) 120px; } .pod-hc-track { grid-column:1 / -1; grid-row:2; } .pod-hc-filters .pod-filter-row { grid-template-columns:minmax(0,1fr); } }
@media (prefers-reduced-motion: reduce) { .pod-hc-caret, .pod-hc-dept.is-flash td { transition:none; } }
/* Guide: voice player + every card / chart explained (2026-12-04) */
.pod-gx-player { position:sticky; top:56px; z-index:5; display:flex; align-items:center; gap:10px; flex-wrap:wrap; background:var(--bg);
	border:1px solid var(--border); border-radius:10px; padding:10px 14px; margin-bottom:12px; box-shadow:var(--shadow); }
.pod-gx-player .btn { display:inline-flex; align-items:center; gap:6px; }
.pod-gx-player svg { width:14px; height:14px; }
.pod-gx-player label { font-size:12px; color:var(--muted); margin:0 0 0 6px; }
.pod-gx-player select { font-size:12.5px; height:28px; padding:0 6px; border:1px solid var(--border); border-radius:6px; background:var(--bg); color:var(--text); max-width:220px; }
.pod-gx-status { font-size:12.5px; color:var(--text-2); margin-left:auto; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; max-width:420px; }
.pod-gx-status b { color:var(--text); font-weight:650; }
.pod-gx-nosupport { font-size:12.5px; color:var(--muted); }
.pod-guide-tab .pod-gd-nav { top:124px; }
.pod-guide-tab .pod-gd-sec { scroll-margin-top:124px; }
.pod-gx-say { flex:none; display:inline-flex; align-items:center; justify-content:center; width:28px; height:28px; padding:0; border:1px solid var(--border);
	border-radius:6px; background:var(--bg); color:var(--text-2); cursor:pointer; }
.pod-gx-say:hover { background:var(--bg-soft); color:var(--brand); border-color:var(--brand); }
.pod-gx-say svg { width:14px; height:14px; }
.pod-gx-say-sec { width:auto; padding:0 10px; gap:6px; font-size:12.5px; font-weight:600; }
.pod-gd-head-tools { display:flex; align-items:center; gap:10px; flex:none; }
.pod-gx-group { margin-top:16px; }
.pod-gx-group:first-of-type { margin-top:4px; }
.pod-gx-group-head { display:flex; align-items:center; justify-content:space-between; gap:12px; padding-bottom:6px; margin-bottom:10px; border-bottom:1px solid var(--border-soft); }
.pod-gx-group-head h4 { font-size:12px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); margin:0; }
.pod-gx-grid { display:grid; grid-template-columns:repeat(2, minmax(0,1fr)); gap:10px; }
.pod-gx-item { border:1px solid var(--border); border-radius:8px; padding:12px 14px; background:var(--bg); scroll-margin-top:130px;
	transition:border-color .15s ease, background-color .15s ease; }
.pod-gx-top { display:flex; align-items:flex-start; gap:10px; margin-bottom:8px; }
.pod-gx-ico { flex:none; width:40px; height:28px; color:var(--brand); }
.pod-gx-ico svg { width:40px; height:28px; display:block; }
.pod-gx-name { flex:1; min-width:0; }
.pod-gx-name b { display:block; font-size:14px; color:var(--text); line-height:1.3; }
.pod-gx-type { display:block; font-size:11.5px; color:var(--muted); margin-top:2px; }
.pod-gx-dl { display:grid; grid-template-columns:118px minmax(0,1fr); margin:0; }
.pod-gx-dl dt, .pod-gx-dl dd { margin:0; padding:5px 0; font-size:12.5px; line-height:1.5; border-top:1px solid var(--border-soft); }
.pod-gx-dl dt { font-weight:650; color:var(--muted); padding-right:10px; }
.pod-gx-dl dd { color:var(--text-2); }
.pod-gx-flow { list-style:none; margin:0 0 14px; padding:0; display:grid; grid-template-columns:repeat(7, minmax(0,1fr)); border:1px solid var(--border); border-radius:8px; }
.pod-gx-flow li { padding:12px; border-right:1px solid var(--border-soft); position:relative; scroll-margin-top:130px; transition:background-color .15s ease; }
.pod-gx-flow li:last-child { border-right:0; }
.pod-gx-flow li > span { display:inline-flex; width:22px; height:22px; border-radius:50%; border:1.5px solid var(--brand); color:var(--brand); font-size:11.5px; font-weight:700; align-items:center; justify-content:center; }
.pod-gx-flow b { display:block; font-size:13px; color:var(--text); margin:6px 0 3px; }
.pod-gx-flow small { display:block; font-size:12px; color:var(--text-2); line-height:1.45; }
.pod-gx-sub { font-size:12px; font-weight:700; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); margin:16px 0 8px; }
.pod-gx-tbl td { white-space:normal !important; max-width:none !important; vertical-align:top; font-size:12.5px; }
.pod-gx-tbl td:first-child { width:190px; font-weight:600; color:var(--text); }
.pod-gx-tbl .pod-gx-ico { display:inline-block; vertical-align:middle; margin-right:8px; width:32px; height:22px; }
.pod-gx-tbl .pod-gx-ico svg { width:32px; height:22px; }
.pod-gx-tbl tr { scroll-margin-top:130px; }
.pod-guide-tab .is-speaking { background:#F2F7FC !important; border-color:var(--brand) !important; }
.pod-gd-dl dt.is-speaking + dd { background:#F2F7FC; }
:root[data-theme="dark"] .pod-guide-tab .is-speaking, :root[data-theme="dark"] .pod-gd-dl dt.is-speaking + dd { background:#22324A !important; }
@container podpane (max-width: 1200px) { .pod-gx-flow { grid-template-columns:repeat(4, minmax(0,1fr)); } .pod-gx-flow li { border-bottom:1px solid var(--border-soft); } }
@container podpane (max-width: 1000px) { .pod-gx-grid { grid-template-columns:minmax(0,1fr); } }
@container podpane (max-width: 620px) { .pod-gx-flow { grid-template-columns:minmax(0,1fr); } .pod-gx-flow li { border-right:0; }
	.pod-gx-dl { grid-template-columns:minmax(0,1fr); } .pod-gx-dl dt { padding-bottom:0; } .pod-gx-dl dd { border-top:0; } .pod-gx-status { max-width:100%; margin-left:0; } }
@media (prefers-reduced-motion: reduce) { .pod-gx-item, .pod-gx-flow li { transition:none; } }
`;

// ════════════════════════════════════════════════════════════════════════
// Guide tab: every card and chart explained + read aloud (2026-12-04)
//
// pod_explain_data() is the one place that says, for each card and chart on
// the dashboard: what it shows, how it is made (data → rule → picture) and
// how to read it. The Guide tab renders it, and PodSpeaker reads any part of
// the guide aloud with the browser's own speech (window.speechSynthesis —
// nothing is sent to our server; voices depend on the browser / computer).
// Keep the texts in step with the card / chart code when either changes.
// ════════════════════════════════════════════════════════════════════════

// Small flat pictures of each kind of card / chart (40 × 28).
const POD_GX_ICONS = {
	card: '<rect x="3" y="3" width="34" height="22" rx="3" fill="none" stroke="currentColor" stroke-width="1.6"/><rect x="8" y="8" width="12" height="3" rx="1" fill="currentColor" opacity=".45"/><rect x="8" y="14" width="18" height="6" rx="1" fill="currentColor"/>',
	kpi: '<rect x="2" y="5" width="11" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="15" y="5" width="11" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="28" y="5" width="10" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="5" y="15" width="5" height="4" fill="currentColor"/><rect x="18" y="15" width="5" height="4" fill="currentColor"/><rect x="31" y="15" width="4" height="4" fill="currentColor"/>',
	donut: '<circle cx="20" cy="14" r="9.5" fill="none" stroke="currentColor" stroke-width="5" opacity=".3"/><path d="M20 4.5a9.5 9.5 0 0 1 9 12.6" fill="none" stroke="currentColor" stroke-width="5"/>',
	vbars: '<path d="M4 25h32" stroke="currentColor" stroke-width="1.2" opacity=".5"/><rect x="7" y="13" width="5" height="12" fill="currentColor"/><rect x="15" y="6" width="5" height="19" fill="currentColor" opacity=".75"/><rect x="23" y="16" width="5" height="9" fill="currentColor"/><rect x="31" y="10" width="5" height="15" fill="currentColor" opacity=".75"/>',
	stacked: '<path d="M4 25h32" stroke="currentColor" stroke-width="1.2" opacity=".5"/><rect x="7" y="14" width="5" height="11" fill="currentColor"/><rect x="7" y="9" width="5" height="5" fill="currentColor" opacity=".4"/><rect x="15" y="11" width="5" height="14" fill="currentColor"/><rect x="15" y="5" width="5" height="6" fill="currentColor" opacity=".4"/><rect x="23" y="17" width="5" height="8" fill="currentColor"/><rect x="23" y="13" width="5" height="4" fill="currentColor" opacity=".4"/><rect x="31" y="13" width="5" height="12" fill="currentColor"/><rect x="31" y="8" width="5" height="5" fill="currentColor" opacity=".4"/><path d="M4 12h32" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 2"/>',
	hbars: '<path d="M5 3v22" stroke="currentColor" stroke-width="1.2" opacity=".5"/><rect x="5" y="5" width="28" height="4" fill="currentColor"/><rect x="5" y="12" width="20" height="4" fill="currentColor" opacity=".75"/><rect x="5" y="19" width="12" height="4" fill="currentColor" opacity=".5"/>',
	hstacked: '<path d="M5 3v22" stroke="currentColor" stroke-width="1.2" opacity=".5"/><rect x="5" y="5" width="18" height="4" fill="currentColor"/><rect x="23" y="5" width="10" height="4" fill="currentColor" opacity=".4"/><rect x="5" y="12" width="12" height="4" fill="currentColor"/><rect x="17" y="12" width="8" height="4" fill="currentColor" opacity=".4"/><rect x="5" y="19" width="7" height="4" fill="currentColor"/><rect x="12" y="19" width="4" height="4" fill="currentColor" opacity=".4"/>',
	map: '<path d="M14 3l7 2 4 5-2 4 3 3-5 8-4-3-2-6-5-2 1-6z" fill="currentColor" opacity=".35" stroke="currentColor" stroke-width="1.2" stroke-linejoin="round"/><circle cx="18" cy="12" r="2" fill="currentColor"/><rect x="29" y="8" width="8" height="3" fill="currentColor"/><rect x="29" y="14" width="6" height="3" fill="currentColor" opacity=".7"/><rect x="29" y="20" width="4" height="3" fill="currentColor" opacity=".45"/>',
	table: '<rect x="3" y="3" width="34" height="22" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3 10h34M3 17h34M15 3v22" stroke="currentColor" stroke-width="1.2" opacity=".6"/>',
	list: '<rect x="3" y="3" width="34" height="22" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="9" cy="10" r="1.6" fill="currentColor"/><circle cx="9" cy="17" r="1.6" fill="currentColor"/><path d="M13 10h18M13 17h14" stroke="currentColor" stroke-width="1.6"/>',
	timeline: '<path d="M5 14h30" stroke="currentColor" stroke-width="1.4" opacity=".5"/><circle cx="8" cy="14" r="3" fill="currentColor"/><circle cx="18" cy="14" r="3" fill="currentColor" opacity=".75"/><circle cx="28" cy="14" r="3" fill="currentColor" opacity=".5"/><path d="M8 7v4M18 17v4M28 7v4" stroke="currentColor" stroke-width="1.4"/>',
	rule: '<rect x="3" y="4" width="10" height="8" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M13 8h6l3 6h-6M22 14h4" stroke="currentColor" stroke-width="1.4" fill="none"/><rect x="26" y="10" width="11" height="8" rx="1.5" fill="currentColor" opacity=".8"/><rect x="26" y="20" width="11" height="5" rx="1.5" fill="currentColor" opacity=".4"/>'
};
const pod_gx_icon = (k) => `<span class="pod-gx-ico" aria-hidden="true"><svg viewBox="0 0 40 28">${POD_GX_ICONS[k] || POD_GX_ICONS.card}</svg></span>`;
const POD_GX_SPEAKER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M11 5 6 9H3v6h3l5 4V5Zm4.5 3.5a5 5 0 0 1 0 7l-1.4-1.4a3 3 0 0 0 0-4.2l1.4-1.4Zm2.8-2.8a9 9 0 0 1 0 12.6l-1.4-1.4a7 7 0 0 0 0-9.8l1.4-1.4Z"/></svg>';

function pod_gx_types() {
	return {
		card: __('Card'), kpi: __('Number boxes'), donut: __('Donut chart'), vbars: __('Column chart'),
		stacked: __('Stacked column chart + average line'), hbars: __('Bar chart (ranked)'), hstacked: __('Stacked bar chart'),
		map: __('India map + stacked bar chart'), table: __('Table'), list: __('List popup'), timeline: __('Timeline popup'), rule: __('Counting rule')
	};
}

// Every card and chart: [type, name, what it shows, how it is made, how to read it].
function pod_explain_data() {
	const I = (type, name, shows, how, read) => ({ type, name, shows, how, read });
	return [
		{ id: 'cards', title: __('Every card explained'), lead: __('What each card counts, how the number is worked out, and what to do with it.'), groups: [
			{ title: __('Dashboard · top cards'), go: 'dash', items: [
				I('card', __('Total Applicants'), __('Everyone who applied in the chosen period, across all units. It is always 100%.'),
					__('The dashboard counts the registrations on each unit\'s registration form: Field, Health, Grants (Philanthropy), Azim Premji Scholarship and Enablers (Finance Fellowship applicants included). A registration counts when its application date (or, when that is empty, the day the record was created) is between Applied from and To and it matches every filter. Only records you are allowed to open are counted.'),
					__('The six cards next to it split this number. Each applicant is in exactly one of them, so their percentages always add up to 100. Click it to show all the cards.')),
				I('card', __('Total New Applicants'), __('Applicants whose CV nobody has screened yet.'),
					__('The Application Status is still a new status, such as New Applicant or Application Received. The % is New ÷ Total Applicants.'),
					__('A high number means CVs are waiting to be screened: work for the team.')),
				I('card', __('Total Select'), __('Applicants who cleared a round and are waiting for the next one to start.'),
					__('The status says they were selected or shortlisted at a round: CV Shortlist, Test Select, Recruiter Round Select, Functional Round Select or Final Round Select, and they have not moved on yet.'),
					__('Click it to see one card per round and a table per unit; the round cards add up to Total Select. These applicants need their next step scheduled.')),
				I('card', __('Total Reject'), __('Applicants whose journey ended without being selected.'),
					__('Every status in the Not selected stage: any Reject, Regret or No Show status, Not Selected, Offer Declined, Not Joined, Duplicate, Blocklisted, Application Withdrawn and Offer Revoked.'),
					__('Click it to see where they dropped out: 10 step cards (CV, Test, Recruiter Round, Functional Round, Final Round, No Show, Documents / Fitment, Offer Declined, Addendum Declined / Not Joined, Other). The steps add up to Total Reject.')),
				I('card', __('Total In Process'), __('Applicants inside a test or interview round with no result yet.'),
					__('The status is a test, round or interview status without a result, On Hold, Talent Pool or another open status before the offer. The grey line under the number adds the interviews on the Interview Schedule (cancelled ones left out) and how many held interviews still have no feedback form.'),
					__('Click it to see which round each one is in, the interviews today and in the next 7 days, and the feedback still pending, per unit.')),
				I('card', __('Total Offer Process'), __('Applicants between document collection and joining.'),
					__('The status is Document Collection, Fitment, Compensation, Offer Sent, Offer Accepted, Addendum, Pre-joining or IT Email, and not Joined yet.'),
					__('Click it to see the offer and onboarding cards in pairs (for example Offer Sent | Offer Not Sent) and find the step that is stuck.')),
				I('card', __('Total Joined'), __('Applicants who have joined.'),
					__('The status is Joined, or the ERP ID stage (ERP ID Created / Not Created).'),
					__('This is the end of the funnel. Compare it with Planned on the Headcount tab to see how much of the plan is filled.')),
				I('rule', __('How a status picks its card'), __('The rule that makes the six cards add up to 100% with no one counted twice.'),
					__('Each applicant\'s Application Status today is checked in this order, and the first match wins: 1 New stage → New. 2 Not selected stage → Reject. 3 Joined or ERP ID → Joined. 4 Documents, compensation, offer or onboarding → Offer Process. 5 A round result with select or shortlist in it → Select. 6 Everything else → In Process.'),
					__('Percentages have one decimal and are rounded so they add up to exactly 100.0: the leftover tenths go to the cards with the largest remainders.')),
				I('list', __('View list (any card)'), __('The applicants behind a card.'),
					__('The same rule as the card, run again in the database: every row, paged and sorted there (no row limit), with one box per unit at the top. Export CSV downloads all of them.'),
					__('The count in the list always matches the card. Click a unit box to narrow the list, or a name to open the applicant.'))
			] },
			{ title: __('Headcount · cards'), go: 'headcount', items: [
				I('card', __('Planned'), __('How many people the plan for the financial year says to hire.'),
					__('The sum of the Headcount Plan rows (one plan per unit per year, typed per department) for the units and departments chosen.'),
					__('It is the base for the other Headcount percentages.')),
				I('card', __('Offers YTD'), __('Applicants of this financial year who reached the offer stage.'),
					__('Application date between 1 April and 31 March, and a status today of offer sent, accepted, declined, onboarding or joined. The % is Offers ÷ Planned (units with applicant data).'),
					__('YTD means year to date. Offers well below the plan late in the year means hiring is behind.')),
				I('card', __('Joined YTD'), __('Applicants of this financial year who have joined.'),
					__('Status Joined or the ERP ID stage. The % is Joined ÷ Planned, so it shows how much of the plan is filled.'),
					__('100% means the plan is filled.')),
				I('card', __('Declines YTD'), __('Offers lost this year.'),
					__('Applicants of this financial year who declined the offer or did not join. The % is Declines ÷ Offers YTD.'),
					__('A rising share means offers are not landing: check compensation, location or the time to offer.')),
				I('card', __('Open positions'), __('Positions still to fill.'),
					__('For every department: Planned − Joined, never below 0, then added up. A department that joined more than planned does not hide the gap of another.'),
					__('Click it to list the departments that are behind.')),
				I('card', __('Not started'), __('Departments with a plan and no offer yet.'),
					__('Departments with a planned headcount above 0 and no offer yet this financial year.'),
					__('These need hiring to start. Click it to list them.'))
			] },
			{ title: __('Timeline'), go: 'timeline', items: [
				I('card', __('Timeline cards'), __('The same groups as the Dashboard top cards.'),
					__('Counted with exactly the same rule as the top cards, for the filters at the top of the page.'),
					__('Click a card to list that group below; the list tools (sort, programme, stage, status, days in pipeline) narrow it further.')),
				I('timeline', __('Applicant timeline'), __('One applicant\'s journey from start to end.'),
					__('Built from the registration date, every Application Status change (the record\'s change history and the status log, shown once when both hold the same change), the interviews on the Interview Schedule and the feedback forms submitted, put in date order. The person who made each change is shown by name.'),
					__('Read it top to bottom: what happened, when, and who did it.'))
			] }
		] },
		{ id: 'charts', title: __('Every chart explained'), lead: __('What each chart shows, how it is drawn from the data, and how to read it.'), groups: [
			{ title: __('Recruitment Analytics · part 1 · Analytics & Hiring Funnel'), go: 'insights', items: [
				I('kpi', __('Number boxes at the top'), __('Six headline numbers for the period and unit chosen.'),
					__('Total applications = registrations in the period. Average registrations = applications ÷ months (÷ days for periods under 60 days). Time to hire = median days from application to offer. Interview → offer = median days from the first interview to the offer. Offer → IT team = median days from the offer to the IT email. Recruiters = people who changed a status in the period.'),
					__('Hover a box for its ⓘ; click Total applications for the list.')),
				I('donut', __('1 · Application distribution across units'), __('Each unit\'s share of all applications in the period.'),
					__('Registrations whose application date is in the period are counted per unit. Each slice = that unit\'s count ÷ the total, and the centre shows the total. Jobs = the different role + job code pairs applied for. Average per unit = all applications ÷ the units shown.'),
					__('A bigger slice means more applications. The key point names the biggest unit and how many times the average it is. Click a unit for its details.')),
				I('vbars', __('2 · Time to hire'), __('How many days each hiring step takes, per unit.'),
					__('For every offer made in the period, three gaps are measured: application → offer, first interview (not cancelled) → offer, and offer → IT Email Sent. The offer day is the first time the Application Status changed to an offer status, read from the record\'s change history; without one, the offer date on the Offer Letter or Field Document Collection, else the day the record was last updated (marked as an estimate). Each column is the median of those gaps.'),
					__('A taller column means slower. Median = half the offers were quicker and half slower, so one very slow case does not distort it.')),
				I('stacked', __('3 · Candidate registration average'), __('Registrations per month for the financial year, unit by unit.'),
					__('Registrations are grouped by the month of their application date, from 1 April to the last day of the period. Each column is one month and each coloured block in it is one unit. The dashed line is the average per month = all registrations ÷ months shown (the current month counts even if it is not over).'),
					__('Columns above the dashed line are busy months; below it are quiet months. Click a block for that unit\'s list for that month.')),
				I('hbars', __('4 · Most applied unit / jobs'), __('Units ranked by applications, each with its most applied job. When one unit is chosen, its top 10 jobs.'),
					__('Registrations in the period grouped by unit (or by role + job code), sorted from the highest. Bar length = applications; the % is the share of all applications.'),
					__('The top bar has the most demand. Click a unit to see all its jobs.')),
				I('hbars', __('5 · Least applied unit / jobs'), __('The same ranking from the lowest.'),
					__('The same counts as chart 4, sorted from the fewest applications.'),
					__('Openings at the top may need more promotion or a wider source.')),
				I('vbars', __('6 · Age group distribution'), __('How many applicants are in each age group.'),
					__('Age at the application date, from the Age field, else worked out from the date of birth. Ages outside 18–75 count as not given. Shares are of applicants with a known age; a form without age or date of birth is named in the ⓘ.'),
					__('The tallest column is the most common age group. Click a column for its list.')),
				I('hbars', __('7 · Recruiter performance'), __('For each person who moved applicants in the period: handled, moved forward, rejected, offers, joined, conversion and speed.'),
					__('Read from every Application Status change made in the period; whoever made the change is the recruiter. Moved forward = changed to a status that is not New, On Hold or a reject. Offers released = moved into an offer status. Conversion = offers ÷ handled. Median response = days since the applicant\'s previous status change. Administrator and Guest (automatic changes) are left out.'),
					__('Green = moved forward, red = rejected, amber = offers. Click a recruiter for their detail.'))
			] },
			{ title: __('Recruitment Analytics · part 2 · Offer Stage Analytics'), go: 'insights', items: [
				I('kpi', __('Number boxes at the top'), __('Offers made in the period and where they stand.'),
					__('Offers released, Offered (awaiting a reply), Accepted, Declined / not joined and Joined: the last four never overlap and add up to all offers. Acceptance rate = (Accepted + Joined) ÷ (Accepted + Joined + Declined); offers still waiting are left out.'),
					__('Click a box to list those offers.')),
				I('vbars', __('1 · Number of offers'), __('Offers made in the period, per unit.'),
					__('An offer counts on its offer day: the first change of the Application Status into an offer status (same rule as Time to hire).'),
					__('Taller = more offers. Click a unit for its offers.')),
				I('donut', __('2 · Offer status distribution'), __('Where each offer stands today.'),
					__('Each offer is put in one group by its status today: Offered = no answer yet, Accepted = accepted and onboarding, Declined = declined or did not join, Joined = joined or ERP ID. Slice = group ÷ all offers.'),
					__('Amber = waiting, blue = accepted, red = declined, green = joined. Click a slice for its list.')),
				I('vbars', __('3 · Gender distribution'), __('The gender of candidates who were made an offer, per unit.'),
					__('Gender from the registration form; shares are of offers with a gender filled in. A form that does not ask for gender is named under the chart.'),
					__('Compare the columns of each unit. Click a column for the list.')),
				I('vbars', __('4 · Median offer cycle'), __('Median days from application to offer, and from offer to the candidate\'s answer, per unit.'),
					__('Application → offer: application date to the offer day. Offer → answer: offer day to the change to accepted, declined or joined, or the acceptance / rejection date on the offer letter. Offers still waiting are not counted in the second number.'),
					__('Dark = application to offer, light = offer to answer. Lower is faster.')),
				I('hstacked', __('5 · Source of information'), __('Every source on the registration form, with applicants and offers.'),
					__('Every choice of the "how did you hear about us" field on the registration forms of the units shown is listed, also those nobody picked. Applicants = registrations in the period; Offers = offers made in the period. Each bar is split by unit.'),
					__('Longest bar = the source that brings the most offers. Grey rows brought no offer. Click a source for its offers.')),
				I('hstacked', __('6 · Department'), __('Every department of the units shown, with applicants and offers.'),
					__('Every Recruitment Department of the units shown is listed, also those with no applicants. Applicants = registrations in the period; Offers = offers made in the period, by the department on the registration.'),
					__('Longest bar = the department with the most offers. Grey rows have no offer. Click a department for its offers.')),
				I('map', __('7 · Posting location'), __('Where the candidates who got an offer will be posted.'),
					__('The location on the Offer Letter (partner, job or work location); without an Offer Letter, the location on the registration (marked R). The state is read from the location text. The map shades each state by its offers (darker = more); the bars show the 15 most common locations, split by unit, the rest as Other.'),
					__('Hover a state for its count; click a location for its list.'))
			] },
			{ title: __('Headcount · charts and tables'), go: 'headcount', items: [
				I('hbars', __('Plan vs joined'), __('For each unit, the plan against the people joined.'),
					__('Light bar = Planned (Headcount Plan); dark bar = Joined YTD, counted the same way as the cards.'),
					__('The gap between the bars is what is still to hire. Click a unit to narrow the tab to it.')),
				I('list', __('Biggest gaps'), __('The departments with the most positions still open.'),
					__('Planned − Joined for every department (never below 0), sorted from the largest.'),
					__('Start with the top of the list.')),
				I('table', __('This year vs last year'), __('The same numbers for two financial years side by side.'),
					__('HC Plan, Total Applicants, Offer Accepted, Offer Declined, Total Joined and Pending, each counted for both years, with the change between them. Compare with picks any other year.'),
					__('▲ / ▼ show the direction; green = better, red = worse. — means that year has no plan.')),
				I('table', __('Plan table'), __('Unit → department, with roles, planned, offers, joined, open and % filled.'),
					__('% filled = Joined ÷ Planned. Status: Not started, In progress, Filled, Over plan, Not in the plan or Plan only.'),
					__('Click an HC Plan number to open that unit\'s plan; Download Excel gives the same table.'))
			] }
		] }
	];
}

// "How the charts are made": the path from the form to the picture.
function pod_made_data() {
	return {
		flow: [
			[__('Source'), __('Each unit\'s registration form: Application Status, application date, unit, role, job code, gender, source, location, age. Also the Interview Schedule, feedback forms, Offer Letters, the Headcount Plan and each record\'s change history.')],
			[__('Your access'), __('The same list query Frappe uses for your list views, so you only count what you are allowed to open.')],
			[__('Count in the database'), __('One grouped count per unit (per status, month, job…). Only counts come back for a chart, not names.')],
			[__('Sort into groups'), __('Fixed rules put each status into a card or step; dates from the change history give the days.')],
			[__('Keep for a moment'), __('Results are kept 90 seconds (Dashboard) or 10 minutes (Recruitment Analytics) so the page is fast. Refresh fetches fresh numbers.')],
			[__('Draw in your browser'), __('The page draws each chart (SVG) from the numbers: bar length and slice size are in proportion to the count. Hover shows the exact number.')],
			[__('Click → list'), __('A click runs the same rule again for the list of applicants, so the list count matches the chart. Excel, PPT and PDF use the same numbers.')]
		],
		types: [
			['donut', __('Donut chart'), __('Parts of one whole: units, offer status.'), __('Slice size = share; the centre shows the total.')],
			['vbars', __('Column chart'), __('Comparing groups side by side: units, age groups.'), __('Taller = more (or slower, for days).')],
			['stacked', __('Stacked columns + dashed line'), __('A total and who it came from, over months.'), __('Whole column = month total; coloured blocks = units; dashed line = average.')],
			['hbars', __('Bar chart (ranked)'), __('Rankings with long names: units, jobs, recruiters.'), __('The longest bar is at the top.')],
			['hstacked', __('Stacked bar chart'), __('A ranking split by unit: sources, locations.'), __('Whole bar = total; each colour = one unit.')],
			['map', __('India map'), __('Where offers are posted.'), __('Darker state = more offers.')],
			['card', __('Card'), __('One number and its share.'), __('The % says of what; the ⓘ gives the exact rule.')]
		],
		maths: [
			[__('Share %'), __('Part ÷ total × 100.'), __('250 of 1,000 applicants = 25%.')],
			[__('Average'), __('Sum ÷ how many.'), __('5, 8, 12, 30 and 90 days: 145 ÷ 5 = 29 days.')],
			[__('Median'), __('The middle value once sorted: half are lower, half higher.'), __('5, 8, 12, 30, 90 days: the middle one is 12 days. The one slow case (90) does not pull it up the way it pulls the average to 29.')],
			[__('Conversion'), __('Offers released ÷ applicants handled.'), __('10 offers from 200 handled = 5%.')],
			[__('Acceptance rate'), __('(Accepted + Joined) ÷ (Accepted + Joined + Declined).'), __('40 accepted + 20 joined, 15 declined: 60 ÷ 75 = 80%.')]
		]
	};
}

// Text → words that sound right when read aloud.
function pod_speech_text(s) {
	return String(s || '')
		.replace(/\b(?:its|the|an?)\s+(?:ⓘ|\(i\))/g, 'the info icon')
		.replace(/ⓘ|\(i\)/g, 'the info icon')
		.replace(/▲ \/ ▼/g, 'up and down arrows')
		.replace(/\s*→\s*/g, ' to ')
		.replace(/\s*÷\s*/g, ' divided by ')
		.replace(/\s*[−]\s*/g, ' minus ')
		.replace(/\s*×\s*/g, ' times ')
		.replace(/\s\+\s/g, ' plus ')
		.replace(/\s=\s/g, ' equals ')
		.replace(/(\d)\s*–\s*(\d)/g, '$1 to $2')
		.replace(/\s*[—–]\s*/g, ', ')
		.replace(/\s*·\s*/g, ', ')
		.replace(/\s*\|\s*/g, ' and ')
		.replace(/([A-Za-z]) \/ ([A-Za-z])/g, '$1 or $2')
		.replace(/\bYTD\b/g, 'year to date')
		.replace(/\bHC\b/g, 'headcount')
		.replace(/\bPPT\b/g, 'PowerPoint')
		.replace(/\bSVG\b/g, 'a drawing')
		.replace(/\bR(\d)\b/g, 'round $1')
		.replace(/(\d)%/g, '$1 percent')
		.replace(/\(\s+/g, '(')
		.replace(/\s+\)/g, ')')
		.replace(/\s+([,.;:])/g, '$1')
		.replace(/\s+/g, ' ')
		.trim();
}

// Reads a queue of [{el, label, text}] aloud, one short piece at a time (Chrome stops
// long utterances after ~15 s). Pause = stop at the current piece and start it again
// on Resume — more reliable across browsers than speechSynthesis.pause().
class PodSpeaker {
	constructor(on_change) {
		this.ok = typeof window !== 'undefined' && 'speechSynthesis' in window && typeof window.SpeechSynthesisUtterance === 'function';
		this.on_change = on_change || (() => {});
		this.queue = [];
		this.i = 0;
		this.state = 'idle';
		this.run = 0;
		this.rate = 1;
		this.voice_name = '';
		try {
			this.rate = parseFloat(localStorage.getItem('pod_tts_rate')) || 1;
			this.voice_name = localStorage.getItem('pod_tts_voice') || '';
		} catch (e) { /* storage blocked */ }
		if (this.ok) speechSynthesis.addEventListener('voiceschanged', () => this.on_change('voices'));
	}

	// English voices, Indian English first.
	voices() {
		if (!this.ok) return [];
		const rank = (v) => (/en[-_]IN/i.test(v.lang) ? 0 : /en[-_]GB/i.test(v.lang) ? 1 : 2);
		return speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang))
			.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
	}

	voice() {
		const vs = this.voices();
		return vs.find(v => v.name === this.voice_name) || vs[0] || null;
	}

	set_voice(name) { this.voice_name = name; try { localStorage.setItem('pod_tts_voice', name); } catch (e) { /* storage blocked */ } }
	set_rate(r) { this.rate = r; try { localStorage.setItem('pod_tts_rate', String(r)); } catch (e) { /* storage blocked */ } }

	// Sentences, joined back into pieces of at most ~220 characters.
	static pieces(text) {
		const out = [];
		let cur = '';
		const push = (s) => {
			if ((cur + ' ' + s).trim().length > 220 && cur) { out.push(cur.trim()); cur = ''; }
			cur += ' ' + s;
		};
		String(text).split(/(?<=[.!?:;])\s+/).forEach(sentence => {
			if (sentence.length <= 220) push(sentence);
			else sentence.split(/(?<=,)\s+/).forEach(push);
		});
		if (cur.trim()) out.push(cur.trim());
		return out;
	}

	play(items) {
		if (!this.ok) return;
		this.stop(true);
		this.queue = [];
		items.forEach((it, n) => PodSpeaker.pieces(pod_speech_text(it.text)).forEach(p => this.queue.push({ ...it, n, total: items.length, piece: p })));
		this.i = 0;
		this.go();
	}

	go() {
		this.state = 'playing';
		const run = ++this.run;
		// A short wait after cancel(): Chrome may drop an utterance queued at once.
		setTimeout(() => this.next(run), 60);
	}

	next(run) {
		if (run !== this.run) return;
		if (this.i >= this.queue.length) {
			this.state = 'idle';
			this.on_change('end');
			return;
		}
		const q = this.queue[this.i];
		const u = new SpeechSynthesisUtterance(q.piece);
		const v = this.voice();
		if (v) u.voice = v;
		u.lang = v ? v.lang : 'en-IN';
		u.rate = this.rate;
		u.onend = () => { if (run === this.run) { this.i++; this.next(run); } };
		u.onerror = (e) => {
			if (run !== this.run || e.error === 'interrupted' || e.error === 'canceled') return;
			this.i++;
			this.next(run);
		};
		this.on_change('item', q);
		speechSynthesis.speak(u);
	}

	pause() {
		if (this.state !== 'playing') return;
		this.run++;
		speechSynthesis.cancel();
		this.state = 'paused';
		this.on_change('paused', this.queue[this.i]);
	}

	resume() { if (this.state === 'paused') this.go(); }

	stop(silent) {
		this.run++;
		if (this.ok) speechSynthesis.cancel();
		const was = this.state;
		this.state = 'idle';
		if (!silent && was !== 'idle') this.on_change('end');
	}
}

// ════════════════════════════════════════════════════════════════════════
// Recruitment Analytics tab (2026-12-03)
//
// One tab with two parts (management requirement "Overall Dashboard –
// Analytics & Hiring Funnel Enhancement"):
//   1. Analytics & Hiring Funnel   2. Offer Stage Analytics
// Own filter bar (period + one unit / all units) shared by both parts, and
// Excel / PowerPoint / PDF downloads of exactly what is on screen.
//
// Every chart is described once as a "spec": title, what it shows, how it
// is counted, a key point written from the numbers, the chart data and an
// optional table. The PDF picture and the native (editable) PowerPoint
// chart are drawn from the spec; on screen a spec may use a richer layout
// (ranked lists, map, stat boxes) built from the same numbers.
// Data: insights.get_insights (server, cached 10 min).
// ════════════════════════════════════════════════════════════════════════
const POD_INS_API = 'ms_calendar.ms_calendar.page.pathways_overall_dashboard.insights.';
// Shipped with the app (public/js/lib) and loaded only when a download is clicked.
const POD_INS_LIBS = {
	pdf: { src: '/assets/ms_calendar/js/lib/jspdf.umd.min.js', ready: () => window.jspdf && window.jspdf.jsPDF },
	ppt: { src: '/assets/ms_calendar/js/lib/pptxgen.min.js', ready: () => window.PptxGenJS }
};
const POD_INS_PRESETS = [
	['today', __('Today')], ['yesterday', __('Yesterday')], ['last7', __('Last 7 days')],
	['last30', __('Last 30 days')], ['last90', __('Last 90 days')], ['all', __('All time')], ['custom', __('Custom')]
];
const POD_INS_ICONS = {
	xlsx: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="m9 12 6 6M15 12l-6 6"/>',
	ppt: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
	pdf: '<path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
	refresh: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>'
};
const POD_INS_OFFER_COLORS = { awaiting: '#B7651B', accepted: '#256ABF', declined: '#B83232', joined: '#2F7D4F' };
const POD_INS_GENDER = [['Female', '#6250D6'], ['Male', '#1BAF7A'], ['Other', '#EDA100'], ['Not given', '#B8C2CC']];
const POD_INS_TTH_COLORS = { to_offer: '#2A78D6', iv_to_offer: '#1BAF7A', to_it: '#7C3AED' };
const POD_INS_TALLY = [
	['new', __('New'), '#8A96A3'], ['select', __('Select'), '#2C5F8A'], ['process', __('In Process'), '#256ABF'],
	['offer', __('Offer Process'), '#B7651B'], ['joined', __('Joined'), '#2F7D4F'], ['reject', __('Reject'), '#B83232']
];
const POD_INS_AGE_ORDER = ['18-24', '25-29', '30-34', '35-39', '40-49', '50+'];
const POD_INS_PRINT = { text: '#1A2B3C', muted: '#5B6B7B', grid: '#E4E9EF', bg: '#FFFFFF', font: 'Arial, Helvetica, sans-serif' };
const POD_INS_SCREEN = { text: 'var(--text)', muted: 'var(--muted)', grid: 'var(--grid)', bg: 'var(--bg)', font: 'inherit' };
const POD_INS_REC_SORT = [
	['handled', __('Applicants handled')], ['forward', __('Moved forward')], ['rejected', __('Rejected')],
	['offers', __('Offers released')], ['joined', __('Joined')], ['conversion', __('Conversion')],
	['median_days', __('Fastest response')]
];

class PodInsights {
	constructor(host, $el) {
		this.host = host;
		this.$el = $el;
		this.state = this.saved_state();
		this.rec_sort = 'handled';
		this.d = null;
		this.req = 0;
		this.render_shell();
	}

	esc(v) { return this.host.esc(v); }
	n(v) { return this.host.n(v); }
	pct(a, b) { return b ? Math.round((a / b) * 1000) / 10 : 0; }
	r1(v) { return Math.round(v * 10) / 10; }
	days(v) { return v === null || v === undefined ? '—' : __('{0} days', [this.n(this.r1(v))]); }
	median(vals) {
		const a = vals.filter(v => v !== null && v !== undefined).sort((x, y) => x - y);
		if (!a.length) return null;
		const m = Math.floor(a.length / 2);
		return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
	}
	avg(vals) {
		const a = vals.filter(v => v !== null && v !== undefined);
		return a.length ? this.r1(a.reduce((s, v) => s + v, 0) / a.length) : null;
	}
	cnt(vals) { return vals.filter(v => v !== null && v !== undefined).length; }
	ucolor(p) { return POD_PROGRAM_COLORS[p] || '#6B7A8A'; }
	ulabel(p) { const u = ((this.d || {}).units_available || []).find(x => x.key === p); return u ? u.label : p; }
	icon(k) { return `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${POD_INS_ICONS[k]}</svg>`; }
	dot(c) { return `<i class="pins-dot" style="background:${c}"></i>`; }

	// The period, unit and part chosen last time (this browser), else the last 30 days.
	saved_state() {
		let v = {};
		try { v = JSON.parse(localStorage.getItem('pod_ins_state') || '{}') || {}; } catch (e) { v = {}; }
		const ok = POD_INS_PRESETS.some(p => p[0] === v.preset);
		const preset = ok ? v.preset : 'last30';
		const custom = preset === 'custom' && /^\d{4}-\d{2}-\d{2}$/.test(v.from || '') && /^\d{4}-\d{2}-\d{2}$/.test(v.to || '');
		const [from, to] = custom ? [v.from, v.to] : this.range(preset === 'custom' ? 'last30' : preset);
		return { preset: preset === 'custom' && !custom ? 'last30' : preset, from, to,
			unit: typeof v.unit === 'string' ? v.unit : '', part: v.part === 'offer' ? 'offer' : 'funnel' };
	}

	save_state() {
		const s = this.state;
		try { localStorage.setItem('pod_ins_state', JSON.stringify({ preset: s.preset, from: s.from, to: s.to, unit: s.unit, part: s.part })); } catch (e) { /* private mode */ }
	}

	// One step wider than the current period (for empty cards): → last 90 days → all time.
	wider() {
		return ['today', 'yesterday', 'last7', 'last30'].includes(this.state.preset) ? ['last90', __('Show last 90 days')] : ['all', __('Show all time')];
	}

	set_preset(p) {
		this.state.preset = p;
		[this.state.from, this.state.to] = this.range(p);
		this.load();
	}

	range(p) {
		const today = frappe.datetime.get_today();
		const d = (n) => frappe.datetime.add_days(today, n);
		switch (p) {
			case 'today': return [today, today];
			case 'yesterday': return [d(-1), d(-1)];
			case 'last7': return [d(-6), today];
			case 'last90': return [d(-89), today];
			case 'all': return [null, today];
			default: return [d(-29), today];
		}
	}

	// ── layout ─────────────────────────────────────────────────────────────
	render_shell() {
		this.$el.html(`<style>${POD_INS_CSS}</style>
			<div class="pins">
				<div class="pins-bar">
					<div class="pins-seg" role="group" aria-label="${__('Period')}">
						${POD_INS_PRESETS.map(([k, l]) => `<button type="button" class="pins-preset" data-p="${k}">${l}</button>`).join('')}
					</div>
					<div class="pins-custom" title="${__('Pick any dates: the period changes to Custom')}">
						<label class="pins-date-l">${__('From')}<input type="date" class="pins-from"></label>
						<label class="pins-date-l">${__('To')}<input type="date" class="pins-to"></label>
					</div>
					<label class="pins-unit-l">${__('Unit')}
						<select class="pins-unit"><option value="">${__('All units')}</option></select></label>
					<button class="pins-btn pins-icon-btn pins-refresh" title="${__('Fetch fresh numbers')}" aria-label="${__('Refresh')}">${this.icon('refresh')}</button>
				</div>
				<div class="pins-parts">
					<div class="pins-parts-t" role="tablist">
						<button type="button" class="pins-part" data-part="funnel" role="tab">${__('Analytics & Hiring Funnel')}</button>
						<button type="button" class="pins-part" data-part="offer" role="tab">${__('Offer Stage Analytics')}</button>
					</div>
					<div class="pins-dl">
						<span class="pins-dl-l">${__('Download')}</span>
						<button class="pins-btn" data-dl="xlsx" title="${__('Every number behind both parts, one sheet per chart, unit-wise and recruiter-wise')}">${this.icon('xlsx')}${__('Excel')}</button>
						<button class="pins-btn" data-dl="ppt" title="${__('One slide per chart (editable charts) with the key points')}">${this.icon('ppt')}${__('PowerPoint')}</button>
						<button class="pins-btn" data-dl="pdf" title="${__('A report with every chart, its explanation and key point')}">${this.icon('pdf')}${__('PDF')}</button>
					</div>
				</div>
				<div class="pins-body"><div class="pod-empty">${__('Loading…')}</div></div>
			</div>`);
		const $c = this.$el;
		$c.find('.pins-preset').on('click', (e) => {
			const p = String($(e.currentTarget).attr('data-p'));
			this.state.preset = p;
			if (p === 'custom') {
				// Custom keeps the dates on screen until you change one of them.
				Object.assign(this.state, { from: this.d ? this.d.from_date : this.state.from, to: this.d ? this.d.to_date : this.state.to });
				this.mark();
				$c.find('.pins-from').trigger('focus');
				return;
			}
			[this.state.from, this.state.to] = this.range(p);
			this.load();
		});
		// Changing either date loads that range at once (as Custom).
		$c.find('.pins-from, .pins-to').on('change', () => {
			let f = $c.find('.pins-from').val(), t = $c.find('.pins-to').val();
			if (!f || !t) return;
			if (f > t) [f, t] = [t, f];
			if (this.state.preset === 'custom' && f === this.state.from && t === this.state.to && this.d) return;
			Object.assign(this.state, { preset: 'custom', from: f, to: t });
			this.load();
		});
		$c.find('.pins-unit').on('change', (e) => { this.state.unit = $(e.currentTarget).val() || ''; this.load(); });
		$c.find('.pins-refresh').on('click', () => this.load(true));
		$c.find('.pins-part').on('click', (e) => { this.state.part = String($(e.currentTarget).attr('data-part')); this.save_state(); this.draw(); });
		$c.find('[data-dl]').on('click', (e) => this.download(String($(e.currentTarget).attr('data-dl'))));
		this.mark();
	}

	mark() {
		const $c = this.$el, s = this.state;
		$c.find('.pins-preset').each((_, b) => $(b).toggleClass('is-on', $(b).attr('data-p') === s.preset));
		// The dates always show the period on screen (All time: from the first application).
		const all = s.preset === 'all', got = all && this.d && this.d.all_time;
		$c.find('.pins-from').val(all ? (got ? this.d.from_date : '') : s.from || '');
		$c.find('.pins-to').val(all ? (got ? this.d.to_date : s.to || '') : s.to || '');
		$c.find('.pins-part').each((_, b) => {
			const on = $(b).attr('data-part') === s.part;
			$(b).toggleClass('is-on', on).attr('aria-selected', on ? 'true' : 'false');
		});
	}

	show() { if (!this.d) this.load(); }

	load(refresh = false) {
		const s = this.state, req = ++this.req;
		this.save_state();
		this.mark();
		this.$el.find('.pins').addClass('is-loading');
		frappe.call({
			method: POD_INS_API + 'get_insights',
			args: { from_date: s.from || '', to_date: s.to || '', unit: s.unit, refresh: refresh ? 1 : 0, all_time: s.preset === 'all' ? 1 : 0 },
			callback: (r) => {
				if (req !== this.req) return;
				this.$el.find('.pins').removeClass('is-loading');
				this.d = r.message;
				if (s.unit && !(this.d.units_available || []).some(u => u.key === s.unit)) { s.unit = ''; this.load(); return; }
				const $u = this.$el.find('.pins-unit');
				$u.html(`<option value="">${__('All units')}</option>` + (this.d.units_available || []).map(u =>
					`<option value="${this.esc(u.key)}" ${u.key === s.unit ? 'selected' : ''}>${this.esc(u.label)}</option>`).join(''));
				this.draw();
			},
			error: () => { if (req === this.req) this.$el.find('.pins').removeClass('is-loading'); }
		});
	}

	scope_text() {
		const d = this.d, s = this.state;
		const preset = (POD_INS_PRESETS.find(p => p[0] === s.preset) || [])[1] || '';
		const dates = d.from_date === d.to_date ? this.host.fmt_date(d.from_date)
			: `${this.host.fmt_date(d.from_date)} – ${this.host.fmt_date(d.to_date)}`;
		return { preset: s.preset === 'custom' ? __('Custom range') : preset, dates,
			unit: d.unit ? this.ulabel(d.unit) : __('All units'), days: d.days };
	}

	draw() {
		if (!this.d) return;
		this.mark();
		const sc = this.scope_text();
		const part = this.state.part;
		const kpis = part === 'funnel' ? this.funnel_kpis() : this.offer_kpis();
		const specs = part === 'funnel' ? this.funnel_specs() : this.offer_specs();
		this.specs = specs;
		const title = part === 'funnel' ? __('Analytics & Hiring Funnel') : __('Offer Stage Analytics');
		const lead = part === 'funnel'
			? __('Who applies, to which units and jobs, how old they are, how long hiring takes and how each recruiter moves candidates.')
			: __('Every offer made in the period: how many, where each stands now, who got them, how long the cycle takes, where candidates came from and where they will be posted.');
		const n_reg = (this.d.units || []).reduce((a, u) => a + u.reg, 0), n_off = (this.d.offers || []).length;
		const thin = this.state.preset !== 'all' && (part === 'funnel' ? n_reg < 30 : n_off < 10);
		const [wp, wl] = this.wider();
		const few = part === 'funnel'
			? (n_reg ? __('Only {0} applications in this period, so some charts are thin.', [this.n(n_reg)]) : __('No applications in this period.'))
			: (n_off ? __('Only {0} offers in this period, so some charts are thin.', [this.n(n_off)]) : __('No offers in this period.'));
		const hint = thin ? `<div class="pins-banner-hint">${this.esc(few)}
			<button type="button" class="pins-btn pins-btn-sm" data-widen="${wp}">${this.esc(wl)}</button></div>` : '';
		this.$el.find('.pins-body').html(`
			<div class="pins-banner">
				<div><div class="pins-banner-t">${this.esc(title)}</div>
					<div class="pins-banner-s">${this.esc(sc.unit)} · ${this.esc(sc.preset)}${this.state.preset === 'all' || this.state.preset === 'custom' ? '' : ''} · ${this.esc(sc.dates)} (${this.esc(sc.days === 1 ? __('1 day') : __('{0} days', [this.n(sc.days)]))})</div>
					<div class="pins-banner-l">${this.esc(lead)}</div>${hint}</div>
				<div class="pins-banner-u">${this.esc(__('Updated {0}', [String(this.d.generated_at || '').slice(11, 16)]))}</div>
			</div>
			<div class="pins-kpis">${kpis.map(k => this.kpi_html(k)).join('')}</div>
			<div class="pins-grid">${specs.map(sp => this.card_html(sp)).join('')}</div>`);
		this.bind();
	}

	kpi_html(k) {
		return `<div class="pins-kpi ${k.click ? 'is-click' : ''}" style="--k:${k.color || '#6B7A8A'}" ${k.click ? `data-kpi="${this.esc(k.id)}" tabindex="0" role="button"` : ''}>
			<div class="pins-kpi-l"><span>${this.esc(k.label)}</span>${this.host.info_html(k.tip)}</div>
			<div class="pins-kpi-v" title="${this.esc(k.value)}">${this.esc(k.value)}</div>
			<div class="pins-kpi-s">${this.esc(k.sub || '')}</div></div>`;
	}

	legend_html(items) {
		return items && items.length ? `<div class="pins-legend">${items.map(x =>
			`<span>${this.dot(x.color)}${this.esc(x.label)}</span>`).join('')}</div>` : '';
	}

	card_html(sp) {
		const info = `${sp.about}\n\n${__('How it is counted')}: ${sp.how}`;
		let body;
		if (sp.empty) {
			const [wp, wl] = this.wider();
			body = `<div class="pins-empty"><div>${this.esc(sp.empty)}</div>${this.state.preset === 'all' ? ''
				: `<button type="button" class="pins-btn pins-btn-sm" data-widen="${wp}">${this.esc(wl)}</button>`}</div>`;
		}
		else if (sp.screen) body = sp.screen();
		else body = `<div class="pins-chart">${this.svg(sp, POD_INS_SCREEN, sp.size)}</div>` +
			(sp.table && sp.table.rows.length && sp.screen_table !== false ? this.table_html(sp.table) : '');
		return `<section class="pins-card is-${sp.layout || 'half'}" data-spec="${this.esc(sp.id)}">
			<header class="pins-card-h">
				<div class="pins-card-tt">
					<div class="pins-card-t"><span class="pins-no">${this.esc(sp.no)}</span><span>${this.esc(sp.title)}</span>${this.host.info_html(info)}</div>
					<div class="pins-card-sub">${this.esc(sp.sub || sp.about)}</div>
				</div>
				${sp.empty ? '' : this.legend_html(sp.legend)}
				${sp.action && !sp.empty ? `<button class="pins-btn pins-btn-sm pins-act">${this.esc(sp.action)}</button>` : ''}
			</header>
			<div class="pins-card-b">${body}</div>
			${sp.point && !sp.empty ? `<div class="pins-note"><b>${__('Key point')}:</b> ${this.esc(sp.point)}</div>` : ''}
		</section>`;
	}

	// A table cell may be a value, or { v, s } = value with a small second line (e.g. a share).
	cell_txt(v) {
		if (v === null || v === undefined) return '—';
		if (typeof v === 'object') return v.s ? `${v.v} (${v.s})` : String(v.v);
		return String(v);
	}

	table_html(t) {
		// A column is right-aligned when every filled cell in it is a number / % / days.
		const numeric = (v) => /^[—\-]?$|^[\d.,]+\s*(%|days?|d)?(\s*\(.*\))?(\s*·\s*n\s*[\d,]+)?$/.test(this.cell_txt(v).trim());
		const num = t.head.map((_, i) => i > 0 && t.rows.every(r => numeric(r[i])));
		const cell = (v, i, ri, tag = 'td') => {
			const dot = i === 0 && t.dots && t.dots[ri] ? this.dot(t.dots[ri]) : '';
			const html = v && typeof v === 'object'
				? `<span class="pins-cv">${this.esc(v.v)}</span>${v.s ? `<small class="pins-cs">${this.esc(v.s)}</small>` : ''}`
				: this.esc(v === null || v === undefined ? '—' : v);
			return `<${tag} class="${num[i] ? 'n' : ''}" title="${this.esc(this.cell_txt(v))}">${dot}${html}</${tag}>`;
		};
		return `<div class="pins-tbl-wrap ${t.tall ? 'is-tall' : ''}"><table class="pins-tbl">
			<thead><tr>${t.head.map((h, i) => `<th class="${num[i] ? 'n' : ''}">${this.esc(h)}</th>`).join('')}</tr></thead>
			<tbody>${t.rows.map((r, ri) => `<tr ${t.click ? `class="is-click" data-row="${ri}" tabindex="0"` : ''}>${r.map((v, i) => cell(v, i, ri)).join('')}</tr>`).join('')}</tbody>
			${t.foot ? `<tfoot><tr>${t.foot.map((v, i) => cell(v, i, -1)).join('')}</tr></tfoot>` : ''}
		</table></div>`;
	}

	// Ranked rows (most / least applied): number badge, name, bar, count + share, one detail line.
	ranked_html(rows) {
		return `<div class="pins-rank">${rows.map(r => `
			<button type="button" class="pins-rank-r" data-rank="${this.esc(r.key)}">
				<span class="pins-rank-no" style="background:${r.color}">${r.rank}</span>
				<span class="pins-rank-m"><b>${this.esc(r.title)}</b>
					<span class="pins-rank-bar"><i style="width:${Math.max(1, r.bar * 100)}%;background:${r.color}"></i></span>
					${r.sub ? `<small>${r.sub}</small>` : ''}</span>
				<span class="pins-rank-v"><b>${this.esc(this.n(r.n))}</b><small>${r.pct}%</small></span>
				<span class="pins-rank-go" aria-hidden="true">›</span>
			</button>`).join('')}</div>`;
	}

	bind() {
		const $b = this.$el.find('.pins-body');
		const $tip = this.host.$root.find('#pod-tip');
		const tipon = (e, html) => $tip.html(html).css({ display: 'block', left: e.clientX + 14, top: e.clientY + 14 });
		$b.find('[data-tip-html]').on('mousemove', (e) => tipon(e, $(e.currentTarget).attr('data-tip-html'))).on('mouseleave', () => $tip.hide());
		const spec = (el) => (this.specs || []).find(s => s.id === $(el).closest('[data-spec]').attr('data-spec'));
		$b.find('[data-cat]').on('click', (e) => {
			$tip.hide();
			const sp = spec(e.currentTarget);
			if (sp && sp.click) sp.click(String($(e.currentTarget).attr('data-cat')), String($(e.currentTarget).attr('data-series') || ''));
		});
		$b.find('[data-rank]').on('click', (e) => {
			const sp = spec(e.currentTarget);
			if (sp && sp.rank_click) sp.rank_click(String($(e.currentTarget).attr('data-rank')));
		});
		$b.find('[data-widen]').on('click', (e) => this.set_preset(String($(e.currentTarget).attr('data-widen'))));
		$b.find('.pins-act').on('click', (e) => { const sp = spec(e.currentTarget); if (sp && sp.act) sp.act(); });
		$b.find('tr[data-row]').on('click keydown', (e) => {
			if (e.type === 'keydown' && e.key !== 'Enter') return;
			const sp = spec(e.currentTarget);
			if (sp && sp.table && sp.table.click) sp.table.click(+$(e.currentTarget).attr('data-row'));
		});
		$b.find('[data-kpi]').on('click keydown', (e) => {
			if (e.type === 'keydown' && e.key !== 'Enter') return;
			const k = (this.kpis || []).find(x => x.id === $(e.currentTarget).attr('data-kpi'));
			if (k && k.click) k.click();
		});
		(this.specs || []).forEach(sp => {
			if (sp.after && !sp.empty) sp.after($b.find(`[data-spec="${sp.id}"]`), tipon, $tip);
		});
	}

	// ── Part 1: Analytics & Hiring Funnel ──────────────────────────────────
	months() { return Math.max(1, (this.d.days || 1) / 30.44); }

	funnel_kpis() {
		const d = this.d, units = d.units || [], offers = d.offers || [];
		const total = units.reduce((s, u) => s + u.reg, 0);
		const jobs = (d.jobs || []).length;
		const recs = d.recruiters || [];
		const per = d.days >= 60
			? { v: this.n(this.r1(total / this.months())), s: __('per month · {0} per week', [this.n(this.r1((total / d.days) * 7))]) }
			: { v: this.n(this.r1(total / d.days)), s: __('per day · {0} per week', [this.n(this.r1((total / d.days) * 7))]) };
		const st = (k) => ({ m: this.median(offers.map(o => o[k])), n: this.cnt(offers.map(o => o[k])) });
		const t1 = st('to_offer'), t2 = st('iv_to_offer'), t3 = st('to_it');
		this.kpis = [
			{ id: 'reg', label: __('Total applications'), value: this.n(total), color: '#2A78D6',
				sub: __('{0} units · {1} jobs', [units.length, this.n(jobs)]),
				tip: __('Candidates who registered (application date) in the period, in the units shown. Click for the list.'),
				click: total ? () => this.drill_regs(__('Applications'), {}) : null },
			{ id: 'avg', label: __('Average registrations'), value: per.v, sub: per.s, color: '#7C5CC4',
				tip: __('Registrations ÷ months (or days, for periods under 60 days) in the period.') },
			{ id: 'tth', label: __('Time to hire'), value: this.days(t1.m), color: '#B7651B',
				sub: __('median · new applicant → offer · {0} offers', [this.n(t1.n)]),
				tip: __('Half the offers made in the period took fewer days than this from the application date, half took more.') },
			{ id: 'iv', label: __('Interview → offer'), value: this.days(t2.m), color: '#1BAF7A',
				sub: __('median · {0} offers', [this.n(t2.n)]),
				tip: __('Days from the first interview (not cancelled) to the offer.') },
			{ id: 'it', label: __('Offer → IT team'), value: this.days(t3.m), color: '#6250D6',
				sub: __('median onboarding · {0} candidates', [this.n(t3.n)]),
				tip: __('Days from the offer to the IT team onboarding email (status IT Email Sent / IT Team).') },
			{ id: 'rec', label: __('Recruiters'), value: this.n(recs.length), color: '#6B7A8A',
				sub: __('{0} offers released', [this.n(recs.reduce((s, r) => s + r.offers, 0))]),
				tip: __('People who changed an applicant\'s Application Status in the period (automatic system changes are left out).') }
		];
		return this.kpis;
	}

	funnel_specs() {
		const d = this.d, units = d.units || [], one = !!d.unit;
		const total = units.reduce((s, u) => s + u.reg, 0);
		const avg = units.length ? total / units.length : 0;
		const months = this.months();
		const jobs_of = (p) => (d.jobs || []).filter(j => j.program === p);
		const specs = [];
		const none = __('No applications in this period.');

		// 1. distribution across units: donut + table
		const ranked = units.slice().sort((a, b) => b.reg - a.reg);
		const top = ranked[0];
		const all_jobs = (d.jobs || []).length;
		const dist = {
			id: 'dist', no: '1', title: __('Application distribution across units'), layout: 'half',
			sub: __('Share of all applications · average per job and per month · click a unit for its details'),
			about: __('How many candidates applied to each unit in the period, its share of all applications, how many jobs it had and the average per job and per month, against the average per unit.'),
			how: __('Registrations whose application date is in the period, per unit. Jobs = different role + job code combinations applied for. Average per unit = all applications ÷ units shown.'),
			type: 'donut', center: __('applications'), noun: __('Applications'),
			cats: units.map(u => ({ key: u.program, label: u.unit, color: this.ucolor(u.program) })), values: units.map(u => [u.reg]),
			point: !total ? '' : one ? __('{0} received {1} applications for {2} jobs in this period.', [top.unit, this.n(top.reg), jobs_of(top.program).length])
				: __('{0} received the most: {1} applications ({2}% of all), {3}× the average of {4} per unit.',
					[top.unit, this.n(top.reg), this.pct(top.reg, total), avg ? this.r1(top.reg / avg) : 0, this.n(Math.round(avg))]),
			table: { head: [__('Unit'), __('Applications'), __('Share'), __('Jobs'), __('Avg / job'), __('Avg / month')],
				dots: units.map(u => this.ucolor(u.program)), click: (i) => this.unit_popup(units[i].program),
				rows: units.map(u => {
					const jn = jobs_of(u.program).length;
					return [u.unit, this.n(u.reg), `${this.pct(u.reg, total)}%`, this.n(jn), jn ? this.n(this.r1(u.reg / jn)) : '—', this.n(this.r1(u.reg / months))];
				}),
				foot: units.length > 1 ? [__('All units'), this.n(total), '100%', this.n(all_jobs), all_jobs ? this.n(this.r1(total / all_jobs)) : '—', this.n(this.r1(total / months))] : null },
			empty: total ? '' : none,
			click: (p) => this.unit_popup(p)
		};
		dist.screen = () => `<div class="pins-chart pins-donut-w">${this.svg(dist, POD_INS_SCREEN, { W: 560, H: 200 })}</div>${this.table_html(dist.table)}`;
		specs.push(dist);

		// 2. time to hire: three steps, per unit
		const offers = d.offers || [];
		const M = [['to_offer', __('New applicant → offer')], ['iv_to_offer', __('Interview → offer')], ['to_it', __('Offer → IT team (onboarding)')]];
		const by = (p) => offers.filter(o => !p || o.program === p);
		const tunits = units.filter(u => by(u.program).length);
		const tcats = (one || tunits.length < 2 ? [] : [{ key: '', label: __('All units') }]).concat(tunits.map(u => ({ key: u.program, label: u.unit })));
		const tseries = M.map(([k, l]) => ({ key: k, label: l, color: POD_INS_TTH_COLORS[k] }));
		const med_of = (key, p) => this.median(by(p).map(o => o[key]));
		const est = offers.filter(o => o.est).length;
		const fastest = tunits.map(u => [u.unit, med_of('to_offer', u.program)]).filter(x => x[1] !== null).sort((a, b) => a[1] - b[1])[0];
		const m_all = med_of('to_offer');
		specs.push({
			id: 'tth', no: '2', title: __('Time to hire'), layout: 'half',
			sub: __('Median days for each step, by unit · click a unit for its offers'),
			about: __('How many days each part of hiring takes, for offers made in the period: application to offer, first interview to offer, and offer to the IT team onboarding email. Application → Joined is not used.'),
			how: __('Median days (half took less, half took more). Offer day = the day the Application Status first changed to an offer status. Interview = the first interview on the Interview Schedule that was not cancelled. IT team onboarding = the day the status changed to IT Email Sent / IT Team. Offers without a recorded status change use the offer date on the Offer Letter / Field Document Collection, else the day the record was last updated (estimate).'),
			type: 'vbars', cats: tcats, series: tseries, legend: tseries, suffix: __('d'),
			values: tcats.map(c => M.map(([k]) => med_of(k, c.key || null))),
			point: m_all === null ? '' : __('Application → offer takes a median of {0}{1}. Based on {2}.', [this.days(m_all),
				fastest && tunits.length > 1 ? __('; {0} is quickest at {1}', [fastest[0], this.days(fastest[1])]) : '',
				M.map(([k, l]) => `${l}: ${this.n(this.cnt(offers.map(o => o[k])))}`).join(' · ')]) +
				(est ? ' ' + __('{0} of {1} offer days are estimates (no recorded status change).', [this.n(est), this.n(offers.length)]) : ''),
			table: { head: [__('Unit')].concat(M.map(m => m[1])), screen: false,
				rows: tcats.map(c => [c.label].concat(M.map(([k]) => this.tth_cell(by(c.key || null), k)))) },
			screen_table: false,
			empty: offers.length ? '' : __('No offers made in this period, so there is nothing to time yet.'),
			click: (p) => this.offers_popup(p ? __('Offers · {0}', [this.ulabel(p)]) : __('All offers'), o => !p || o.program === p)
		});

		// 3. registration average: month by month through the financial year (April – March)
		const fy = this.fy_series();
		const fpeak = fy.total.reduce((b, v, i) => v > b[1] ? [i, v] : b, [-1, 0]);
		const favg = fy.cats.length ? fy.sum / fy.cats.length : 0;
		const regavg = {
			id: 'regavg', no: '3', title: __('Candidate registration average'), layout: 'full', size: { W: 1160, H: 300 },
			sub: __('Financial year {0} (from April) · applications per month by unit · dashed line = average per month · click a bar for its list', [fy.label]),
			about: __('How many candidates registered each month of the financial year {0}, from April up to {1}, unit by unit, with the average per month, to show busy and quiet months.', [fy.label, this.host.fmt_date(fy.to)]),
			how: __('Registrations counted on their application date, by month, from 1 April {0} to the last day of the period chosen. Average per month = registrations ÷ months shown (the current month counts even if it is not over yet).', [fy.label.slice(0, 4)]),
			type: 'vbars', stacked: true, cats: fy.cats, series: fy.series, values: fy.values,
			legend: fy.series.length > 1 ? fy.series : null,
			ref: fy.cats.length > 1 && fy.sum ? { value: favg, label: __('Average {0} / month', [this.n(Math.round(favg))]) } : null,
			point: fy.sum ? __('Financial year {0} so far: {1} applications, an average of {2} a month; the busiest month was {3} with {4}.',
				[fy.label, this.n(fy.sum), this.n(Math.round(favg)), fpeak[0] >= 0 ? fy.cats[fpeak[0]].full : '—', this.n(fpeak[1])]) : '',
			table: { head: [__('Unit'), __('Applications (FY {0})', [fy.label]), __('Average per month'), __('Busiest month')],
				dots: fy.series.map(x => x.color),
				rows: fy.series.map((x, j) => {
					const col = fy.values.map(r => r[j]);
					const n = col.reduce((a, v) => a + v, 0);
					const bi = col.reduce((bb, v, i) => v > bb[1] ? [i, v] : bb, [-1, 0]);
					return [x.label, this.n(n), this.n(Math.round(n / Math.max(1, fy.cats.length))), bi[0] >= 0 ? `${fy.cats[bi[0]].full} (${this.n(bi[1])})` : '—'];
				}) },
			screen_table: false,
			empty: fy.sum ? '' : __('No applications in this financial year yet.'),
			click: (k) => { const m = fy.cats.find(c => c.key === k); if (m) this.drill_regs(__('Applications · {0}', [m.full]), {}, m.from, m.to); }
		};
		specs.push(regavg);

		// 4 + 5. most and least applied unit (one unit chosen → its jobs)
		const job_detail = (p, asc) => {
			const js = jobs_of(p).slice().sort((a, b) => asc ? a.n - b.n : b.n - a.n)[0];
			return js ? `${asc ? __('Least applied job') : __('Most applied job')}: <b>${this.esc(js.role || __('(no role)'))}${js.job_code ? ' · ' + this.esc(js.job_code) : ''}</b> · ${this.esc(this.n(js.n))}` : '';
		};
		const rank_spec = (id, no, asc) => {
			const list = units.slice().sort((a, b) => asc ? a.reg - b.reg : b.reg - a.reg);
			const max = Math.max(1, ...units.map(u => u.reg));
			const ujobs = one ? jobs_of(d.unit).slice().sort((a, b) => asc ? a.n - b.n : b.n - a.n) : [];
			const jmax = Math.max(1, ...ujobs.map(j => j.n));
			const first = asc ? list[0] : list[0];
			const sp = {
				id, no, layout: 'third',
				title: one ? (asc ? __('Least applied jobs') : __('Most applied jobs')) : (asc ? __('Least applied unit') : __('Most applied unit')),
				sub: one ? __('{0} jobs in {1} · click a job for its applicants', [ujobs.length, this.ulabel(d.unit)])
					: (first ? __('{0}: {1} with {2}% of applications · click a unit for its jobs', [asc ? __('Lowest') : __('Highest'), first.unit, this.pct(first.reg, total)]) : ''),
				about: one ? (asc ? __('The jobs in this unit that received the fewest applications in the period.') : __('The jobs in this unit that received the most applications in the period.'))
					: (asc ? __('Units ranked from the fewest applications in the period, each with its least applied job. Click a unit to see all its jobs and their applications.')
						: __('Units ranked from the most applications in the period, each with its most applied job. Click a unit to see all its jobs and their applications.')),
				how: __('A job = role + job code on the registration. Applications = registrations with that role and job code whose application date is in the period.'),
				type: 'hbars', total,
				cats: one ? ujobs.slice(0, 10).map((j, i) => ({ key: String(i), label: this.job_label(j) })) : list.map(u => ({ key: u.program, label: u.unit })),
				series: [{ key: 'n', label: __('Applications'), color: one ? this.ucolor(d.unit) : '#2A78D6' }],
				values: one ? ujobs.slice(0, 10).map(j => [j.n]) : list.map(u => [u.reg]),
				point: first && first.reg ? (one ? __('{0} jobs; {1} has {2} applications.', [ujobs.length, ujobs[0] ? this.job_label(ujobs[0]) : '—', this.n(ujobs[0] ? ujobs[0].n : 0)])
					: __('{0}: {1} applications ({2}%) across {3} jobs.', [first.unit, this.n(first.reg), this.pct(first.reg, total), jobs_of(first.program).length])) : '',
				table: one ? null : { head: [__('Unit'), __('Applications'), __('Share'), asc ? __('Least applied job') : __('Most applied job')],
					rows: list.map(u => {
						const j = jobs_of(u.program).slice().sort((a, b) => asc ? a.n - b.n : b.n - a.n)[0];
						return [u.unit, this.n(u.reg), `${this.pct(u.reg, total)}%`, j ? `${this.job_label(j)} (${this.n(j.n)})` : '—'];
					}) },
				empty: total ? '' : none,
				rank_click: (k) => one ? this.drill_job(ujobs[+k]) : this.jobs_popup(k, asc),
				click: (k) => one ? this.drill_job(ujobs[+k]) : this.jobs_popup(k, asc)
			};
			sp.screen = () => this.ranked_html(one
				? ujobs.slice(0, 6).map((j, i) => ({ key: String(i), rank: i + 1, color: this.ucolor(d.unit), title: this.job_label(j), n: j.n,
					pct: this.pct(j.n, total), bar: j.n / jmax, sub: __('Reached offer: {0}', [this.n(j.offers)]) }))
				: list.map((u, i) => ({ key: u.program, rank: i + 1, color: this.ucolor(u.program), title: u.unit, n: u.reg,
					pct: this.pct(u.reg, total), bar: u.reg / max, sub: job_detail(u.program, asc) })))
				+ (one && ujobs.length > 6 ? `<button class="pins-btn pins-btn-sm pins-more" data-rank-all="1">${this.esc(__('All {0} jobs', [ujobs.length]))}</button>` : '');
			sp.after = ($card) => $card.find('[data-rank-all]').on('click', () => this.jobs_popup(d.unit, asc));
			return sp;
		};
		specs.push(rank_spec('most', '4', false));
		specs.push(rank_spec('least', '5', true));

		// 6. age groups: stat boxes + bars by unit
		const ages = d.ages || [];
		const no_age = [...new Set(ages.filter(a => a.band === null).map(a => this.ulabel(a.program)))];
		const aunits = units.filter(u => ages.some(a => a.program === u.program && a.band !== null));
		const bands = POD_INS_AGE_ORDER.filter(b => ages.some(a => a.band === b && a.n));
		const aseries = [{ key: 'all', label: __('Applicants'), color: '#2A78D6' }];
		const asplit = !one && aunits.length > 1;
		const age_n = (b, p) => ages.filter(a => a.band === b && (!p || p === 'all' || a.program === p)).reduce((s, a) => s + a.n, 0);
		const known = bands.reduce((s, b) => s + age_n(b), 0);
		const blank = age_n('');
		const big = bands.slice().sort((a, b) => age_n(b) - age_n(a))[0];
		const age = {
			id: 'age', no: '6', title: __('Age group distribution'), layout: 'third',
			sub: __('Number and share of applicants in each age group · click a group for its list') + (asplit ? ' · ' + __('unit-wise split in the downloads') : ''),
			about: __('How old the candidates who applied in the period were: number and share in each age group, by unit.'),
			how: __('Age at the application date, from the Age field, else the date of birth. Ages outside 18–75 (placeholders) count as not given. Shares are of applicants with a known age.') +
				(no_age.length ? ' ' + __('Not captured on the form: {0}.', [no_age.join(', ')]) : ''),
			type: 'vbars', cats: bands.map(b => ({ key: b, label: b })), series: aseries, legend: null,
			values: bands.map(b => aseries.map(s => age_n(b, s.key))),
			point: big ? __('Most applicants are {0} years old: {1} ({2}%).', [big, this.n(age_n(big)), this.pct(age_n(big), known)]) +
				(blank ? ' ' + __('{0} applicants have no valid age / date of birth.', [this.n(blank)]) : '') : '',
			table: { head: [__('Age group'), __('Applicants'), __('Share')].concat(asplit ? aunits.map(u => u.unit) : []),
				rows: bands.map(b => [b, this.n(age_n(b)), `${this.pct(age_n(b), known)}%`].concat(asplit ? aunits.map(u => this.n(age_n(b, u.program))) : [])) },
			empty: known ? '' : __('No applicants with an age in this period.'),
			click: (b) => this.drill_regs(__('Age group {0}', [b]), { dim: 'age_band', dim_value: b })
		};
		age.screen = () => `<div class="pins-stats pins-stats-6">${bands.map(b => `<button type="button" class="pins-stat is-click" data-cat="${this.esc(b)}">
			<span>${this.esc(b)}</span><b>${this.esc(this.n(age_n(b)))}</b><small>${this.pct(age_n(b), known)}%</small></button>`).join('')}</div>
			<div class="pins-chart">${this.svg(age, POD_INS_SCREEN, { W: 380, H: 250 })}</div>`;
		specs.push(age);

		// 7. recruiter performance
		const recs = d.recruiters || [];
		const rtop = recs.slice(0, 12);
		const best = recs.filter(r => r.handled >= 10).sort((a, b) => b.conversion - a.conversion)[0];
		const rec = {
			id: 'rec', no: '7', title: __('Recruiter performance'), layout: 'full', size: { W: 1100 },
			sub: __('Applicants each recruiter moved, offers released, conversion and speed · click a recruiter for their detail'),
			about: __('For each person who moved candidates in the period: candidates handled, moved to the next stage, rejected, put on hold, offers released, joined, conversion and how quickly they acted.'),
			how: __('Read from the Application Status changes made in the period (who changed it = who handled the candidate). Handled = different candidates whose status they changed. Moved forward = changed to a status that is not New, not on hold and not a reject. Rejected = reject / regret / no-show / declined. Offers released = moved into an offer status; Joined = moved to Joined. Conversion = offers released ÷ handled. Median response = days since the candidate\'s previous status change (or application date). Administrator / Guest (automatic changes) are left out.'),
			type: 'hbars', grouped: true, cats: rtop.map(r => ({ key: r.user, label: r.name })),
			series: [{ key: 'forward', label: __('Moved forward'), color: '#2F7D4F' }, { key: 'rejected', label: __('Rejected'), color: '#B83232' },
				{ key: 'offers', label: __('Offers released'), color: '#B7651B' }],
			values: rtop.map(r => [r.forward, r.rejected, r.offers]),
			point: recs.length ? __('{0} recruiters moved {1} applicants and released {2} offers. {3} handled the most ({4}).', [recs.length,
				this.n(recs.reduce((s, r) => s + r.handled, 0)), this.n(recs.reduce((s, r) => s + r.offers, 0)), recs[0].name, this.n(recs[0].handled)]) +
				(best ? ' ' + __('Best conversion (10+ applicants): {0} at {1}%.', [best.name, best.conversion]) : '') : '',
			table: { head: [__('Recruiter'), __('Units'), __('Handled'), __('Moved forward'), __('Rejected'), __('On hold'), __('Offers released'),
				__('Joined'), __('Conversion'), __('Median response')],
				rows: recs.map(r => [r.name, r.units.join(', '), this.n(r.handled), this.n(r.forward), this.n(r.rejected), this.n(r.hold), this.n(r.offers),
					this.n(r.joined), `${r.conversion}%`, this.days(r.median_days)]) },
			empty: recs.length ? '' : __('No status changes by recruiters in this period.')
		};
		rec.screen = () => `<div class="pins-rec-bar"><label>${__('Sort by')}
				<select class="pins-rec-sort">${POD_INS_REC_SORT.map(([k, l]) => `<option value="${k}" ${k === this.rec_sort ? 'selected' : ''}>${this.esc(l)}</option>`).join('')}</select></label>
				<span class="pod-muted">${this.esc(__('{0} recruiters · click a recruiter for their performance', [recs.length]))}</span></div>
			<div class="pins-tbl-wrap is-tall pins-rec-tbl"></div>`;
		rec.after = ($card) => {
			const draw = () => $card.find('.pins-rec-tbl').html(this.rec_table_html(recs));
			$card.find('.pins-rec-sort').on('change', (e) => { this.rec_sort = $(e.currentTarget).val(); draw(); bindrows(); });
			const bindrows = () => $card.find('[data-rec]').on('click keydown', (e) => {
				if (e.type === 'keydown' && e.key !== 'Enter') return;
				e.preventDefault();
				this.recruiter_popup(recs.find(r => r.user === $(e.currentTarget).attr('data-rec')));
			});
			draw();
			bindrows();
		};
		specs.push(rec);
		return specs;
	}

	rec_table_html(recs) {
		const k = this.rec_sort;
		const list = recs.slice().sort((a, b) => k === 'median_days'
			? ((a.median_days === null ? 1e9 : a.median_days) - (b.median_days === null ? 1e9 : b.median_days))
			: (b[k] || 0) - (a[k] || 0));
		const max = Math.max(1, ...recs.map(r => r.handled));
		return `<table class="pins-tbl"><thead><tr>
			<th>#</th><th>${__('Recruiter')}</th><th>${__('Units')}</th><th class="n">${__('Applicants handled')}</th><th class="n">${__('Moved forward')}</th>
			<th class="n">${__('Rejected')}</th><th class="n">${__('On hold')}</th><th class="n">${__('Offers released')}</th><th class="n">${__('Joined')}</th>
			<th class="n">${__('Conversion')}</th><th class="n">${__('Median response')}</th></tr></thead>
			<tbody>${list.map((r, i) => `<tr>
				<td class="pod-muted">${i + 1}</td>
				<td><a href="#" class="pins-link" data-rec="${this.esc(r.user)}" title="${this.esc(r.user)}">${this.esc(r.name)}</a></td>
				<td>${r.units.map(u => `<span class="pins-pill">${this.esc(u)}</span>`).join(' ')}</td>
				<td class="n"><span class="pins-hbar"><i style="width:${Math.max(2, (r.handled / max) * 100)}%"></i></span><b>${this.n(r.handled)}</b></td>
				<td class="n">${this.n(r.forward)}</td><td class="n">${this.n(r.rejected)}</td><td class="n">${this.n(r.hold)}</td>
				<td class="n pins-good">${this.n(r.offers)}</td><td class="n pins-good">${this.n(r.joined)}</td>
				<td class="n">${r.conversion}%</td><td class="n">${this.esc(this.days(r.median_days))}</td></tr>`).join('')}</tbody></table>`;
	}

	tth_cell(list, key) {
		const vals = list.map(o => o[key]).filter(v => v !== null && v !== undefined);
		return vals.length ? `${this.days(this.median(vals))} · n ${this.n(vals.length)}` : '—';
	}

	// Role + job code; a long role is shortened so the job code always shows.
	job_label(j) {
		const role = j.role || __('(no role)');
		return [role.length > 24 && j.job_code ? role.slice(0, 23) + '…' : role, j.job_code ? `#${j.job_code}` : ''].filter(Boolean).join(' ');
	}

	// Registrations per month of the financial year (April → the period's last day), one series per unit.
	fy_series() {
		const f = this.d.fy || { from_date: this.d.to_date, to_date: this.d.to_date, label: '', months: {} };
		const cats = [];
		for (let m = moment(f.from_date).startOf('month'); m.isSameOrBefore(moment(f.to_date), 'month'); m.add(1, 'month')) {
			const from = m.format('YYYY-MM-DD');
			const end = moment(m).endOf('month').format('YYYY-MM-DD');
			cats.push({ key: m.format('YYYY-MM'), label: m.format('MMMM'), full: m.format('MMMM YYYY'), from, to: end < f.to_date ? end : f.to_date });
		}
		const keys = (this.d.units_available || []).map(u => u.key).filter(k => f.months[k] && (!this.d.unit || k === this.d.unit));
		const series = keys.length < 2
			? [{ key: keys[0] || 'all', label: __('Applications'), color: keys[0] ? this.ucolor(keys[0]) : '#2A78D6' }]
			: keys.map(k => ({ key: k, label: this.ulabel(k), color: this.ucolor(k) }));
		const values = cats.map(c => series.map(x => (f.months[x.key] || {})[c.key] || 0));
		const total = values.map(r => r.reduce((a, v) => a + v, 0));
		return { label: f.label, to: f.to_date, cats, series, values, total, sum: total.reduce((a, v) => a + v, 0) };
	}

	// ── Part 2: Offer Stage Analytics ──────────────────────────────────────
	offers_by_group(list) {
		const o = list || this.d.offers || [];
		return Object.fromEntries((this.d.offer_status || []).map(g => [g.key, o.filter(x => x.group === g.key).length]));
	}

	offer_kpis() {
		const o = this.d.offers || [], g = this.offers_by_group(), tot = o.length;
		const decided = (g.accepted || 0) + (g.joined || 0) + (g.declined || 0);
		const units = new Set(o.map(x => x.program)).size;
		const k = (key, label, color, tip) => ({ id: key, label, value: this.n(g[key] || 0), color, tip,
			sub: tot ? __('{0}% of offers', [this.pct(g[key] || 0, tot)]) : '',
			click: g[key] ? () => this.offers_popup(label, x => x.group === key) : null });
		this.kpis = [
			{ id: 'all', label: __('Offers released'), value: this.n(tot), color: '#2A78D6', sub: __('{0} units', [units]),
				tip: __('Applicants whose Application Status first changed to an offer status in the period.'),
				click: tot ? () => this.offers_popup(__('All offers'), () => true) : null },
			k('awaiting', __('Offered · awaiting reply'), POD_INS_OFFER_COLORS.awaiting, __('Offer sent, no answer from the candidate yet.')),
			k('accepted', __('Accepted'), POD_INS_OFFER_COLORS.accepted, __('Accepted, and in addendum / pre-joining / IT email — not joined yet.')),
			k('declined', __('Declined / not joined'), POD_INS_OFFER_COLORS.declined, __('Declined the offer, or accepted and did not join.')),
			k('joined', __('Joined'), POD_INS_OFFER_COLORS.joined, __('Joined, or at the ERP ID stage.')),
			{ id: 'rate', label: __('Acceptance rate'), value: decided ? `${this.pct((g.accepted || 0) + (g.joined || 0), decided)}%` : '—', color: '#6B7A8A',
				sub: __('accepted or joined, of all decided offers'),
				tip: __('(Accepted + Joined) ÷ (Accepted + Joined + Declined). Offers still awaiting a reply are left out.') }
		];
		return this.kpis;
	}

	offer_specs() {
		const d = this.d, o = d.offers || [], one = !!d.unit, tot = o.length;
		const units = (d.units || []).filter(u => o.some(x => x.program === u.program));
		const of_unit = (p) => o.filter(x => x.program === p);
		const empty = tot ? '' : __('No offers were made in this period.');
		const specs = [];
		const list_click = (title, keep) => this.offers_popup(title, keep);

		// 1. offers per unit
		const top = units.map(u => [u, of_unit(u.program).length]).sort((a, b) => b[1] - a[1])[0];
		specs.push({
			id: 'o_units', no: '1', title: __('Number of offers'), layout: 'third',
			sub: __('Offers released by unit · click a unit for its offers'),
			about: __('How many offers were made in the period, unit by unit.'),
			how: __('An offer counts on the day the Application Status first changed to an offer status (Offer / Offer Sent / Offered / Offer Released, or straight to accepted). Without a recorded change, the offer date on the Offer Letter / Field Document Collection, else the day the record was last updated (estimate), is used.'),
			type: 'vbars', cats: units.map(u => ({ key: u.program, label: u.unit })),
			series: [{ key: 'n', label: __('Offers'), color: '#2563B0' }], values: units.map(u => [of_unit(u.program).length]),
			point: top ? units.map(u => `${u.unit}: ${this.pct(of_unit(u.program).length, tot)}%`).join(' · ') : '',
			table: { head: [__('Unit'), __('Offers'), __('Share')], rows: units.map(u => [u.unit, this.n(of_unit(u.program).length), `${this.pct(of_unit(u.program).length, tot)}%`]) },
			screen_table: false, size: { W: 380, H: 300 },
			empty, click: (p) => list_click(__('Offers · {0}', [this.ulabel(p)]), x => x.program === p)
		});

		// 2. offer status: donut + table
		const g = this.offers_by_group();
		const groups = (d.offer_status || []).map(x => ({ key: x.key, label: __(x.label), color: POD_INS_OFFER_COLORS[x.key] }));
		const acc = (g.accepted || 0) + (g.joined || 0);
		const status = {
			id: 'o_status', no: '2', title: __('Offer status distribution'), layout: 'third',
			sub: __('Number and share in each status · click a status for its list'),
			about: __('Where each offer made in the period stands today: still waiting for an answer (Offered), Accepted, Declined or Joined, overall and per unit.'),
			how: __('Offered = offer sent, no answer yet. Accepted = accepted and in addendum / pre-joining / IT email, not joined yet. Declined = declined the offer or did not join. Joined = joined or at the ERP ID stage. The four never overlap and add up to all offers.'),
			type: 'donut', cats: groups, values: groups.map(x => [g[x.key] || 0]), center: __('offers'), noun: __('Offers'),
			point: tot ? __('{0}% of offers were accepted or joined; {1}% were declined; {2}% are still waiting for an answer.',
				[this.pct(acc, tot), this.pct(g.declined || 0, tot), this.pct(g.awaiting || 0, tot)]) : '',
			table: { head: [__('Unit')].concat(groups.map(x => x.label)), dots: units.map(u => this.ucolor(u.program)),
				rows: units.map(u => [u.unit].concat(groups.map(x => {
					const n = of_unit(u.program).filter(y => y.group === x.key).length;
					return { v: this.n(n), s: `${this.pct(n, of_unit(u.program).length)}%` };
				}))) },
			empty, click: (k) => list_click(groups.find(x => x.key === k).label, x => x.group === k)
		};
		status.screen = () => `<div class="pins-chart pins-donut-w">${this.svg(status, POD_INS_SCREEN, { W: 380, H: 180 })}</div>${this.table_html(status.table)}`;
		specs.push(status);

		// 3. gender by unit: summary chips + bars
		const gunits = units.filter(u => of_unit(u.program).some(x => x.gender !== null));
		const nog = units.filter(u => !gunits.includes(u)).map(u => u.unit);
		const gs = POD_INS_GENDER.filter(([k]) => k !== 'Not given' && o.some(x => x.gender === k)).map(([k, c]) => ({ key: k, label: __(k), color: c }));
		const gcount = (p, k) => of_unit(p).filter(x => x.gender === k).length;
		const gtotal = (k) => o.filter(x => x.gender === k).length;
		const gknown = o.filter(x => x.gender && x.gender !== 'Not given').length;
		const gblank = gtotal('Not given');
		const gender = {
			id: 'o_gender', no: '3', title: __('Gender distribution'), layout: 'third',
			sub: __('Of the candidates offered, by unit · click a bar for the list'),
			about: __('The gender of the candidates who were made an offer in the period, unit by unit.'),
			how: __('Gender from the registration form; shares are of offers with a gender recorded.') + (nog.length ? ' ' + __('Not captured on the form: {0}.', [nog.join(', ')]) : ''),
			type: 'vbars', cats: gunits.map(u => ({ key: u.program, label: u.unit })), series: gs, legend: null,
			values: gunits.map(u => gs.map(s => gcount(u.program, s.key))),
			point: [gblank ? (gblank === 1 ? __('1 offer has no gender filled in') : __('{0} offers have no gender filled in', [this.n(gblank)])) : '', nog.length ? __('Not captured on the form: {0}', [nog.join(', ')]) : '']
				.filter(Boolean).join(' · '),
			table: { head: [__('Unit')].concat(gs.map(s => s.label)).concat([__('Not given')]),
				rows: gunits.map(u => [u.unit].concat(gs.map(s => ({ v: this.n(gcount(u.program, s.key)), s: `${this.pct(gcount(u.program, s.key), of_unit(u.program).length)}%` })))
					.concat([this.n(gcount(u.program, 'Not given'))])) },
			empty: gunits.length && gs.length ? '' : (tot ? __('Gender is not captured for these offers.') : empty),
			click: (p, k) => list_click(__('{0} · {1}', [this.ulabel(p), k || __('All')]), x => x.program === p && (!k || x.gender === k))
		};
		gender.screen = () => `<div class="pins-chips">${gs.map(s => `<span class="pins-chip" style="--c:${s.color}"><b>${this.n(gtotal(s.key))}</b>
			${this.esc(s.label)} · ${this.pct(gtotal(s.key), gknown)}%</span>`).join('')}</div>
			<div class="pins-chart">${this.svg(gender, POD_INS_SCREEN, { W: 380, H: 250 })}</div>`;
		specs.push(gender);

		// 4. median offer cycle: one bar per unit (shortest on top)
		const cyc_rows = units.map(u => {
			const l = of_unit(u.program);
			return { u, to: this.median(l.map(x => x.to_offer)), n: l.length, ans: this.median(l.map(x => x.cycle)), na: this.cnt(l.map(x => x.cycle)) };
		}).filter(r => r.to !== null).sort((a, b) => a.to - b.to);
		const cs = [{ key: 'to_offer', label: __('Application → offer'), color: '#2A78D6' }, { key: 'cycle', label: __('Offer → candidate\'s answer'), color: '#9EC5F4' }];
		const ans_all = this.median(o.map(x => x.cycle));
		const cycle = {
			id: 'o_cycle', no: '4', title: __('Median offer cycle'), layout: 'half',
			sub: __('Median days from application to offer, by unit · click a unit for its offers'),
			about: __('How long the offer cycle takes in each unit: median days from the application to the offer, and from the offer to the candidate\'s answer (accept or decline).'),
			how: __('Median days (half took less, half took more). Application → offer: application date to the day the Application Status first became an offer status (without a recorded change, the offer date on the Offer Letter / Field Document Collection, else the day the record was last updated). Offer → answer: to the day it changed to accepted / declined / joined, or the offer letter\'s acceptance / rejection date. Offers still waiting are not counted there.'),
			type: 'vbars', cats: cyc_rows.map(r => ({ key: r.u.program, label: r.u.unit })), series: cs, legend: null, suffix: __('d'),
			values: cyc_rows.map(r => [r.to, r.ans]),
			point: cyc_rows.length ? __('Shortest cycle: {0} at {1} from application to offer.', [cyc_rows[0].u.unit, this.days(cyc_rows[0].to)]) +
				(ans_all !== null ? ' ' + __('Candidates answer an offer in a median of {0}.', [this.days(ans_all)]) : '') : '',
			table: { head: [__('Unit'), __('Application → offer (median)'), __('Offers'), __('Offer → answer (median)'), __('Answered')],
				rows: cyc_rows.map(r => [r.u.unit, this.days(r.to), this.n(r.n), this.days(r.ans), this.n(r.na)]) },
			empty: cyc_rows.length ? '' : empty,
			click: (p) => list_click(__('Offers · {0}', [this.ulabel(p)]), x => x.program === p)
		};
		cycle.screen = () => {
			const max = Math.max(1, ...cyc_rows.map(r => r.to));
			return `<div class="pins-cyc">${cyc_rows.map(r => `
				<div class="pins-cyc-r" data-cat="${this.esc(r.u.program)}" role="button" tabindex="0">
					<span class="pins-cyc-u">${this.dot(this.ucolor(r.u.program))}${this.esc(r.u.unit)}</span>
					<span class="pins-cyc-track">${(() => {
						const w = Math.max(3, (r.to / max) * 100), lab = `<b>${this.esc(this.days(r.to))}</b>`;
						return `<span class="pins-cyc-fill" style="width:${w}%;--c:${this.ucolor(r.u.program)}">${w >= 28 ? lab : ''}</span>${w < 28 ? `<span class="pins-cyc-out">${lab}</span>` : ''}`;
					})()}</span>
					<span class="pins-cyc-n">${this.esc(__('{0} offers', [this.n(r.n)]))}<small>${r.ans !== null ? this.esc(__('answer in {0}', [this.days(r.ans)])) : ''}</small></span>
				</div>`).join('')}
				<div class="pins-cyc-axis"><span></span><span class="pins-cyc-ticks"><i>0</i><i>${this.esc(this.days(max / 2))}</i><i>${this.esc(this.days(max))}</i></span><span></span></div>
			</div>`;
		};
		specs.push(cycle);

		// 7. posting location (top values, split by unit)
		const ranked = (field, limit) => {
			const cnt = {};
			o.forEach(x => { cnt[x[field]] = (cnt[x[field]] || 0) + 1; });
			const all = Object.entries(cnt).sort((a, b) => b[1] - a[1]).filter(([k]) => k !== 'Not given');
			const head = all.slice(0, limit).map(([k]) => k).concat(cnt['Not given'] ? ['Not given'] : []);
			const rest = all.slice(limit).map(([k]) => k);
			return { head, rest, cats: head.map(k => ({ key: k, label: k })).concat(rest.length ? [{ key: '__other', label: __('Other ({0})', [rest.length]) }] : []), cnt };
		};
		const useries = one || units.length < 2 ? [{ key: 'all', label: __('Offers'), color: '#2A78D6' }]
			: units.map(u => ({ key: u.program, label: u.unit, color: this.ucolor(u.program) }));
		const split = (field, r) => r.cats.map(c => useries.map(s => o.filter(x =>
			(c.key === '__other' ? r.rest.includes(x[field]) : x[field] === c.key) && (s.key === 'all' || x.program === s.key)).length));
		// 5 + 6. every source on the registration forms and every department of the shown units,
		// even the ones with no offers (lists come from the site's own forms / Recruitment Departments)
		const shown = (d.units || []).map(u => u.program);
		const all_rows = (field, lists, regs) => {
			const by = new Map();
			const add = (label, prog) => {
				const lab = String(label || '').trim(), k = lab.toLowerCase();
				if (!by.has(k)) by.set(k, { key: k, label: lab, units: new Set(), reg: 0, order: by.size });
				const r = by.get(k);
				if (prog) r.units.add(prog);
				return r;
			};
			shown.forEach(p => (lists[p] || []).forEach(v => add(v, p)));
			let none_reg = 0;
			regs.filter(r => shown.includes(r.program)).forEach(r => {
				if (r.value) add(r.value, r.program).reg += r.n; else none_reg += r.n;
			});
			o.forEach(x => { if (x[field] && x[field] !== 'Not given') add(x[field], x.program); });
			const off = (k) => o.filter(x => String(x[field] || '').trim().toLowerCase() === k);
			const rows = [...by.values()].map(r => Object.assign(r, { offers: off(r.key).length }))
				.sort((a, b) => b.offers - a.offers || b.reg - a.reg || a.order - b.order);
			const none_off = o.filter(x => !x[field] || x[field] === 'Not given').length;
			if (none_reg || none_off) rows.push({ key: '__none', label: __('Not given'), units: new Set(), reg: none_reg, offers: none_off, none: true });
			return rows;
		};
		const keep_of = (field, k) => k === '__none'
			? (x => !x[field] || x[field] === 'Not given')
			: (x => String(x[field] || '').trim().toLowerCase() === k);
		const all_list = (rows, field, head) => {
			const vals = rows.map(r => useries.map(se => o.filter(x => keep_of(field, r.key)(x) && (se.key === 'all' || x.program === se.key)).length));
			const max = Math.max(1, ...rows.map(r => r.offers));
			const reg_tot = rows.reduce((a, r) => a + r.reg, 0);
			const row = (r, i) => {
				const tip = this.tip(r.label, useries.map((se, j) => [se.color, se.label, this.n(vals[i][j])])
					.concat([['', __('Applicants'), this.n(r.reg)]]));
				const units = !one && r.units.size ? [...r.units].map(p => this.ulabel(p)).join(', ') : '';
				return `<div class="pins-all-r ${r.offers ? '' : 'is-zero'}" ${r.offers ? `data-cat="${this.esc(r.key)}" role="button" tabindex="0"` : ''}
					data-tip-html="${this.esc(tip)}">
					<span class="pins-all-n" title="${this.esc(r.label + (units ? ' · ' + units : ''))}">${this.esc(r.label)}${units ? `<small>${this.esc(units)}</small>` : ''}</span>
					<span class="pins-loc-bar">${useries.map((se, j) => vals[i][j] ? `<i style="width:${(vals[i][j] / max) * 100}%;background:${se.color}"></i>` : '').join('')}</span>
					<span class="pins-all-a">${this.n(r.reg)}</span>
					<span class="pins-all-o"><b>${this.n(r.offers)}</b><small>${r.offers ? this.pct(r.offers, tot) + '%' : ''}</small></span></div>`;
			};
			const half = Math.ceil(rows.length / 2);
			const col = (part, off) => `<div class="pins-all-col"><div class="pins-all-h"><span>${this.esc(head)}</span><span>${__('Offers by unit')}</span>
				<span>${__('Applicants')}</span><span>${__('Offers')}</span></div>${part.map((r, i) => row(r, i + off)).join('')}</div>`;
			return {
				vals, reg_tot,
				screen: () => `<div class="pins-all ${rows.length > 8 ? 'is-two' : ''}">${rows.length > 8
					? col(rows.slice(0, half), 0) + col(rows.slice(half), half) : col(rows, 0)}</div>
					<div class="pins-all-f">${this.esc(__('{0} listed · {1} applicants · {2} offers · grey rows = no offers in this period', [this.n(rows.length), this.n(reg_tot), this.n(tot)]))}</div>`
			};
		};
		const all_spec = (id, no, field, rows, head, title, sub, about, how, point) => {
			const L = all_list(rows, field, head);
			const hit = rows.map((r, i) => [r, i]).filter(([r]) => r.offers);   // files: chart of the rows with offers
			return {
				id, no, title, layout: 'full', sub, about, how, point,
				type: 'hbars', stacked: true, series: useries, total: tot, legend: useries.length > 1 ? useries : null,
				cats: hit.map(([r]) => ({ key: r.key, label: r.label })), values: hit.map(([, i]) => L.vals[i]),
				table: { head: [head].concat(one ? [] : [__('Unit')], [__('Applicants'), __('Offers'), __('Share of offers')]),
					rows: rows.map(r => [r.label].concat(one ? [] : [[...r.units].map(p => this.ulabel(p)).join(', ') || '—'],
						[this.n(r.reg), this.n(r.offers), r.offers ? `${this.pct(r.offers, tot)}%` : '—'])) },
				screen_table: false, screen: L.screen,
				empty: rows.length ? '' : __('Nothing to show for this period.'),
				click: (k) => list_click(`${head} · ${k === '__none' ? __('Not given') : (rows.find(r => r.key === k) || {}).label || k}`, keep_of(field, k))
			};
		};

		const srows = all_rows('source', d.source_options || {}, d.reg_sources || []);
		const top_src = srows.find(r => !r.none && r.offers);
		const src_zero = srows.filter(r => !r.none && !r.offers).length;
		specs.push(all_spec('o_source', '5', 'source', srows, __('Source'), __('Source of information'),
			__('Every source on the registration form · applicants and offers · click a source for its offers'),
			__('Every "how did you hear about us" choice on the registration form of the units shown, with how many applied through it and how many of them were made an offer, split by unit.'),
			__('All choices of the Opportunity / Source field on each unit\'s registration form are listed, also those nobody picked (0). Applicants = registrations with an application date in the period; Offers = offers made in the period (offer day), by the source on the registration. The same choice on several forms (e.g. LinkedIn) is shown once. "Not given" = left empty.'),
			(top_src ? __('{0} brought the most offers: {1} ({2}%).', [top_src.label, this.n(top_src.offers), this.pct(top_src.offers, tot)]) + ' ' : '') +
				(src_zero ? __('{0} sources brought no offer in this period.', [this.n(src_zero)]) : '')));

		const drows = all_rows('dept', d.departments || {}, d.reg_departments || []);
		const top_dept = drows.find(r => !r.none && r.offers);
		const dept_zero = drows.filter(r => !r.none && !r.offers).length;
		specs.push(all_spec('o_dept', '6', 'dept', drows, __('Department'), __('Department'),
			__('Every department of the units shown · applicants and offers · click a department for its offers'),
			__('Every Recruitment Department that belongs to the units shown, with how many applied to it and how many were made an offer, split by unit.'),
			__('All Recruitment Departments whose Unit is one of the units shown are listed, also those with no applicants (0), plus any other department filled in on a registration. Applicants = registrations with an application date in the period; Offers = offers made in the period, by the department on the registration. Philanthropy has no department field, so it counts under its unit\'s only department. "Not given" = left empty.'),
			(top_dept ? __('{0} has the most offers: {1} ({2}%).', [top_dept.label, this.n(top_dept.offers), this.pct(top_dept.offers, tot)]) + ' ' : '') +
				(dept_zero ? __('{0} departments have no offer in this period.', [this.n(dept_zero)]) : '')));

		const loc = ranked('location', 15);
		const from_letter = o.filter(x => x.loc_from === 'letter').length;
		const from_reg = o.filter(x => x.loc_from === 'registration').length;
		const top_loc = loc.head.find(k => k !== 'Not given');
		const reg_only = new Set(loc.head.filter(k => o.filter(x => x.location === k).every(x => x.loc_from === 'registration')));
		const states = Object.entries(o.reduce((a, x) => { a[x.state] = (a[x.state] || 0) + 1; return a; }, {}))
			.filter(([k]) => k && k !== 'Not given').map(([state, n]) => ({ state, n }));
		const lvals = split('location', loc);
		const location = {
			id: 'o_location', no: '7', title: __('Posting location'), layout: 'full', size: { W: 1100 },
			sub: __('From the offer letters · offers per state, and per location split by unit · click a location for its list'),
			about: __('Where the candidates who were made an offer will be posted: offers per state on the map, and per location split by unit.'),
			how: __('The location on the candidate\'s Offer Letter (partner location, job location or work location). When there is no Offer Letter yet, the location on the registration is used (marked R). The state is read from the location text. The 15 most common locations are shown; the rest are grouped as Other.'),
			type: 'hbars', cats: loc.cats, series: useries, stacked: true, values: lvals, total: tot, legend: useries.length > 1 ? useries : null,
			point: (top_loc ? __('Most offers are for {0}: {1} ({2}%).', [top_loc, this.n(loc.cnt[top_loc]), this.pct(loc.cnt[top_loc], tot)]) + ' ' : '') +
				(tot ? __('{0} of {1} offers have an offer letter with a location; {2} use the registration location (R); {3} have none.',
					[this.n(from_letter), this.n(tot), this.n(from_reg), this.n(tot - from_letter - from_reg)]) : ''),
			table: { head: [__('State'), __('Offers'), __('Share')], rows: states.sort((a, b) => b.n - a.n).map(x => [x.state, this.n(x.n), `${this.pct(x.n, tot)}%`]) },
			empty, click: (k) => list_click(__('Posting location · {0}', [k === '__other' ? __('Other') : k]),
				x => k === '__other' ? loc.rest.includes(x.location) : x.location === k)
		};
		location.screen = () => {
			const max = Math.max(1, ...lvals.map(r => r.reduce((a, b) => a + b, 0)));
			return `<div class="pins-loc">
				<div class="pins-loc-map"><div class="pod-india"><div class="pod-empty">${__('Loading map…')}</div></div></div>
				<div class="pins-loc-list"><div class="pins-loc-h">${__('Offers by posting location')}</div>
					${loc.cats.map((c, i) => {
						const t = lvals[i].reduce((a, b) => a + b, 0);
						return `<div class="pins-loc-r" data-cat="${this.esc(c.key)}" role="button" tabindex="0"
							data-tip-html="${this.esc(this.tip(c.label, useries.map((s, j) => [s.color, s.label, this.n(lvals[i][j])])))}">
							<span class="pins-loc-badge">${reg_only.has(c.key) ? '<i title="' + this.esc(__('From the registration (no offer letter yet)')) + '">R</i>' : ''}</span>
							<span class="pins-loc-n" title="${this.esc(c.label)}">${this.esc(c.label)}</span>
							<span class="pins-loc-bar">${useries.map((s, j) => lvals[i][j] ? `<i style="width:${(lvals[i][j] / max) * 100}%;background:${s.color}"></i>` : '').join('')}</span>
							<span class="pins-loc-v"><b>${this.n(t)}</b><small>${this.pct(t, tot)}%</small></span></div>`;
					}).join('')}
				</div></div>`;
		};
		location.after = ($card, tipon, $tip) => this.host.india_map($card.find('.pod-india'), states, tipon, $tip, __('offers'));
		specs.push(location);
		return specs;
	}

	// ── charts (SVG; the same code draws the screen and the PDF pictures) ──
	svg(sp, C, size) {
		if (sp.type === 'vbars') return this.svg_vbars(sp, C, size);
		if (sp.type === 'hbars') return this.svg_hbars(sp, C, size);
		if (sp.type === 'donut') return this.svg_donut(sp, C, size);
		return '';
	}

	svg_open(W, H, C) {
		return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" class="pins-svg" role="img"
			font-family="${C.font}" style="font-family:${C.font}">`;
	}

	nice(v) {
		const m = Math.pow(10, Math.floor(Math.log10(Math.max(v, 1))));
		const f = v / m;
		return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(x => f <= x) || 10) * m;
	}

	wrap(label, max = 14, lines = 2) {
		const out = [''];
		String(label).split(' ').forEach(w => {
			const last = out[out.length - 1];
			if (last && (last + ' ' + w).length > max) out.push(w); else out[out.length - 1] = (last + ' ' + w).trim();
		});
		if (out.length > lines) { out.length = lines; out[lines - 1] = out[lines - 1].slice(0, max - 1) + '…'; }
		return out;
	}

	tip(cat, rows) {
		return `<b>${this.esc(cat)}</b>` + rows.map(([c, l, v]) =>
			`<br>${c ? `<span class="pod-legend-dot" style="background:${c}"></span>` : ''}${this.esc(l)}: <b>${this.esc(v)}</b>`).join('');
	}

	// Columns: grouped (one bar per series) or stacked; optional dashed reference line.
	svg_vbars(sp, C, size = {}) {
		const W = size.W || 560, H = size.H || 270, L = 44, R = 10, T = 24, B = 44, ph = H - T - B;
		const sfx = sp.suffix ? ` ${sp.suffix}` : '';
		const n = sp.cats.length, ns = sp.series.length, stack = !!sp.stacked;
		const tot = sp.values.map(r => r.reduce((a, b) => a + (b || 0), 0));
		const vals = stack ? tot : sp.values.flat().filter(v => v !== null && v !== undefined);
		const top = this.nice(Math.max(1, ...vals, sp.ref ? sp.ref.value : 0));
		const band = (W - L - R) / Math.max(1, n);
		const inner = stack ? Math.min(band * 0.72, 54) : Math.min(band * 0.8, ns * 34);
		const bw = stack ? inner : Math.max(3, inner / ns - 3);
		const y = (v) => T + ph * (1 - v / top);
		const lw = Math.max(36, ...sp.cats.map(c => Math.min(14, String(c.label).length) * 6.2 + 10));
		const every = n <= 8 ? 1 : Math.max(1, Math.ceil(n / Math.max(1, Math.floor((W - L - R) / lw))));
		const show_v = stack ? n <= 24 : n * ns <= 30;
		const fmt = (v) => this.n(this.r1(v));
		let s = this.svg_open(W, H, C);
		[0, top / 2, top].forEach(t => {
			s += `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" stroke="${C.grid}" stroke-width="1"/>
				<text x="${L - 6}" y="${y(t) + 4}" text-anchor="end" font-size="11" fill="${C.muted}">${this.esc(this.n(top < 10 ? this.r1(t) : Math.round(t)))}</text>`;
		});
		sp.cats.forEach((c, i) => {
			const x0 = L + i * band + (band - inner) / 2;
			const rows = sp.series.map((se, j) => [se.color || c.color, se.label,
				sp.values[i][j] === null || sp.values[i][j] === undefined ? '—' : fmt(sp.values[i][j]) + sfx]);
			const tip = this.tip(c.label, stack && ns > 1 ? rows.concat([['', __('Total'), this.n(tot[i])]]) : rows);
			s += `<g data-cat="${this.esc(c.key)}" data-tip-html="${this.esc(tip)}" style="cursor:${sp.click ? 'pointer' : 'default'}">
				<rect x="${L + i * band}" y="${T}" width="${band}" height="${ph + 30}" fill="transparent"/>`;
			if (stack) {
				let acc = 0;
				sp.series.forEach((se, j) => {
					const v = sp.values[i][j] || 0;
					if (!v) return;
					s += `<rect x="${x0}" y="${y(acc + v)}" width="${bw}" height="${Math.max(0.5, y(acc) - y(acc + v))}" fill="${se.color || c.color || '#2A78D6'}"/>`;
					acc += v;
				});
				if (show_v && tot[i]) s += `<text x="${x0 + bw / 2}" y="${y(tot[i]) - 5}" text-anchor="middle" font-size="11" font-weight="600" fill="${C.text}">${this.esc(this.n(tot[i]))}</text>`;
			} else {
				sp.series.forEach((se, j) => {
					const v = sp.values[i][j], bx = x0 + j * (bw + 3);
					if (v === null || v === undefined) {
						s += `<text x="${bx + bw / 2}" y="${T + ph - 4}" text-anchor="middle" font-size="10" fill="${C.muted}">—</text>`;
						return;
					}
					const yy = y(v), h = T + ph - yy;
					if (h > 0) s += `<rect x="${bx}" y="${yy}" width="${bw}" height="${h}" rx="2" fill="${se.color || c.color || '#2A78D6'}"/>`;
					if (show_v) s += `<text x="${bx + bw / 2}" y="${yy - 5}" text-anchor="middle" font-size="11" font-weight="600" fill="${C.text}">${this.esc(fmt(v))}</text>`;
				});
			}
			if (i % every === 0) {
				this.wrap(c.label, Math.max(8, Math.floor((band * every) / 6.5))).forEach((l, k) => {
					s += `<text x="${L + i * band + band / 2}" y="${T + ph + 16 + k * 13}" text-anchor="middle" font-size="11" fill="${C.muted}">${this.esc(l)}</text>`;
				});
			}
			s += '</g>';
		});
		if (sp.ref) {
			const yy = y(sp.ref.value);
			s += `<line x1="${L}" x2="${W - R}" y1="${yy}" y2="${yy}" stroke="${C.text}" stroke-width="1.2" stroke-dasharray="5 4" pointer-events="none"/>
				<text x="${L + 8}" y="${yy - 6}" font-size="11.5" font-weight="600" fill="${C.text}" pointer-events="none">${this.esc(sp.ref.label)}</text>`;
		}
		return s + '</svg>';
	}

	svg_hbars(sp, C, size = {}) {
		const W = size.W || 560;
		const rowH = sp.series.length > 1 && sp.grouped ? 34 : Math.max(26, Math.min(40, Math.floor(200 / Math.max(1, sp.cats.length))));
		const LW = Math.min(W > 800 ? 260 : 210, Math.max(110, ...sp.cats.map(c => String(c.label).length * 6.4 + 16)));
		const fit = Math.max(8, Math.floor((LW - 10) / 6.3));
		const T = 6, H = Math.max(60, T + sp.cats.length * rowH + 8), VW = 96;
		const area = W - LW - VW - 10;
		const sums = sp.values.map(r => sp.grouped ? Math.max(0, ...r) : r.reduce((a, b) => a + (b || 0), 0));
		const max = Math.max(1, ...sums);
		let s = this.svg_open(W, H, C);
		sp.cats.forEach((c, i) => {
			const y0 = T + i * rowH, row = sp.values[i], tot = sums[i];
			const label = String(c.label).length > fit ? String(c.label).slice(0, fit - 1) + '…' : c.label;
			const tip = this.tip(c.label, sp.series.map((se, j) => [se.color, se.label, this.n(row[j] || 0)]).concat(
				sp.total && !sp.grouped ? [['', __('Share'), `${this.pct(tot, sp.total)}%`]] : []));
			s += `<g data-cat="${this.esc(c.key)}" data-tip-html="${this.esc(tip)}" style="cursor:${sp.click ? 'pointer' : 'default'}">
				<rect x="0" y="${y0}" width="${W}" height="${rowH}" fill="transparent"/>
				<text x="${LW - 8}" y="${y0 + rowH / 2 + 4}" text-anchor="end" font-size="12" fill="${C.text}">${this.esc(label)}</text>`;
			if (sp.grouped) {
				const bh = Math.max(4, (rowH - 8) / sp.series.length - 1);
				sp.series.forEach((se, j) => {
					const v = row[j] || 0, w = (v / max) * area, yy = y0 + 4 + j * (bh + 1);
					if (!v) return;
					s += `<rect x="${LW}" y="${yy}" width="${Math.max(1.5, w)}" height="${bh}" rx="1.5" fill="${se.color}"/>
						<text x="${LW + Math.max(1.5, w) + 4}" y="${yy + bh - 1}" font-size="9.5" fill="${C.muted}">${this.esc(this.n(v))}</text>`;
				});
			} else {
				let x = LW;
				const bh = Math.min(18, rowH - 10);
				const yb = y0 + (rowH - bh) / 2;
				sp.series.forEach((se, j) => {
					const v = row[j] || 0, w = (v / max) * area;
					if (w > 0) s += `<rect x="${x}" y="${yb}" width="${Math.max(1.5, w)}" height="${bh}" fill="${se.color}"/>`;
					x += w;
				});
				s += `<text x="${W - VW + 8}" y="${y0 + rowH / 2 + 4}" font-size="12" font-weight="700" fill="${C.text}">${this.esc(this.n(tot))}</text>`;
				if (sp.total) s += `<text x="${W - 4}" y="${y0 + rowH / 2 + 4}" text-anchor="end" font-size="11" fill="${C.muted}">${this.pct(tot, sp.total)}%</text>`;
			}
			s += '</g>';
		});
		return s + '</svg>';
	}

	svg_donut(sp, C, size = {}) {
		const W = size.W || 560, H = size.H || 220, R = Math.min(90, H / 2 - 10), r = R * 0.62, cx = R + 14, cy = H / 2;
		const vals = sp.values.map(v => v[0] || 0);
		const total = vals.reduce((a, b) => a + b, 0) || 1;
		let a0 = -Math.PI / 2;
		const pt = (rad, ang) => `${cx + rad * Math.cos(ang)},${cy + rad * Math.sin(ang)}`;
		let s = this.svg_open(W, H, C);
		const nz = vals.filter(v => v).length;
		sp.cats.forEach((c, i) => {
			const v = vals[i];
			if (!v) return;
			const a1 = a0 + (v / total) * Math.PI * 2;
			const large = a1 - a0 > Math.PI ? 1 : 0;
			const d = nz === 1
				? `M${cx},${cy - R} A${R},${R} 0 1 1 ${cx - 0.01},${cy - R} L${cx - 0.01},${cy - r} A${r},${r} 0 1 0 ${cx},${cy - r} Z`
				: `M${pt(R, a0)} A${R},${R} 0 ${large} 1 ${pt(R, a1)} L${pt(r, a1)} A${r},${r} 0 ${large} 0 ${pt(r, a0)} Z`;
			const tip = this.tip(c.label, [[c.color, sp.noun || __('Count'), `${this.n(v)} (${this.pct(v, total)}%)`]]);
			s += `<path d="${d}" fill="${c.color}" stroke="${C.bg}" stroke-width="2" data-cat="${this.esc(c.key)}" data-tip-html="${this.esc(tip)}" style="cursor:pointer"/>`;
			a0 = a1;
		});
		s += `<text x="${cx}" y="${cy + 3}" text-anchor="middle" font-size="22" font-weight="700" fill="${C.text}" pointer-events="none">${this.esc(this.n(vals.reduce((a, b) => a + b, 0)))}</text>
			<text x="${cx}" y="${cy + 21}" text-anchor="middle" font-size="12" fill="${C.muted}" pointer-events="none">${this.esc(sp.center || '')}</text>`;
		const lx = cx + R + 34, gap = Math.min(30, (H - 20) / Math.max(1, sp.cats.length));
		sp.cats.forEach((c, i) => {
			const yy = cy - (sp.cats.length * gap) / 2 + i * gap + gap / 2 + 4;
			const tip = this.tip(c.label, [[c.color, sp.noun || __('Count'), `${this.n(vals[i])} (${this.pct(vals[i], total)}%)`]]);
			s += `<g data-cat="${this.esc(c.key)}" data-tip-html="${this.esc(tip)}" style="cursor:pointer">
				<rect x="${lx - 4}" y="${yy - 15}" width="${W - lx}" height="${gap}" fill="transparent"/>
				<rect x="${lx}" y="${yy - 10}" width="11" height="11" rx="2" fill="${c.color}"/>
				<text x="${lx + 19}" y="${yy}" font-size="13" fill="${C.text}">${this.esc(String(c.label).length > 26 ? String(c.label).slice(0, 25) + '…' : c.label)}</text>
				<text x="${W - 58}" y="${yy}" text-anchor="end" font-size="13" font-weight="700" fill="${C.text}">${this.esc(this.n(vals[i]))}</text>
				<text x="${W - 4}" y="${yy}" text-anchor="end" font-size="12" fill="${C.muted}">${this.pct(vals[i], total)}%</text></g>`;
		});
		return s + '</svg>';
	}

	// ── drilldowns ─────────────────────────────────────────────────────────
	// Applicant lists use the dashboard's own paged list, with this tab's
	// dates and unit instead of the page filters (which are put back at once).
	drill_regs(title, extra, from, to) {
		const h = this.host, saved = h.filters;
		const blank = Object.fromEntries(POD_LIST_FILTERS.map(k => [k, []]));
		const f = from || this.d.from_date, t = to || this.d.to_date;
		h.filters = Object.assign({}, saved || {}, blank, { from_date: f, to_date: t, programs: this.d.unit ? [this.d.unit] : [] });
		try {
			h.drill('registrations', `${title} · ${f === t ? this.host.fmt_date(f) : `${this.host.fmt_date(f)} – ${this.host.fmt_date(t)}`}`, Object.assign({}, extra));
		} finally {
			h.filters = saved;
		}
	}

	drill_job(j) {
		if (!j) return;
		if (!j.role && !j.job_code) {
			frappe.show_alert({ message: __('These registrations have no role or job code, so they cannot be listed by job.'), indicator: 'orange' });
			return;
		}
		const ex = { programs: [j.program] };
		if (j.role) ex.roles = [j.role];
		if (j.job_code) ex.job_codes = [j.job_code];
		this.drill_regs(`${this.ulabel(j.program)} · ${this.job_label(j)}`, ex);
	}

	dialog(title) {
		const d = new frappe.ui.Dialog({ title: this.esc(title), size: 'extra-large' });
		d.$wrapper.find('.modal-dialog').addClass('modal-dialog-centered pod-modal-wide');
		return d;
	}

	unit_popup(p) {
		const u = (this.d.units || []).find(x => x.program === p);
		if (!u) return;
		const jobs = (this.d.jobs || []).filter(j => j.program === p);
		const d = this.dialog(__('{0} · {1}', [u.unit, this.scope_text().dates]));
		d.$body.html(`<style>${POD_CSS}${POD_INS_CSS}</style><div class="pod-root"><div class="pins">
			<p class="pins-lead">${this.esc(__('{0} applications in the period — where they are now, and the jobs they applied for.', [this.n(u.reg)]))}</p>
			<div class="pins-stats">${POD_INS_TALLY.map(([k, l, c]) => `<div class="pins-stat" style="--c:${c}">
				<span>${this.esc(l)}</span><b>${this.n(u[k])}</b><small>${this.pct(u[k], u.reg)}%</small></div>`).join('')}</div>
			<div class="pins-pop-bar"><b>${__('Jobs')}</b><span class="pod-muted">${this.esc(__('{0} jobs · click a job to see its applicants', [jobs.length]))}</span>
				<button class="pins-btn pins-btn-sm pins-open">${__('Open applicant list')}</button></div>
			${this.table_html({ head: [__('Role'), __('Job code'), __('Applications'), __('Share'), __('Reached offer')], tall: true, click: true,
				rows: jobs.map(j => [j.role || __('(no role)'), j.job_code || '—', this.n(j.n), `${this.pct(j.n, u.reg)}%`, this.n(j.offers)]) })}
		</div></div>`);
		d.$body.find('.pins-open').on('click', () => { d.hide(); this.drill_regs(u.unit, { programs: [p] }); });
		d.$body.find('tr[data-row]').on('click', (e) => { d.hide(); this.drill_job(jobs[+$(e.currentTarget).attr('data-row')]); });
		d.show();
	}

	jobs_popup(p, asc) {
		const u = (this.d.units || []).find(x => x.program === p);
		const jobs = (this.d.jobs || []).filter(j => j.program === p).sort((a, b) => asc ? a.n - b.n : b.n - a.n);
		const d = this.dialog(__('Jobs · {0}', [u ? u.unit : p]));
		d.$body.html(`<style>${POD_CSS}${POD_INS_CSS}</style><div class="pod-root"><div class="pins">
			<div class="pins-pop-bar"><input type="search" class="form-control input-xs pins-q" placeholder="${__('Search role or job code…')}">
				<span class="pod-muted">${this.esc(__('{0} jobs · {1} applications · click a job to see its applicants', [jobs.length, this.n(u ? u.reg : 0)]))}</span>
				<button class="pins-btn pins-btn-sm pins-open">${__('Open applicant list')}</button></div>
			<div class="pins-pop-tbl"></div></div></div>`);
		const draw = () => {
			const q = String(d.$body.find('.pins-q').val() || '').toLowerCase();
			const list = jobs.filter(j => !q || `${j.role} ${j.job_code}`.toLowerCase().includes(q));
			d.$body.find('.pins-pop-tbl').html(this.table_html({ head: [__('Role'), __('Job code'), __('Applications'), __('Share'), __('Reached offer')],
				tall: true, click: true, rows: list.map(j => [j.role || __('(no role)'), j.job_code || '—', this.n(j.n), `${this.pct(j.n, u ? u.reg : 0)}%`, this.n(j.offers)]) }));
			d.$body.find('tr[data-row]').on('click', (e) => { d.hide(); this.drill_job(list[+$(e.currentTarget).attr('data-row')]); });
		};
		d.$body.find('.pins-q').on('input', frappe.utils.debounce(draw, 200));
		d.$body.find('.pins-open').on('click', () => { d.hide(); this.drill_regs(u ? u.unit : p, { programs: [p] }); });
		draw();
		d.show();
	}

	offers_popup(title, keep) {
		const rows = (this.d.offers || []).filter(keep).sort((a, b) => (b.offered_on || '').localeCompare(a.offered_on || ''));
		const lab = Object.fromEntries((this.d.offer_status || []).map(x => [x.key, __(x.label)]));
		const d = this.dialog(`${title} · ${this.scope_text().dates}`);
		d.$body.html(`<style>${POD_CSS}${POD_INS_CSS}</style><div class="pod-root"><div class="pins">
			<div class="pins-pop-bar"><input type="search" class="form-control input-xs pins-q" placeholder="${__('Search name, ID, role, location…')}">
				<span class="pod-muted pins-cnt"></span></div><div class="pins-pop-tbl"></div></div></div>`);
		const draw = () => {
			const q = String(d.$body.find('.pins-q').val() || '').toLowerCase();
			const list = rows.filter(r => !q || `${r.id} ${r.name} ${r.role} ${r.location} ${r.source} ${r.dept || ''} ${r.status}`.toLowerCase().includes(q));
			d.$body.find('.pins-cnt').text(__('{0} offers · click an ID for the applicant · * = offer day estimated', [this.n(list.length)]));
			d.$body.find('.pins-pop-tbl').html(`<div class="pins-tbl-wrap is-tall"><table class="pins-tbl"><thead><tr>
				${[__('Applicant ID'), __('Name'), __('Unit'), __('Role'), __('Offer status'), __('Status now'), __('Offer day'), __('Gender'),
					__('Source'), __('Department'), __('Posting location'), __('Days to offer'), __('Offer cycle')].map(h => `<th>${h}</th>`).join('')}</tr></thead>
				<tbody>${list.map((r, i) => `<tr>
					<td><a href="#" class="pins-link pins-cand" data-i="${i}">${this.esc(r.id)}</a></td><td>${this.esc(r.name)}</td><td>${this.esc(this.ulabel(r.program))}</td>
					<td>${this.esc(r.role)}</td><td>${this.esc(lab[r.group] || '')}</td><td>${this.esc(r.status)}</td>
					<td>${this.esc(this.host.fmt_date(r.offered_on))}${r.est ? ' *' : ''}</td>
					<td>${this.esc(r.gender === null ? __('Not captured') : r.gender)}</td><td>${this.esc(r.source)}</td><td>${this.esc(r.dept || '')}</td><td>${this.esc(r.location)}</td>
					<td class="n">${this.esc(this.days(r.to_offer))}</td><td class="n">${this.esc(this.days(r.cycle))}</td></tr>`).join('')}</tbody></table></div>`);
			d.$body.find('.pins-cand').on('click', (e) => {
				e.preventDefault();
				const r = list[+$(e.currentTarget).attr('data-i')];
				this.host.open_candidate(r.program, r.id);
			});
		};
		d.$body.find('.pins-q').on('input', frappe.utils.debounce(draw, 200));
		draw();
		d.show();
	}

	recruiter_popup(r) {
		if (!r) return;
		const d = this.dialog(__('{0} · {1}', [r.name, this.scope_text().dates]));
		const k = (l, v, s, c) => `<div class="pins-stat" style="--c:${c}"><span>${this.esc(l)}</span><b>${this.esc(v)}</b><small>${this.esc(s || '')}</small></div>`;
		d.$body.html(`<style>${POD_CSS}${POD_INS_CSS}</style><div class="pod-root"><div class="pins">
			<p class="pins-lead">${this.esc(__('{0} · units: {1}', [r.user, r.units.join(', ')]))}</p>
			<div class="pins-stats">
				${k(__('Applicants handled'), this.n(r.handled), __('{0} status changes', [this.n(r.changes)]), '#2A78D6')}
				${k(__('Moved forward'), this.n(r.forward), `${r.forward_rate}%`, '#2F7D4F')}
				${k(__('Rejected'), this.n(r.rejected), `${this.pct(r.rejected, r.handled)}%`, '#B83232')}
				${k(__('On hold'), this.n(r.hold), `${this.pct(r.hold, r.handled)}%`, '#B7791F')}
				${k(__('Offers released'), this.n(r.offers), __('{0}% conversion', [r.conversion]), '#B7651B')}
				${k(__('Joined'), this.n(r.joined), '', '#2F7D4F')}
				${k(__('Median response'), this.days(r.median_days), __('average {0}', [this.days(r.avg_days)]), '#6B7A8A')}
			</div>
			<div class="pins-pop-bar"><b>${__('Statuses they moved applicants to')}</b></div>
			${this.table_html({ head: [__('Status'), __('Changes')], rows: r.to.map(([s, n]) => [s, this.n(n)]) })}
		</div></div>`);
		d.show();
	}

	// ── downloads ──────────────────────────────────────────────────────────
	download(kind) {
		if (!this.d) return;
		if (kind === 'xlsx') {
			const q = new URLSearchParams({ from_date: this.d.from_date, to_date: this.d.to_date, unit: this.state.unit || '' });
			window.open(`/api/method/${POD_INS_API}download_insights_xlsx?${q.toString()}`, '_blank', 'noopener');
			return;
		}
		const $b = this.$el.find(`[data-dl="${kind}"]`).prop('disabled', true).addClass('is-busy');
		const run = kind === 'pdf' ? () => this.export_pdf() : () => this.export_ppt();
		this.lib(kind).then(run).catch((e) => {
			console.error(e);
			frappe.msgprint(__('Could not create the file: {0}', [this.esc(e && e.message || e)]));
		}).finally(() => $b.prop('disabled', false).removeClass('is-busy'));
	}

	lib(kind) {
		const L = POD_INS_LIBS[kind];
		if (L.ready()) return Promise.resolve();
		return new Promise((ok, bad) => {
			const el = document.createElement('script');
			el.src = L.src;
			el.onload = () => (L.ready() ? ok() : bad(new Error(__('library did not load'))));
			el.onerror = () => bad(new Error(__('could not load {0}', [L.src])));
			document.head.appendChild(el);
		});
	}

	// Both parts, whatever is on screen: the KPI row and every chart spec.
	report() {
		const part = this.state.part;
		const out = [{ title: __('Analytics & Hiring Funnel'), kpis: this.funnel_kpis(), specs: this.funnel_specs() },
			{ title: __('Offer Stage Analytics'), kpis: this.offer_kpis(), specs: this.offer_specs() }];
		if (part === 'funnel') this.funnel_kpis(); else this.offer_kpis();
		return out;
	}

	file_name(ext) {
		const sc = this.scope_text();
		return `Recruitment Analytics - ${sc.unit} - ${this.d.from_date} to ${this.d.to_date}.${ext}`;
	}

	svg_png(svg, W, H, scale = 2) {
		return new Promise((ok) => {
			const img = new Image();
			img.onload = () => {
				const c = document.createElement('canvas');
				c.width = W * scale;
				c.height = H * scale;
				const g = c.getContext('2d');
				g.fillStyle = '#FFFFFF';
				g.fillRect(0, 0, c.width, c.height);
				g.drawImage(img, 0, 0, c.width, c.height);
				ok(c.toDataURL('image/png'));
			};
			img.onerror = () => ok(null);
			img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
		});
	}

	// Size each chart is drawn at for the files.
	print_size(sp) {
		if (sp.type === 'hbars') return { W: sp.layout === 'full' ? 1100 : 620 };
		if (sp.type === 'donut') return { W: 560, H: 220 };
		return sp.layout === 'full' ? { W: 1100, H: 300 } : { W: 620, H: 290 };
	}

	svg_dims(svg) {
		const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg);
		return m ? [+m[1], +m[2]] : [600, 300];
	}

	// "Click …" sentences only make sense on screen.
	about_file(sp) { return String(sp.about).replace(/\s*Click [^.]*\.\s*/g, ' ').trim(); }

	// Plain text for the PDF's built-in fonts (no arrows / ≥ in WinAnsi).
	pdf_txt(t) {
		return String(t === null || t === undefined ? '' : t).replace(/→/g, '->').replace(/≥/g, '>=').replace(/…/g, '...')
			.replace(/[–—]/g, '-').replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[^\x20-\x7E -ÿ]/g, '');
	}

	async export_pdf() {
		const { jsPDF } = window.jspdf;
		const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
		const PW = 842, PH = 595, M = 36;
		const t = (x) => this.pdf_txt(x);
		const sc = this.scope_text();
		const rep = this.report();
		const navy = [31, 78, 121], slate = [91, 107, 123], ink = [26, 43, 60];
		const footer = () => {
			doc.setFontSize(8).setTextColor(...slate).setFont('helvetica', 'normal');
			doc.text(t(`Pathways Recruitment Analytics · ${sc.unit} · ${sc.dates}`), M, PH - 18);
			doc.text(String(doc.getNumberOfPages()), PW - M, PH - 18, { align: 'right' });
		};
		const rgb = (hex) => { const h = String(hex || '#6B7A8A').replace('#', ''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)); };
		// cover: banner + both KPI rows
		doc.setFillColor(...navy).rect(0, 0, PW, 110, 'F');
		doc.setFont('helvetica', 'bold').setFontSize(24).setTextColor(255, 255, 255).text(t(__('Pathways Recruitment Analytics')), M, 58);
		doc.setFont('helvetica', 'normal').setFontSize(12).text(t(`${sc.unit} · ${sc.preset} · ${sc.dates} (${__('{0} days', [sc.days])}) · ${__('generated')} ${frappe.datetime.now_datetime().slice(0, 16)}`), M, 84);
		let y = 150;
		rep.forEach(part => {
			doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...navy).text(t(part.title), M, y);
			y += 12;
			const bw = (PW - 2 * M - 5 * 10) / 6;
			part.kpis.forEach((k, i) => {
				const x = M + i * (bw + 10);
				doc.setDrawColor(221, 227, 234).setFillColor(255, 255, 255).roundedRect(x, y, bw, 74, 4, 4, 'FD');
				doc.setFillColor(...rgb(k.color)).rect(x, y, bw, 3, 'F');
				doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(...slate).text(t(String(k.label).toUpperCase()), x + 8, y + 18, { maxWidth: bw - 16 });
				doc.setFont('helvetica', 'bold').setFontSize(16).setTextColor(...ink).text(t(k.value), x + 8, y + 42, { maxWidth: bw - 16 });
				doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(...slate).text(doc.splitTextToSize(t(k.sub || ''), bw - 16).slice(0, 2), x + 8, y + 58);
			});
			y += 104;
		});
		doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...slate);
		doc.text(doc.splitTextToSize(t(__('Each page shows one chart: what it shows, the key point, the numbers and how it is counted. Applications are counted on the application date, offers on the day the offer was made, recruiter work on the day of the status change. Source: Pathways (same data and permissions as the Pathways Overall Dashboard).')), PW - 2 * M), M, y + 6);
		footer();

		for (const part of rep) {
			for (const sp of part.specs) {
				doc.addPage();
				doc.setFillColor(...navy).rect(0, 0, PW, 6, 'F');
				doc.setFont('helvetica', 'normal').setFontSize(9).setTextColor(...slate).text(t(part.title), M, 30);
				doc.setFont('helvetica', 'bold').setFontSize(16).setTextColor(...navy).text(t(`${sp.no}. ${sp.title}`), M, 52);
				doc.setFont('helvetica', 'normal').setFontSize(10).setTextColor(...ink);
				const about = doc.splitTextToSize(t(`${__('What this shows')}: ${this.about_file(sp)}`), PW - 2 * M);
				doc.text(about, M, 72);
				let yy = 72 + about.length * 12 + 6;
				const hasTable = sp.table && sp.table.rows.length;
				// A short table (≤ 3 columns) sits beside the chart; a wider one goes under it.
				const below = hasTable && (sp.layout === 'full' || sp.table.head.length > 3);
				const chartW = hasTable && !below ? 470 : PW - 2 * M;
				if (sp.empty) {
					doc.setFontSize(11).setTextColor(...slate).text(t(sp.empty), M, yy + 20);
					yy += 40;
				} else {
					const svg = this.svg(sp, POD_INS_PRINT, this.print_size(sp));
					const [w, h] = this.svg_dims(svg);
					const png = await this.svg_png(svg, w, h);
					const maxH = below ? 200 : 330;
					let iw = chartW, ih = (h / w) * iw;
					if (ih > maxH) { ih = maxH; iw = (w / h) * ih; }
					if (png) doc.addImage(png, 'PNG', M, yy, iw, ih, undefined, 'FAST');
					const leg = sp.legend || (sp.series && sp.series.length > 1 ? sp.series : null);
					if (leg) {
						let lx = M;
						doc.setFontSize(8.5);
						leg.forEach(l => {
							doc.setFillColor(...rgb(l.color)).rect(lx, yy + ih + 6, 8, 8, 'F');
							doc.setTextColor(...ink).text(t(l.label), lx + 11, yy + ih + 13);
							lx += doc.getTextWidth(t(l.label)) + 26;
						});
						ih += 16;
					}
					if (hasTable && !below) this.pdf_table(doc, sp.table, M + chartW + 16, yy, PW - M - (M + chartW + 16), t);
					yy += ih + 12;
					if (below) yy = this.pdf_table(doc, sp.table, M, yy, PW - 2 * M, t, sp.id === 'rec' ? 6 : 8) + 8;
				}
				if (sp.point) {
					doc.setFont('helvetica', 'bold').setFontSize(10).setTextColor(...navy).text(t(__('Key point')), M, Math.min(yy + 8, PH - 96));
					doc.setFont('helvetica', 'normal').setTextColor(...ink);
					const pl = doc.splitTextToSize(t(sp.point), PW - 2 * M);
					doc.text(pl, M, Math.min(yy + 22, PH - 82));
					yy = Math.min(yy + 22, PH - 82) + pl.length * 12;
				}
				doc.setFontSize(8.5).setTextColor(...slate);
				const how = doc.splitTextToSize(t(`${__('How it is counted')}: ${sp.how}`), PW - 2 * M);
				doc.text(how.slice(0, 5), M, Math.min(yy + 12, PH - 30 - Math.min(5, how.length) * 10));
				footer();
				// long tables (recruiters, jobs) in full on their own pages
				if (sp.table && sp.table.rows.length > 12 && ['rec', 'o_location', 'o_source', 'o_dept'].includes(sp.id)) {
					for (let i = 0; i < sp.table.rows.length; i += 26) {
						doc.addPage();
						doc.setFont('helvetica', 'bold').setFontSize(13).setTextColor(...navy).text(t(`${sp.title} – ${__('all rows')}`), M, 40);
						this.pdf_table(doc, { head: sp.table.head, rows: sp.table.rows.slice(i, i + 26) }, M, 52, PW - 2 * M, t, 26);
						footer();
					}
				}
			}
		}
		doc.save(this.file_name('pdf'));
	}

	// A simple ruled table; returns the y below it.
	pdf_table(doc, tb, x, y, w, t, maxRows = 12) {
		const cols = tb.head.length;
		const first = Math.min(w * 0.34, 170);
		const cw = cols > 1 ? (w - first) / (cols - 1) : w;
		const X = (i) => x + (i ? first + (i - 1) * cw : 0);
		const rows = tb.rows.slice(0, maxRows);
		doc.setFont('helvetica', 'bold').setFontSize(7.5);
		const hh = Math.max(...tb.head.map((h, i) => doc.splitTextToSize(t(h), (i ? cw : first) - 6).length)) * 9 + 6;
		doc.setFillColor(31, 58, 90).rect(x, y, w, hh, 'F');
		doc.setTextColor(255, 255, 255);
		tb.head.forEach((h, i) => doc.text(doc.splitTextToSize(t(h), (i ? cw : first) - 6), X(i) + 3, y + 10));
		y += hh;
		doc.setFont('helvetica', 'normal').setFontSize(8).setTextColor(26, 43, 60);
		const draw_row = (r, bold) => {
			doc.setFont('helvetica', bold ? 'bold' : 'normal');
			r.forEach((v, i) => {
				const s = doc.splitTextToSize(t(this.cell_txt(v)), (i ? cw : first) - 6)[0] || '';
				doc.text(s, X(i) + 3, y + 10.5);
			});
			y += 15;
		};
		rows.forEach((r, ri) => {
			if (ri % 2) doc.setFillColor(246, 248, 250).rect(x, y, w, 15, 'F');
			draw_row(r, false);
		});
		if (tb.foot) { doc.setDrawColor(31, 58, 90).line(x, y, x + w, y); draw_row(tb.foot, true); }
		doc.setDrawColor(221, 227, 234).line(x, y, x + w, y);
		if (tb.rows.length > rows.length) {
			doc.setFont('helvetica', 'normal').setFontSize(7.5).setTextColor(91, 107, 123).text(t(__('… {0} more rows in the Excel download', [tb.rows.length - rows.length])), x, y + 11);
			y += 14;
		}
		return y;
	}

	async export_ppt() {
		const pptx = new window.PptxGenJS();
		pptx.layout = 'LAYOUT_WIDE';     // 13.33 × 7.5 in
		pptx.title = __('Pathways Recruitment Analytics');
		const sc = this.scope_text();
		const rep = this.report();
		const NAVY = '1F4E79', TEXT = '1A2B3C', MUTED = '5B6B7B', FONT = 'Calibri';
		const foot = (s) => s.addText(`${__('Pathways Recruitment Analytics')} · ${sc.unit} · ${sc.dates}`,
			{ x: 0.4, y: 7.05, w: 9, h: 0.3, fontSize: 9, color: MUTED, fontFace: FONT });
		const hex = (c) => String(c || '#2A78D6').replace('#', '').toUpperCase();

		let s = pptx.addSlide();
		s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 3.2, fill: { color: NAVY } });
		s.addText(__('Pathways Recruitment Analytics'), { x: 0.6, y: 1.2, w: 12, h: 0.9, fontSize: 36, bold: true, color: 'FFFFFF', fontFace: FONT });
		s.addText(`${sc.unit} · ${sc.preset} · ${sc.dates}`, { x: 0.6, y: 2.1, w: 12, h: 0.6, fontSize: 18, color: 'DCE6F2', fontFace: FONT });
		s.addText(`${__('Analytics & Hiring Funnel')} · ${__('Offer Stage Analytics')}`, { x: 0.6, y: 3.6, w: 12, h: 0.5, fontSize: 16, color: TEXT, fontFace: FONT });
		s.addText(`${__('Generated')} ${frappe.datetime.now_datetime().slice(0, 16)}`, { x: 0.6, y: 6.6, w: 6, h: 0.4, fontSize: 11, color: MUTED, fontFace: FONT });

		for (const part of rep) {
			s = pptx.addSlide();
			s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 1.15, fill: { color: NAVY } });
			s.addText(part.title, { x: 0.4, y: 0.2, w: 12.5, h: 0.75, fontSize: 26, bold: true, color: 'FFFFFF', fontFace: FONT });
			part.kpis.forEach((k, i) => {
				const x = 0.4 + (i % 3) * 4.2, y = 1.6 + Math.floor(i / 3) * 2.6;
				s.addShape(pptx.ShapeType.rect, { x, y, w: 4, h: 2.3, fill: { color: 'FFFFFF' }, line: { color: 'DDE3EA', width: 1 } });
				s.addShape(pptx.ShapeType.rect, { x, y, w: 4, h: 0.07, fill: { color: hex(k.color) }, line: { color: hex(k.color), width: 0 } });
				s.addText(String(k.label).toUpperCase(), { x: x + 0.2, y: y + 0.2, w: 3.6, h: 0.4, fontSize: 11, color: MUTED, fontFace: FONT });
				s.addText(String(k.value), { x: x + 0.2, y: y + 0.65, w: 3.6, h: 0.8, fontSize: 30, bold: true, color: TEXT, fontFace: FONT, fit: 'shrink' });
				s.addText(k.sub || '', { x: x + 0.2, y: y + 1.5, w: 3.6, h: 0.6, fontSize: 11, color: MUTED, fontFace: FONT });
			});
			foot(s);

			for (const sp of part.specs) {
				s = pptx.addSlide();
				s.addShape(pptx.ShapeType.rect, { x: 0, y: 0, w: 13.33, h: 0.08, fill: { color: NAVY } });
				s.addText(`${sp.no}. ${sp.title}`, { x: 0.4, y: 0.25, w: 12.5, h: 0.6, fontSize: 24, bold: true, color: NAVY, fontFace: FONT });
				s.addText(this.about_file(sp), { x: 0.4, y: 0.85, w: 12.5, h: 0.6, fontSize: 12, color: TEXT, fontFace: FONT, valign: 'top' });
				if (sp.empty) s.addText(sp.empty, { x: 0.4, y: 2.5, w: 8, h: 0.6, fontSize: 14, color: MUTED, fontFace: FONT });
				else this.ppt_chart(pptx, s, sp, { x: 0.4, y: 1.55, w: 8.3, h: 5.3 }, hex, FONT);
				const side = [];
				if (sp.point) side.push({ text: __('Key point') + '\n', options: { bold: true, color: NAVY, fontSize: 13 } },
					{ text: sp.point + '\n\n', options: { color: TEXT, fontSize: 12 } });
				side.push({ text: __('How it is counted') + '\n', options: { bold: true, color: NAVY, fontSize: 11 } },
					{ text: sp.how, options: { color: MUTED, fontSize: 10 } });
				s.addText(side, { x: 9.0, y: 1.6, w: 3.95, h: 5.2, valign: 'top', fontFace: FONT, fit: 'shrink' });
				foot(s);
				if (sp.table && sp.table.rows.length && ['dist', 'tth', 'regavg', 'most', 'least', 'age', 'rec', 'o_status', 'o_gender', 'o_cycle', 'o_location', 'o_source', 'o_dept'].includes(sp.id)) {
					const per = 14, limit = ['rec', 'o_source', 'o_dept'].includes(sp.id) ? 70 : 14;
					for (let i = 0; i < Math.min(sp.table.rows.length, limit); i += per) {
						const ts = pptx.addSlide();
						ts.addText(`${sp.no}. ${sp.title} – ${__('numbers')}`, { x: 0.4, y: 0.25, w: 12.5, h: 0.6, fontSize: 22, bold: true, color: NAVY, fontFace: FONT });
						const head = sp.table.head.map(h => ({ text: h, options: { bold: true, color: 'FFFFFF', fill: { color: '1F3A5A' } } }));
						const body = sp.table.rows.slice(i, i + per).map(r => r.map(v => ({ text: this.cell_txt(v) })));
						if (sp.table.foot && i + per >= Math.min(sp.table.rows.length, limit)) body.push(sp.table.foot.map(v => ({ text: this.cell_txt(v), options: { bold: true } })));
						ts.addTable([head].concat(body), { x: 0.4, y: 1.0, w: 12.5, fontSize: 11, fontFace: FONT, color: TEXT,
							border: { type: 'solid', color: 'DDE3EA', pt: 0.75 }, autoPage: false });
						foot(ts);
					}
				}
			}
		}
		await pptx.writeFile({ fileName: this.file_name('pptx') });
	}

	// The spec as a native PowerPoint chart (editable in PowerPoint).
	ppt_chart(pptx, slide, sp, box, hex, FONT) {
		const labels = sp.cats.map(c => String(c.label));
		const base = Object.assign({}, box, { fontFace: FONT, catAxisLabelFontSize: 11, valAxisLabelFontSize: 10, dataLabelFontSize: 10,
			showLegend: (sp.series || []).length > 1 || sp.type === 'donut', legendPos: 'b', legendFontSize: 11,
			valGridLine: { color: 'E4E9EF', size: 0.5 }, catGridLine: { style: 'none' } });
		if (sp.type === 'donut') {
			const data = [{ name: sp.title, labels, values: sp.values.map(v => v[0] || 0) }];
			slide.addChart(pptx.charts.DOUGHNUT, data, Object.assign(base, { holeSize: 55, showPercent: true, showValue: false,
				chartColors: sp.cats.map(c => hex(c.color)), legendPos: 'r', dataLabelColor: 'FFFFFF' }));
			return;
		}
		const data = sp.series.map((se, j) => ({ name: se.label, labels, values: sp.values.map(r => (r[j] === null || r[j] === undefined) ? 0 : r[j]) }));
		const colors = sp.series.map(se => hex(se.color));
		const horiz = sp.type === 'hbars';
		const many = labels.length > 20;
		slide.addChart(pptx.charts.BAR, data, Object.assign(base, {
			barDir: horiz ? 'bar' : 'col', barGrouping: sp.stacked ? 'stacked' : 'clustered', chartColors: colors,
			showValue: !many, dataLabelPosition: sp.stacked ? 'ctr' : 'outEnd', dataLabelColor: sp.stacked ? 'FFFFFF' : '1A2B3C',
			catAxisOrientation: horiz ? 'maxMin' : 'minMax', barGapWidthPct: 60,
			catAxisLabelFrequency: many ? Math.ceil(labels.length / 14) : 1
		}));
	}
}

const POD_INS_CSS = `
.pins { --pins-navy:#1F4E79; --pins-head:#1F3A5A; container-type:inline-size; container-name:pins; }
.pins.is-loading .pins-body { opacity:.55; pointer-events:none; transition:opacity .15s; }
.pins-bar { display:flex; align-items:center; gap:12px; flex-wrap:wrap; background:var(--bg); border:1px solid var(--border); border-radius:12px; padding:10px 14px; margin-bottom:14px; box-shadow:var(--shadow); }
.pins-seg { display:inline-flex; border:1px solid var(--border); border-radius:8px; overflow:hidden; }
.pins-preset { border:0; border-right:1px solid var(--border); background:var(--bg); color:var(--text-2); padding:6px 12px; font-size:13px; font-weight:500; cursor:pointer; white-space:nowrap; }
.pins-preset:last-child { border-right:0; }
.pins-preset:hover { background:var(--hover); }
.pins-preset.is-on { background:var(--pins-navy); color:#fff; }
:root[data-theme="dark"] .pins-preset.is-on { background:var(--brand); }
.pins-custom { display:flex; gap:6px; align-items:center; }
.pins-date-l { display:flex; align-items:center; gap:6px; margin:0; font-size:12.5px; color:var(--muted); font-weight:600; }
.pins-custom input, .pins-unit { border:1px solid var(--border); border-radius:8px; padding:4px 10px; font-size:13px; background:var(--bg); color:var(--text); height:32px; }
.pins-unit-l { display:flex; gap:8px; align-items:center; margin:0; font-size:12.5px; color:var(--muted); font-weight:600; }
.pins-unit { min-width:210px; }
.pins-dl-l { font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--muted); font-weight:700; margin-left:4px; }
.pins-btn { display:inline-flex; align-items:center; gap:7px; border:1px solid var(--border); background:var(--bg); color:var(--text); border-radius:8px; padding:6px 13px; font-size:13.5px; font-weight:600; cursor:pointer; white-space:nowrap; }
.pins-btn:hover { border-color:var(--pins-navy); color:var(--pins-navy); }
:root[data-theme="dark"] .pins-btn:hover { border-color:var(--link); color:var(--link); }
.pins-btn.is-busy { opacity:.6; cursor:progress; }
.pins-btn-sm { padding:4px 10px; font-size:12.5px; font-weight:600; }
.pins-icon-btn { padding:6px 8px; }
.pins-parts { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; margin:0 0 14px; }
.pins-parts-t, .pins-dl { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
.pins-part { border:1px solid var(--border); background:var(--bg); padding:8px 18px; font-size:14px; font-weight:600; color:var(--text-2); border-radius:8px; cursor:pointer; }
.pins-part:hover { border-color:var(--pins-navy); }
.pins-part.is-on { background:var(--pins-navy); border-color:var(--pins-navy); color:#fff; }
:root[data-theme="dark"] .pins-part.is-on { background:var(--brand); border-color:var(--brand); }
.pins-banner { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; background:linear-gradient(90deg, #1F4E79, #2A609A); color:#fff; border-radius:12px; padding:18px 22px; margin-bottom:14px; }
.pins-banner-t { font-size:21px; font-weight:700; letter-spacing:-.01em; }
.pins-banner-s { font-size:13.5px; opacity:.9; margin-top:4px; }
.pins-banner-l { font-size:12.5px; opacity:.75; margin-top:6px; max-width:900px; }
.pins-banner-hint { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin-top:10px; font-size:12.5px; background:rgba(255,255,255,.12); border-radius:8px; padding:6px 10px; width:fit-content; }
.pins-banner-hint .pins-btn { background:#fff; color:#1F4E79; border-color:#fff; }
.pins-empty { display:flex; flex-direction:column; align-items:center; justify-content:center; gap:10px; min-height:160px; color:var(--muted); font-size:13px; text-align:center; padding:16px; }
.pins-banner-u { font-size:12.5px; opacity:.8; white-space:nowrap; }
.pins-lead { margin:0 0 12px; color:var(--text-2); font-size:13.5px; }
.pins-kpis { display:grid; grid-template-columns:repeat(6, minmax(0,1fr)); gap:12px; margin-bottom:16px; }
.pins-kpi { background:var(--bg); border:1px solid var(--border); border-top:3px solid var(--k); border-radius:10px; padding:12px 14px 12px; min-height:112px; display:flex; flex-direction:column; }
.pins-kpi.is-click { cursor:pointer; }
.pins-kpi.is-click:hover, .pins-kpi.is-click:focus-visible { box-shadow:0 4px 14px rgba(16,24,40,.08); outline:none; }
.pins-kpi-l { display:flex; align-items:center; gap:6px; font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--muted); font-weight:700; }
.pins-kpi-v { font-size:24px; font-weight:700; color:var(--text); font-variant-numeric:tabular-nums; margin-top:8px; line-height:1.15; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pins-kpi-s { margin-top:6px; font-size:12.5px; color:var(--muted); line-height:1.4; }
.pins-grid { display:grid; grid-template-columns:repeat(6, minmax(0,1fr)); gap:16px; }
.pins-card { grid-column:span 3; background:var(--bg); border:1px solid var(--border); border-radius:12px; padding:16px 18px; display:flex; flex-direction:column; gap:10px; min-width:0; }
.pins-card.is-third { grid-column:span 2; }
.pins-card.is-full { grid-column:1 / -1; }
.pins-card-h { display:flex; align-items:flex-start; gap:12px; }
.pins-card-tt { flex:1; min-width:0; }
.pins-card-t { display:flex; align-items:center; gap:9px; font-size:15.5px; font-weight:700; color:var(--text); }
.pins-card-t .pod-info { margin-left:2px; }
.pins-no { display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; border-radius:6px; background:var(--pins-navy); color:#fff; font-size:12px; font-weight:700; flex:none; }
.pins-card-sub { font-size:12.5px; color:var(--muted); margin-top:3px; line-height:1.45; }
.pins-legend { display:flex; flex-wrap:wrap; justify-content:flex-end; gap:6px 14px; font-size:12.5px; color:var(--text-2); max-width:55%; }
.pins-legend span { display:inline-flex; align-items:center; gap:6px; white-space:nowrap; }
.pins-dot { display:inline-block; width:10px; height:10px; border-radius:2px; margin-right:7px; vertical-align:-1px; flex:none; }
.pins-card-b { display:flex; flex-direction:column; gap:12px; min-width:0; flex:1; }
.pins-chart { width:100%; }
.pins-chart .pins-svg { width:100%; height:auto; display:block; }
.pins-donut-w .pins-svg { max-width:560px; }
.pins-note { font-size:12.5px; line-height:1.5; color:var(--muted); border-top:1px solid var(--border-soft); padding-top:8px; }
.pins-note b { color:var(--text); }
.pins-tbl-wrap { overflow:auto; border:1px solid var(--border); border-radius:8px; }
.pins-tbl-wrap.is-tall { max-height:440px; }
.pins-tbl { width:100%; border-collapse:collapse; font-size:13px; }
.pins-tbl th { position:sticky; top:0; background:var(--pins-head); color:#fff; font-weight:600; font-size:12px; text-align:left; padding:9px 10px; white-space:normal; vertical-align:bottom; z-index:1; }
.pins-tbl td { padding:8px 10px; border-bottom:1px solid var(--border-soft); color:var(--text); white-space:nowrap; max-width:300px; overflow:hidden; text-overflow:ellipsis; }
.pins-tbl tbody tr:nth-child(even) td { background:var(--bg-soft); }
.pins-tbl td:first-child { font-weight:600; }
.pins-tbl tfoot td { font-weight:700; border-top:2px solid var(--border); border-bottom:0; background:var(--bg); }
.pins-tbl .n { text-align:right; font-variant-numeric:tabular-nums; }
.pins-tbl td.n .pins-cv { display:block; }
.pins-tbl .pins-cs { display:block; color:var(--muted); font-size:11px; font-weight:400; }
.pins-tbl tr.is-click { cursor:pointer; }
.pins-tbl tr.is-click:hover td, .pins-tbl tr.is-click:focus-visible td { background:var(--hover); outline:none; }
.pins-stats { display:grid; grid-template-columns:repeat(auto-fit, minmax(118px,1fr)); gap:8px; }
.pins-stats-6 { grid-template-columns:repeat(3, minmax(0,1fr)); gap:6px; }
.pins-stat { text-align:left; border:1px solid var(--border); border-top:3px solid var(--c, var(--border)); border-radius:8px; padding:8px 10px; background:var(--bg); display:flex; flex-direction:column; min-width:0; }
.pins-stat.is-click { cursor:pointer; font:inherit; }
.pins-stat.is-click:hover { border-color:var(--pins-navy); }
.pins-stat span { font-size:11.5px; color:var(--muted); font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pins-stat b { font-size:18px; color:var(--text); font-variant-numeric:tabular-nums; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pins-stat small { color:var(--muted); font-size:11.5px; }
.pins-rank { display:flex; flex-direction:column; gap:10px; }
.pins-rank-r { display:grid; grid-template-columns:28px minmax(0,1fr) auto 12px; gap:12px; align-items:center; text-align:left; width:100%; border:1px solid var(--border); border-radius:10px; background:var(--bg); padding:11px 14px; cursor:pointer; font:inherit; color:inherit; }
.pins-rank-r:hover, .pins-rank-r:focus-visible { border-color:var(--pins-navy); box-shadow:0 2px 10px rgba(16,24,40,.06); outline:none; }
.pins-rank-no { width:26px; height:26px; border-radius:50%; color:#fff; font-size:12.5px; font-weight:700; display:inline-flex; align-items:center; justify-content:center; }
.pins-rank-m { display:flex; flex-direction:column; gap:4px; min-width:0; }
.pins-rank-m b { font-size:13.5px; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pins-rank-m small { font-size:12px; color:var(--muted); line-height:1.35; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
.pins-rank-m small b { font-size:12px; color:var(--text); }
.pins-rank-bar { height:5px; border-radius:3px; background:var(--border-soft); overflow:hidden; }
.pins-rank-bar i { display:block; height:100%; border-radius:3px; }
.pins-rank-v { text-align:right; display:flex; flex-direction:column; }
.pins-rank-v b { font-size:16px; color:var(--text); font-variant-numeric:tabular-nums; }
.pins-rank-v small { font-size:11.5px; color:var(--muted); }
.pins-rank-go { color:var(--muted); font-size:18px; }
.pins-more { align-self:flex-start; }
.pins-chips { display:flex; flex-wrap:wrap; gap:8px; }
.pins-chip { border:1px solid var(--border); border-left:3px solid var(--c); border-radius:6px; padding:5px 10px; font-size:12.5px; color:var(--text-2); }
.pins-chip b { font-size:17px; color:var(--text); margin-right:4px; }
.pins-cyc { display:flex; flex-direction:column; gap:12px; padding-top:4px; }
.pins-cyc-r { display:grid; grid-template-columns:170px minmax(0,1fr) 120px; gap:14px; align-items:center; cursor:pointer; border-radius:6px; }
.pins-cyc-r:hover .pins-cyc-track, .pins-cyc-r:focus-visible .pins-cyc-track { box-shadow:0 0 0 2px var(--border); }
.pins-cyc-r:focus-visible { outline:none; }
.pins-cyc-u { font-size:13.5px; font-weight:600; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pins-cyc-u .pins-dot { border-radius:50%; }
.pins-cyc-track { display:flex; align-items:center; height:28px; background:var(--bg-soft); border:1px solid var(--border-soft); border-radius:6px; overflow:hidden; }
.pins-cyc-fill { display:flex; align-items:center; justify-content:flex-end; height:100%; border-radius:5px; background:linear-gradient(90deg, color-mix(in srgb, var(--c) 45%, #fff), var(--c)); flex:none; }
.pins-cyc-fill b { color:#fff; font-size:12.5px; padding:0 9px; white-space:nowrap; }
.pins-cyc-out b { color:var(--text); font-size:12.5px; padding:0 8px; white-space:nowrap; }
.pins-cyc-n { font-size:12.5px; color:var(--muted); text-align:right; display:flex; flex-direction:column; }
.pins-cyc-n small { font-size:11.5px; }
.pins-cyc-axis { display:grid; grid-template-columns:170px minmax(0,1fr) 120px; gap:14px; }
.pins-cyc-ticks { display:flex; justify-content:space-between; font-size:11px; color:var(--muted); border-top:1px solid var(--border); padding-top:4px; }
.pins-cyc-ticks i { font-style:normal; }
.pins-all { display:grid; grid-template-columns:minmax(0,1fr); gap:10px 32px; }
@container pins (min-width: 900px) { .pins-all.is-two { grid-template-columns:minmax(0,1fr) minmax(0,1fr); } }
.pins-all-h, .pins-all-r { display:grid; grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) 78px 84px; gap:10px; align-items:center; }
.pins-all-h { font-size:11px; letter-spacing:.06em; text-transform:uppercase; color:var(--text-2); font-weight:700; padding:0 4px 6px; border-bottom:1px solid var(--border); margin-bottom:2px; }
.pins-all-h span:nth-child(n+3), .pins-all-a, .pins-all-o { text-align:right; }
.pins-all-r { padding:5px 4px; border-radius:6px; border-bottom:1px solid var(--bg-soft); }
.pins-all-r[data-cat] { cursor:pointer; }
.pins-all-r[data-cat]:hover, .pins-all-r[data-cat]:focus-visible { background:var(--hover); outline:none; }
.pins-all-n { font-size:13px; line-height:1.3; color:var(--text); overflow-wrap:anywhere; }
.pins-all-n small { margin-left:6px; font-size:11px; color:var(--muted); white-space:nowrap; }
.pins-all-a { font-size:13px; color:var(--text-2); font-variant-numeric:tabular-nums; }
.pins-all-o { font-variant-numeric:tabular-nums; white-space:nowrap; }
.pins-all-o b { font-size:13px; color:var(--text); }
.pins-all-o small { display:inline-block; min-width:34px; margin-left:6px; font-size:11px; color:var(--muted); }
.pins-all-r.is-zero .pins-all-n, .pins-all-r.is-zero .pins-all-o b { color:var(--muted); }
.pins-all-f { margin-top:10px; font-size:12px; color:var(--muted); }
.pins-loc { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1.25fr); gap:28px; align-items:start; }
.pins-loc-map .pod-india { max-width:560px; margin:0 auto; }
.pins-loc-h { font-size:12px; letter-spacing:.06em; text-transform:uppercase; color:var(--text-2); font-weight:700; margin-bottom:6px; }
.pins-loc-r { display:grid; grid-template-columns:18px minmax(0,220px) minmax(0,1fr) 92px; gap:10px; align-items:center; padding:6px 4px; border-radius:6px; cursor:pointer; }
.pins-loc-r:hover, .pins-loc-r:focus-visible { background:var(--hover); outline:none; }
.pins-loc-badge i { display:inline-flex; width:16px; height:16px; align-items:center; justify-content:center; font-size:10px; font-style:normal; font-weight:700; color:var(--muted); background:var(--bg-soft); border:1px solid var(--border); border-radius:3px; }
.pins-loc-n { font-size:13px; color:var(--text); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
.pins-loc-bar { display:flex; height:14px; border-radius:2px; overflow:hidden; }
.pins-loc-bar i { display:block; height:100%; }
.pins-loc-v { display:flex; justify-content:flex-end; gap:10px; align-items:baseline; }
.pins-loc-v b { font-size:13.5px; color:var(--text); font-variant-numeric:tabular-nums; }
.pins-loc-v small { font-size:11.5px; color:var(--muted); min-width:38px; text-align:right; }
.pins-rec-bar { display:flex; align-items:center; justify-content:space-between; gap:12px; flex-wrap:wrap; }
.pins-rec-bar label { display:flex; align-items:center; gap:8px; margin:0; font-size:12.5px; color:var(--muted); font-weight:600; }
.pins-rec-bar select { border:1px solid var(--border); border-radius:8px; padding:3px 8px; font-size:13px; background:var(--bg); color:var(--text); height:30px; }
.pins-link { color:var(--link); font-weight:600; }
.pins-pill { display:inline-block; border:1px solid var(--border); background:var(--bg-soft); border-radius:10px; padding:1px 9px; font-size:11.5px; color:var(--text-2); font-weight:500; }
.pins-hbar { display:inline-block; width:56px; height:5px; border-radius:3px; background:var(--border-soft); margin-right:8px; vertical-align:middle; overflow:hidden; }
.pins-hbar i { display:block; height:100%; background:var(--pins-navy); border-radius:3px; }
.pins-good { color:#2F7D4F; font-weight:700; }
.pins-pop-bar { display:flex; align-items:center; gap:10px; margin:10px 0 8px; flex-wrap:wrap; }
.pins-pop-bar .pins-q { max-width:320px; }
.pins-pop-bar .pins-open { margin-left:auto; }
.pins-card.is-third .pins-card-h { flex-wrap:wrap; }
.pins-card.is-third .pins-legend { max-width:none; justify-content:flex-start; }
.pins-card.is-third .pins-tbl th, .pins-card.is-third .pins-tbl td { padding:7px 6px; font-size:12px; }
.pins-card.is-third .pins-tbl { table-layout:fixed; }
.pins-card.is-third .pins-tbl th { font-size:11px; }
.pins-card.is-third .pins-tbl th:first-child { width:34%; }
.pins-card.is-third .pins-tbl td { overflow:hidden; text-overflow:ellipsis; }
.pins-card.is-third .pins-tbl th:first-child, .pins-card.is-third .pins-tbl td:first-child { padding-left:9px; }
@container pins (max-width: 1000px) { .pins-kpis { grid-template-columns:repeat(3, minmax(0,1fr)); } .pins-card.is-third { grid-column:span 3; } }
@container pins (max-width: 900px) { .pins-card, .pins-card.is-third { grid-column:1 / -1; } .pins-loc { grid-template-columns:minmax(0,1fr); } .pins-legend { max-width:none; justify-content:flex-start; } .pins-card-h { flex-wrap:wrap; } }
@container pins (max-width: 560px) { .pins-kpis { grid-template-columns:repeat(2, minmax(0,1fr)); } .pins-unit { min-width:0; } .pins-cyc-r, .pins-cyc-axis { grid-template-columns:110px minmax(0,1fr) 80px; } .pins-loc-r { grid-template-columns:18px minmax(0,130px) minmax(0,1fr) 80px; } }
@media (prefers-reduced-motion: reduce) { .pins.is-loading .pins-body { transition:none; } }
`;
