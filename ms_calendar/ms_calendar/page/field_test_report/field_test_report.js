// Field Test Report — /desk/field-test-report
//
// One row per Field candidate, showing their latest written test in either
// Written Test Mode —
//   Online  = "Field Meritrac Test URL" + "Field MeritTrac Test Result"
//   Offline = "Field Offline Test URL" + "Field Offline Result"
//   CBT     = "Field Meritrac Test URL" rows with Test Mode CBT (venue test) + their MeritTrac results
//
// Layout (top to bottom): header → filters → summary strip (5 figures) →
// score bands (one bar with the 25% / 40% cut-offs) → needs attention
// (only items with a count) → breakdown (tabs: test batch, sub unit,
// subject, role, mode, test section; search + CSV) → data (tabs:
// candidates, tests sent, results; one search; CSV / Excel).
//
// Every figure, bar part and table number opens a centred drilldown;
// clicking a candidate opens their full test detail. All numbers come from
// ONE permission-scoped server call (get_dashboard_data). Every value
// rendered into HTML goes through esc().

const FTR_API = 'ms_calendar.ms_calendar.page.field_test_report.field_test_report.';
const FTR_STORE_KEY = 'ftr-filters-v1';

// Written Test Mode colours (always shown with the mode name beside them)
const FTR_MODES = [{ key: 'Online', color: '#1F5FA6' }, { key: 'Offline', color: '#D2691E' }, { key: 'CBT', color: '#7B3FA0' }];
// "12 online, 3 offline, 2 CBT" (modes with none left out, except online / offline)
const ftr_mode_split = (rows) => {
	const n = (m) => rows.filter(r => r.mode === m).length;
	const parts = [__('{0} online', [n('Online')]), __('{0} offline', [n('Offline')])];
	if (n('CBT')) parts.push(__('{0} CBT', [n('CBT')]));
	return parts.join(', ');
};
// Test states that count as missed / still ahead / waiting for a result
const FTR_MISSED = ['Not attempted', 'Absent'];
const FTR_AHEAD = ['Upcoming', 'Window open', 'Test today'];
const FTR_PENDING = ['Result pending'];

// Score bands — Question Paper Master: 40% & above / 25% – 39.5% / below 25%.
const FTR_BANDS = [
	{ key: '40% & above', color: '#0ca30c', icon: '✓' },
	{ key: '25% – 39.5%', color: '#c98500', icon: '≈' },
	{ key: 'Below 25%', color: '#d03b3b', icon: '✕' }
];

// Application statuses shown as a red pill.
const FTR_NEGATIVE = /reject|regret|not selected|no show|blocklist|on hold/i;

frappe.pages['field-test-report'].on_page_load = function (wrapper) {
	const page = frappe.ui.make_app_page({
		parent: wrapper,
		title: __('Field Test Report'),
		single_column: true
	});
	new FieldTestReport(page, wrapper);
};

class FieldTestReport {
	constructor(page, wrapper) {
		this.page = page;
		this.wrapper = wrapper;
		this.$root = $(wrapper).find('.page-content');
		this.rows = [];
		this.data = null;
		this.ms = {};
		this.render_shell();
		this.load(this.read_saved());
	}

	// ── helpers ────────────────────────────────────────────────────────────
	esc(v) { return frappe.utils.escape_html(v === null || v === undefined ? '' : String(v)); }
	fmt_date(d) { return d ? frappe.datetime.str_to_user(d) : ''; }
	fmt_dt(d) { return d ? moment(d).format('DD MMM YYYY, h:mm A') : ''; }
	pct(a, b) { return b ? Math.round((a / b) * 100) : 0; }
	num(v) { return v === null || v === undefined || v === '' ? '' : String(Math.round(v * 10) / 10); }
	avg(arr) { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null; }
	band_of(key) { return FTR_BANDS.find(b => b.key === key); }

	read_saved() {
		try {
			const saved = JSON.parse(localStorage.getItem(FTR_STORE_KEY) || 'null');
			// Dates are never remembered — the page always opens on all dates.
			if (saved) { saved.from_date = null; saved.to_date = null; }
			return saved;
		} catch (e) { return null; }
	}
	save_filters(f) {
		try { localStorage.setItem(FTR_STORE_KEY, JSON.stringify(Object.assign({}, f, { from_date: null, to_date: null }))); } catch (e) { /* private mode etc. */ }
	}

	// ── layout ─────────────────────────────────────────────────────────────
	render_shell() {
		this.$root.html(`
			<style>${FTR_CSS}</style>
			<div class="ftr-root">
				<header class="ftr-head">
					<div>
						<h2 class="ftr-title">${__('Field Test Report')}</h2>
						<div class="ftr-sub" id="ftr-sub">${__('Loading…')}</div>
					</div>
					<div class="ftr-alltime" id="ftr-alltime"></div>
				</header>

				<div class="ftr-filters">
					<div class="ftr-presets">
						${[['week', __('This week')], ['month', __('This month')], ['last30', __('Last 30 days')],
							['last90', __('Last 90 days')], ['year', __('This year')], ['all', __('All dates')]]
							.map(([k, l]) => `<button class="ftr-preset" data-p="${k}">${l}</button>`).join('')}
						<span class="ftr-muted ftr-presets-note">${__('Test date is the day the test was taken, otherwise the online window start or offline test date')}</span>
					</div>
					<div class="ftr-filter-row">
						<div class="ftr-f"><label>${__('Test date from')}</label><input type="date" id="ftr-from"></div>
						<div class="ftr-f"><label>${__('Test date to')}</label><input type="date" id="ftr-to"></div>
						<div class="ftr-f"><label>${__('Written test mode')}</label><div class="ftr-ms" id="ftr-ms-mode" data-placeholder="${__('Online, offline and CBT')}"></div></div>
						<div class="ftr-f"><label>${__('Sub unit')}</label><div class="ftr-ms" id="ftr-ms-dept" data-placeholder="${__('All sub units')}"></div></div>
						<div class="ftr-f"><label>${__('Role')}</label><div class="ftr-ms" id="ftr-ms-role" data-placeholder="${__('All roles')}"></div></div>
						<div class="ftr-f"><label>${__('Subject')}</label><div class="ftr-ms" id="ftr-ms-subject" data-placeholder="${__('All subjects')}"></div></div>
						<div class="ftr-f"><label>${__('Application status')}</label><div class="ftr-ms" id="ftr-ms-status" data-placeholder="${__('All statuses')}"></div></div>
						<div class="ftr-f" title="${__('Day the test link / offline test / result was created')}"><label>${__('Test created from')}</label><input type="date" id="ftr-cfrom"></div>
						<div class="ftr-f" title="${__('Day the test link / offline test / result was created')}"><label>${__('Test created to')}</label><input type="date" id="ftr-cto"></div>
						<div class="ftr-f"><label>${__('Created by')}</label><div class="ftr-ms" id="ftr-ms-owner" data-placeholder="${__('Anyone')}"></div></div>
						<div class="ftr-f ftr-f-btns">
							<button class="btn btn-primary btn-sm" id="ftr-apply">${__('Apply')}</button>
							<button class="btn btn-default btn-sm" id="ftr-reset">${__('Reset')}</button>
						</div>
					</div>
				</div>

				<section class="ftr-summary" id="ftr-summary"></section>

				<div class="ftr-pair">
					<section class="ftr-panel">
						<div class="ftr-panel-head">
							<div>
								<div class="ftr-panel-title">${__('Score bands')}</div>
								<div class="ftr-panel-sub" id="ftr-band-sub"></div>
							</div>
						</div>
						<div class="ftr-panel-body" id="ftr-bands"></div>
						<div class="ftr-panel-body ftr-modes" id="ftr-modes"></div>
					</section>
					<section class="ftr-panel">
						<div class="ftr-panel-head">
							<div>
								<div class="ftr-panel-title">${__('By subject')}</div>
								<div class="ftr-panel-sub" id="ftr-subj-sub"></div>
							</div>
							<input type="search" class="ftr-search ftr-search-sm" id="ftr-subj-search" placeholder="${__('Find a subject')}">
						</div>
						<div class="ftr-panel-body" id="ftr-subjects"></div>
					</section>
				</div>

				<section class="ftr-panel ftr-attention" id="ftr-attention"></section>

				<section class="ftr-panel">
					<div class="ftr-panel-head">
						<div>
							<div class="ftr-panel-title">${__('Breakdown')}</div>
							<div class="ftr-panel-sub">${__('Click any number to see those candidates')}</div>
						</div>
						<div class="ftr-panel-tools">
							<input type="search" class="ftr-search" id="ftr-bd-search" placeholder="${__('Search this list')}">
							<button class="btn btn-default btn-xs" id="ftr-bd-export">${__('Export CSV')}</button>
						</div>
					</div>
					<div class="ftr-tabs-bar"><div class="ftr-tabs" id="ftr-bd-tabs" role="tablist"></div></div>
					<div class="ftr-table-scroll ftr-short" id="ftr-bd-table"></div>
				</section>

				<section class="ftr-panel">
					<div class="ftr-panel-head">
						<div>
							<div class="ftr-panel-title">${__('Data')}</div>
							<div class="ftr-panel-sub" id="ftr-data-sub"></div>
						</div>
						<div class="ftr-panel-tools">
							<input type="search" class="ftr-search" id="ftr-data-search" placeholder="${__('Search name, ID, subject, venue')}">
							<button class="btn btn-default btn-xs" id="ftr-data-csv">${__('Export CSV')}</button>
							<button class="btn btn-default btn-xs" id="ftr-data-xlsx" title="${__('Tests sent and results, one sheet each')}">${__('Download Excel')}</button>
						</div>
					</div>
					<div class="ftr-tabs-bar">
						<div class="ftr-tabs" id="ftr-data-tabs" role="tablist">
							<button data-t="cand" role="tab">${__('Candidates')} <span class="ftr-badge" data-n="cand">0</span></button>
							<button data-t="tests" role="tab">${__('Tests sent')} <span class="ftr-badge" data-n="tests">0</span></button>
							<button data-t="results" role="tab">${__('Results')} <span class="ftr-badge" data-n="results">0</span></button>
						</div>
						<span class="ftr-muted" id="ftr-data-count"></span>
					</div>
					<div class="ftr-table-scroll ftr-data" id="ftr-data-table"></div>
				</section>
			</div>
			<div class="ftr-tip" id="ftr-tip"></div>
		`);

		const $c = this.$root;
		this.ms.mode = this.make_multiselect($c.find('#ftr-ms-mode'));
		this.ms.owner = this.make_multiselect($c.find('#ftr-ms-owner'));
		this.ms.dept = this.make_multiselect($c.find('#ftr-ms-dept'));
		this.ms.role = this.make_multiselect($c.find('#ftr-ms-role'));
		this.ms.subject = this.make_multiselect($c.find('#ftr-ms-subject'));
		this.ms.status = this.make_multiselect($c.find('#ftr-ms-status'));

		$c.find('#ftr-apply').on('click', () => this.load(this.current_filters()));
		$c.find('#ftr-reset').on('click', () => {
			Object.values(this.ms).forEach(m => m.clear());
			$c.find('#ftr-from, #ftr-to, #ftr-cfrom, #ftr-cto').val('');
			try { localStorage.removeItem(FTR_STORE_KEY); } catch (e) { /* ignore */ }
			this.load(null);
		});
		// A preset is a single-value choice, so it applies straight away.
		$c.find('.ftr-preset').on('click', (e) => {
			const [from, to] = this.preset_range($(e.currentTarget).data('p'));
			$c.find('#ftr-from').val(from);
			$c.find('#ftr-to').val(to);
			this.load(this.current_filters());
		});
		$c.find('#ftr-from, #ftr-to, #ftr-cfrom, #ftr-cto').on('keydown', (e) => { if (e.key === 'Enter') this.load(this.current_filters()); });

		// Breakdown tabs + search
		this.bd_tab = 'batch';
		try { this.bd_tab = localStorage.getItem('ftr-bd-tab') || 'batch'; } catch (e) { /* ignore */ }
		$c.find('#ftr-bd-tabs').on('click', 'button', (e) => {
			this.bd_tab = String($(e.currentTarget).data('t'));
			try { localStorage.setItem('ftr-bd-tab', this.bd_tab); } catch (err) { /* ignore */ }
			$c.find('#ftr-bd-table').removeData('ftr-sort').removeData('ftr-dir');
			this.render_breakdown_panel();
		});
		$c.find('#ftr-subj-search').on('input', frappe.utils.debounce(() => this.render_subjects(), 150));
		$c.find('#ftr-bd-search').on('input', frappe.utils.debounce(() => this.render_breakdown_panel(), 200));
		$c.find('#ftr-bd-export').on('click', () => this.export_csv('field-test-by-' + this.bd_tab, this._bd_cols || [], this._bd_lines || []));

		// Data tabs + one search
		this.data_tab = 'cand';
		try { this.data_tab = ['cand', 'tests', 'results'].includes(localStorage.getItem('ftr-data-tab')) ? localStorage.getItem('ftr-data-tab') : 'cand'; } catch (e) { /* ignore */ }
		$c.find('#ftr-data-tabs').on('click', 'button', (e) => {
			this.data_tab = String($(e.currentTarget).data('t'));
			try { localStorage.setItem('ftr-data-tab', this.data_tab); } catch (err) { /* ignore */ }
			$c.find('#ftr-data-table').removeData('ftr-sort').removeData('ftr-dir');
			this.render_data();
		});
		$c.find('#ftr-data-search').on('input', frappe.utils.debounce(() => this.render_data(), 200));
		$c.find('#ftr-data-csv').on('click', () => {
			const t = this.data_tab;
			if (t === 'cand') this.export_csv('field-test-candidates-' + this.range_slug(), this.candidate_columns(), this.filtered_main_rows());
			else this.export_csv(`field-test-${t === 'tests' ? 'initiated' : 'results'}-${this.range_slug()}`, this.raw_columns(t), this.filtered_raw_rows(t));
		});
		$c.find('#ftr-data-xlsx').on('click', () => this.download_xlsx('both'));

		$(document).off('click.ftrMs').on('click.ftrMs', (e) => {
			if (!$(e.target).closest('.ftr-ms').length) $c.find('.ftr-ms.open').removeClass('open');
		});

		// One shared hover tooltip for the score band bar.
		const $tip = $c.find('#ftr-tip');
		$c.on('mouseenter', '[data-tip]', (e) => { $tip.html($(e.currentTarget).attr('data-tip')).addClass('show'); });
		$c.on('mousemove', '[data-tip]', (e) => { $tip.css({ left: e.clientX + 14, top: e.clientY + 14 }); });
		$c.on('mouseleave', '[data-tip]', () => $tip.removeClass('show'));
	}

	preset_range(p) {
		const fmt = (d) => moment(d).format('YYYY-MM-DD');
		const t = moment().startOf('day');
		switch (p) {
			case 'week': return [fmt(t.clone().startOf('isoWeek')), fmt(t.clone().endOf('isoWeek'))];
			case 'month': return [fmt(t.clone().startOf('month')), fmt(t.clone().endOf('month'))];
			case 'last30': return [fmt(t.clone().subtract(30, 'days')), fmt(t)];
			case 'last90': return [fmt(t.clone().subtract(90, 'days')), fmt(t)];
			case 'year': return [fmt(t.clone().startOf('year')), fmt(t.clone().endOf('year'))];
			default: return ['', ''];
		}
	}

	current_filters() {
		const $c = this.$root;
		return {
			from_date: $c.find('#ftr-from').val() || null,
			to_date: $c.find('#ftr-to').val() || null,
			modes: this.ms.mode.val(),
			created_from: $c.find('#ftr-cfrom').val() || null,
			created_to: $c.find('#ftr-cto').val() || null,
			created_by: this.ms.owner.val(),
			departments: this.ms.dept.val(),
			roles: this.ms.role.val(),
			subjects: this.ms.subject.val(),
			statuses: this.ms.status.val()
		};
	}

	// Same chip multiselect as the Field Interview Dashboard / Reports page
	// (search, Select all / Clear, checkbox list), so filters look and
	// behave alike across dashboards.
	make_multiselect($el, on_change) {
		const changed = () => { if (on_change) on_change(); };
		const esc = (v) => this.esc(v);
		const placeholder = $el.data('placeholder') || __('All');
		let options = [];
		// value → shown text (e.g. user id → full name); plain strings show as-is.
		let labels = {};
		const lab = (v) => labels[v] || v;
		let selected = [];
		$el.html(`
			<div class="ftr-ms-box"></div>
			<div class="ftr-ms-panel">
				<div class="ftr-ms-search"><input type="text" placeholder="${__('Search…')}"></div>
				<div class="ftr-ms-actions"><a class="ftr-ms-all">${__('Select all')}</a><a class="ftr-ms-none">${__('Clear')}</a></div>
				<div class="ftr-ms-list"></div>
			</div>`);
		const $box = $el.find('.ftr-ms-box');
		const $search = $el.find('.ftr-ms-search input');
		const $list = $el.find('.ftr-ms-list');

		const render_box = () => {
			$box.empty();
			if (!selected.length) { $box.append(`<span class="ftr-ms-ph">${esc(placeholder)}</span>`); return; }
			selected.slice(0, 2).forEach(v => $box.append(
				`<span class="ftr-ms-chip" title="${esc(v)}"><span class="txt">${esc(lab(v))}</span><span class="x" data-v="${esc(v)}">&times;</span></span>`));
			if (selected.length > 2) $box.append(`<span class="ftr-ms-more">+${selected.length - 2}</span>`);
		};
		const render_list = () => {
			const q = ($search.val() || '').toLowerCase();
			const matches = options.filter(v => v.toLowerCase().includes(q) || lab(v).toLowerCase().includes(q));
			$list.html(matches.length ? matches.map(v => `
				<label class="ftr-ms-opt"><input type="checkbox" data-v="${esc(v)}" ${selected.includes(v) ? 'checked' : ''}>
				<span>${esc(lab(v))}</span></label>`).join('') : `<div class="ftr-ms-empty">${__('No matches')}</div>`);
		};
		$box.on('click', (e) => {
			if ($(e.target).hasClass('x')) return;
			const open = $el.hasClass('open');
			$('.ftr-ms.open').removeClass('open');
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
		$el.find('.ftr-ms-all').on('click', (e) => {
			e.stopPropagation();
			const q = ($search.val() || '').toLowerCase();
			selected = [...new Set([...selected, ...options.filter(v => v.toLowerCase().includes(q) || lab(v).toLowerCase().includes(q))])];
			render_box(); render_list(); changed();
		});
		$el.find('.ftr-ms-none').on('click', (e) => { e.stopPropagation(); selected = []; render_box(); render_list(); changed(); });
		render_box();
		return {
			setOptions(opts) {
				labels = {};
				options = (opts || []).map(o => {
					if (o && typeof o === 'object') { labels[o.value] = o.label || o.value; return o.value; }
					return o;
				});
				selected = selected.filter(s => options.includes(s)); render_box(); },
			setVal(vals) { selected = (vals || []).filter(s => options.includes(s)); render_box(); },
			val() { return selected.slice(); },
			clear() { selected = []; render_box(); }
		};
	}

	// ── data ───────────────────────────────────────────────────────────────
	load(filters) {
		const $c = this.$root;
		const f = filters || {};
		const args = filters ? {
			from_date: f.from_date || null,
			to_date: f.to_date || null,
			modes: JSON.stringify(f.modes || []),
			created_from: f.created_from || null,
			created_to: f.created_to || null,
			created_by: JSON.stringify(f.created_by || []),
			departments: JSON.stringify(f.departments || []),
			roles: JSON.stringify(f.roles || []),
			subjects: JSON.stringify(f.subjects || []),
			statuses: JSON.stringify(f.statuses || [])
		} : {};
		$c.find('#ftr-apply').prop('disabled', true).text(__('Loading…'));
		this.skeleton();
		frappe.call({
			method: FTR_API + 'get_dashboard_data',
			args,
			callback: (r) => {
				this.data = r.message || {};
				this.rows = this.data.rows || [];
				// What the page now shows — the Excel download sends exactly these.
				this.applied = args;
				const o = this.data.options || {};
				this.ms.mode.setOptions(o.modes || []);
				this.ms.owner.setOptions(o.creators || []);
				this.ms.dept.setOptions(o.departments || []);
				this.ms.role.setOptions(o.roles || []);
				this.ms.subject.setOptions(o.subjects || []);
				this.ms.status.setOptions(o.statuses || []);
				if (filters) {
					this.ms.mode.setVal(f.modes); this.ms.owner.setVal(f.created_by);
					this.ms.dept.setVal(f.departments); this.ms.role.setVal(f.roles);
					this.ms.subject.setVal(f.subjects); this.ms.status.setVal(f.statuses);
					this.save_filters(f);
				}
				$c.find('#ftr-from').val(this.data.from_date);
				$c.find('#ftr-to').val(this.data.to_date);
				$c.find('#ftr-cfrom').val(this.data.created_from);
				$c.find('#ftr-cto').val(this.data.created_to);
				const fd = this.data.from_date, td = this.data.to_date;
				const range = fd && td ? __('{0} to {1}', [this.fmt_date(fd), this.fmt_date(td)])
					: fd ? __('From {0}', [this.fmt_date(fd)])
					: td ? __('Up to {0}', [this.fmt_date(td)])
					: __('All dates');
				$c.find('#ftr-sub').text(__('{0}, {1} candidates ({2}). Updated {3}', [range, this.rows.length, ftr_mode_split(this.rows), frappe.datetime.now_time()])
					+ (this.data.truncated ? ' · ' + __('showing the first 20,000 records') : ''));
				this.render_all();
			},
			always: () => {
				$c.find('#ftr-apply').prop('disabled', false).text(__('Apply'));
				$c.removeClass('ftr-refreshing');
				$c.find('.ftr-sk-box').remove();
				$c.find('[aria-busy]').removeAttr('aria-busy');
			}
		});
	}

	// Skeleton while the report loads (2026-12-30). First load: grey shapes in
	// place of the figures, bands, subjects and tables. Apply / date presets
	// after that: the old numbers stay and a shimmer runs over them.
	skeleton() {
		const $c = this.$root;
		if (this.data) { $c.addClass('ftr-refreshing'); return; }
		const bar = (w, h, extra = '') => `<span class="ftr-sk" style="width:${w};height:${h}px;${extra}"></span>`;
		const rows = (n, cols) => Array.from({ length: n }, () =>
			`<div class="ftr-sk-tr">${cols.map(w => bar(w, 12)).join('')}</div>`).join('');
		const box = (html) => `<div class="ftr-sk-box" aria-hidden="true">${html}</div>`;
		$c.find('#ftr-sub').html(bar('340px', 13, 'margin-top:4px'));
		$c.find('#ftr-alltime').html(box(`${bar('150px', 22)}${bar('120px', 22)}`));
		$c.find('#ftr-summary').attr('aria-busy', 'true').html(Array.from({ length: 5 }, () =>
			`<div class="ftr-fig ftr-sk-fig ftr-sk-box" aria-hidden="true"><div class="ftr-sk-head">${bar('55%', 12, 'opacity:.9')}</div>`
			+ `<div class="ftr-sk-body">${bar('45%', 34)}<span class="ftr-sk-rule"></span>${bar('85%', 11)}${bar('60%', 11)}</div></div>`).join(''));
		$c.find('#ftr-bands').html(box(`${bar('100%', 20)}<div class="ftr-sk-tr">${bar('22%', 13)}${bar('22%', 13)}${bar('22%', 13)}</div>`));
		$c.find('#ftr-modes').html(box(rows(2, ['14%', '70%'])));
		$c.find('#ftr-subjects').html(box(`${bar('100%', 30)}${rows(5, ['45%', '10%', '10%', '10%', '12%'])}`));
		$c.find('#ftr-bd-table').html(box(rows(4, ['30%', '15%', '15%', '15%'])));
		$c.find('#ftr-data-table').html(box(`${bar('100%', 30)}${rows(6, ['18%', '22%', '16%', '14%', '12%'])}`));
	}

	render_all() {
		this.render_alltime();
		this.render_summary();
		this.render_bands();
		this.render_modes();
		this.render_subjects();
		this.render_attention();
		this.render_breakdown_panel();
		this.render_data();
	}

	// ── header: all-time totals (ignore filters) ──────────────────────────
	render_alltime() {
		const at = this.data.all_time || {};
		const sent = (at.links || 0) + (at.offline_tests || 0) + (at.cbt_links || 0);
		const res = (at.results || 0) + (at.offline_results || 0) + (at.cbt_results || 0);
		this.$root.find('#ftr-alltime').html(`
			<div title="${this.esc(__('{0} online · {1} offline · {2} CBT', [at.links || 0, at.offline_tests || 0, at.cbt_links || 0]))}"><b>${sent}</b><span>${__('tests sent, all time')}</span></div>
			<div title="${this.esc(__('{0} online · {1} offline · {2} CBT', [at.results || 0, at.offline_results || 0, at.cbt_results || 0]))}"><b>${res}</b><span>${__('results, all time')}</span></div>`);
	}

	// ── summary strip ─────────────────────────────────────────────────────
	render_summary() {
		const R = this.rows;
		const invited = R.filter(r => r.links_sent);
		const links_total = invited.reduce((s, r) => s + r.links_sent, 0);
		const completed = R.filter(r => r.test_state === 'Completed');
		const missed = R.filter(r => FTR_MISSED.includes(r.test_state));
		const pending = R.filter(r => FTR_PENDING.includes(r.test_state));
		const ahead = R.filter(r => FTR_AHEAD.includes(r.test_state));
		const scored = R.filter(r => r.pct !== null && r.pct !== undefined);
		const avg = this.avg(scored.map(r => r.pct));
		const due = invited.filter(r => r.test_state === 'Completed' || FTR_MISSED.includes(r.test_state));
		const split = ftr_mode_split;
		const figs = [
			{ key: 'sent', label: __('Sent a test'), value: invited.length, note: __('{0} tests in total', [links_total]) + ', ' + split(invited), rows: invited, c: '#1F3A5F',  },
			{ key: 'done', label: __('Took the test'), value: completed.length,
				note: due.length ? __('{0}% turned up', [this.pct(completed.filter(r => r.links_sent).length, due.length)]) : __('No test due yet'), rows: completed, c: '#0B7A0B',
				share: due.length ? this.pct(completed.filter(r => r.links_sent).length, due.length) : null },
			{ key: 'missed', label: __('Did not take it'), value: missed.length, note: __('Missed the online window or absent'), rows: missed, c: '#B42318',
				share: due.length ? this.pct(missed.length, due.length) : null },
			{ key: 'wait', label: __('Waiting'), value: pending.length + ahead.length,
				note: __('{0} result pending, {1} test ahead', [pending.length, ahead.length]), rows: pending.concat(ahead), c: '#B7791F' },
			{ key: 'avg', label: __('Average score'), value: avg === null ? '—' : this.num(avg) + '%',
				note: __('{0} results', [scored.length]), rows: scored, c: '#1F5FA6' , share: avg === null ? null : Math.round(avg) }
		];
		this._figs = figs;
		this.$root.find('#ftr-summary').html(figs.map(f => `
			<button type="button" class="ftr-fig" data-k="${f.key}" style="--c:${f.c};" ${f.rows.length ? '' : 'disabled'}>
				<span class="ftr-fig-label">${this.esc(f.label)}</span>
				<span class="ftr-fig-value">${this.esc(f.value)}</span>
				<span class="ftr-fig-note">${this.esc(f.note)}</span>
			</button>`).join(''));
		this.$root.find('.ftr-fig').on('click', (e) => {
			const f = figs.find(x => x.key === $(e.currentTarget).data('k'));
			if (f && f.rows.length) this.open_drilldown(f.label, f.rows);
		});
	}

	// ── score bands: one 100% bar with the two cut-offs ───────────────────
	render_bands() {
		const scored = this.rows.filter(r => r.pct !== null && r.pct !== undefined);
		const $el = this.$root.find('#ftr-bands');
		const sel = this.data.thresholds || { select: 40, low: 25 };
		this.$root.find('#ftr-band-sub').text(__('Latest result per candidate. Selection needs {0}% or more.', [sel.select]));
		if (!scored.length) { $el.html(`<div class="ftr-empty">${__('No results in these filters yet.')}</div>`); return; }
		const parts = FTR_BANDS.map(b => ({ b, rows: scored.filter(r => r.band === b.key) }));
		$el.html(`
			<div class="ftr-band-bar">${parts.filter(p => p.rows.length).map(p => {
				const pc = this.pct(p.rows.length, scored.length);
				return `<button type="button" class="ftr-band-seg" data-k="${this.esc(p.b.key)}" style="flex:${p.rows.length};--c:${p.b.color};"
					data-tip="${this.esc(`<b>${p.b.key}</b><br>${p.rows.length} ${__('candidates')} · ${pc}%`)}">${pc >= 8 ? pc + '%' : ''}</button>`;
			}).join('')}</div>
			<div class="ftr-band-keys">${parts.map(p => `
				<button type="button" class="ftr-band-key" data-k="${this.esc(p.b.key)}" ${p.rows.length ? '' : 'disabled'}>
					<span class="sw" style="background:${p.b.color};"></span>
					<b>${p.rows.length}</b> ${this.esc(p.b.key)}
				</button>`).join('')}
			</div>`);
		$el.find('[data-k]').on('click', (e) => {
			const p = parts.find(x => x.b.key === String($(e.currentTarget).data('k')));
			if (p && p.rows.length) this.open_drilldown(__('Scored {0}', [p.b.key]), p.rows);
		});
	}

	// ── status by mode: one thin bar per written test mode ────────────────
	render_modes() {
		const states = [
			{ key: 'done', label: __('Took test'), color: '#0B7A0B', f: r => r.test_state === 'Completed' },
			{ key: 'missed', label: __('Did not take'), color: '#B42318', f: r => FTR_MISSED.includes(r.test_state) },
			{ key: 'wait', label: __('Waiting'), color: '#B7791F', f: r => FTR_PENDING.includes(r.test_state) || FTR_AHEAD.includes(r.test_state) }
		];
		const parts = {};
		const html = FTR_MODES.map(m => {
			const rows = this.rows.filter(r => r.mode === m.key);
			if (!rows.length) return '';
			const segs = states.map(s => ({ s, rows: rows.filter(s.f) }));
			segs.forEach(x => { parts[m.key + '|' + x.s.key] = { title: `${m.key} · ${x.s.label}`, rows: x.rows }; });
			return `<div class="ftr-mode-row">
				<div class="ftr-mode-name">${this.mode_pill(m.key)}<span class="ftr-muted">${rows.length}</span></div>
				<div class="ftr-mode-bar">${segs.filter(x => x.rows.length).map(x => `<button type="button" data-k="${m.key}|${x.s.key}" style="flex:${x.rows.length};background:${x.s.color};"
					data-tip="${this.esc(`<b>${m.key} · ${x.s.label}</b><br>${x.rows.length} ${__('candidates')} · ${this.pct(x.rows.length, rows.length)}%`)}"></button>`).join('')}</div>
				<div class="ftr-mode-nums">${segs.map(x => `<span style="--c:${x.s.color};">${x.rows.length} ${this.esc(x.s.label.toLowerCase())}</span>`).join('')}</div>
			</div>`;
		}).join('');
		const $el = this.$root.find('#ftr-modes');
		$el.html(html ? `<div class="ftr-mini-title">${__('Test status by mode')}</div>` + html : '');
		$el.find('button[data-k]').on('click', (e) => {
			const x = parts[String($(e.currentTarget).data('k'))];
			if (x && x.rows.length) this.open_drilldown(x.title, x.rows);
		});
	}

	// ── by subject: compact list beside the score bands ───────────────────
	render_subjects() {
		const blank = __('No subject');
		const groups = this.group_by(this.rows, r => r.subject || blank);
		const all = Object.keys(groups).map(k => {
			const rows = groups[k];
			const scored = rows.filter(r => r.pct !== null && r.pct !== undefined);
			return { k, rows, took: rows.filter(r => r.test_state === 'Completed'), pass: rows.filter(r => r.band === FTR_BANDS[0].key), avg: this.avg(scored.map(r => r.pct)) };
		}).sort((a, b) => b.rows.length - a.rows.length || a.k.localeCompare(b.k));
		const q = (this.$root.find('#ftr-subj-search').val() || '').toLowerCase().trim();
		const lines = q ? all.filter(l => l.k.toLowerCase().includes(q)) : all;
		this.$root.find('#ftr-subj-sub').text(all.length === 1 ? __('1 subject') : __('{0} subjects, most candidates first', [all.length]));
		this.$root.find('#ftr-subj-search').toggle(all.length > 6);
		const $el = this.$root.find('#ftr-subjects');
		if (!all.length) { $el.html(`<div class="ftr-empty">${__('No candidates in these filters.')}</div>`); return; }
		if (!lines.length) { $el.html(`<div class="ftr-empty">${__('No subject matches "{0}".', [this.esc(q)])}</div>`); return; }
		$el.html(`<div class="ftr-subj-scroll"><table class="ftr-subj">
			<thead><tr><th>${__('Subject')}</th><th class="r">${__('Candidates')}</th><th class="r">${__('Took test')}</th><th class="r">${__('40%+')}</th><th class="r">${__('Avg score')}</th></tr></thead>
			<tbody>${lines.map((l, i) => `<tr>
				<td class="ftr-subj-name" title="${this.esc(l.k)}">${this.esc(l.k)}</td>
				<td class="r"><a class="ftr-num" data-i="${i}" data-m="rows">${l.rows.length}</a></td>
				<td class="r">${l.took.length ? `<a class="ftr-num" data-i="${i}" data-m="took">${l.took.length}</a>` : '<span class="ftr-zero">0</span>'}</td>
				<td class="r">${l.pass.length ? `<a class="ftr-num" data-i="${i}" data-m="pass">${l.pass.length}</a>` : '<span class="ftr-zero">0</span>'}</td>
				<td class="r">${l.avg === null ? '<span class="ftr-zero">-</span>' : `<span class="ftr-avg" style="color:${this.band_of(this.band_key(l.avg)).color};">${this.esc(this.num(l.avg))}%</span>`}</td>
			</tr>`).join('')}</tbody></table></div>`);
		$el.find('.ftr-num').on('click', (e) => {
			const l = lines[cint($(e.currentTarget).data('i'))];
			const m = String($(e.currentTarget).data('m'));
			this.open_drilldown(`${l.k}: ${{ rows: __('candidates'), took: __('took the test'), pass: __('scored 40%+') }[m]}`, l[m]);
		});
	}

	// ── needs attention: only items that have a count ─────────────────────
	render_attention() {
		const R = this.rows;
		const items = [
			{ key: 'stale', label: __('Result is in but application status is still New Applicant or Test Process'), rows: R.filter(r => r.status_stale) },
			{ key: 'eval', label: __('Answer papers waiting for evaluator marks'), rows: R.filter(r => r.eval_state === 'Marks pending') },
			{ key: 'multi', label: __('Candidates with more than one result'), rows: R.filter(r => r.attempts > 1) },
			{ key: 'nolink', label: __('Results with no matching test record'), rows: R.filter(r => !r.link_name && r.result_name) },
			{ key: 'unknown', label: __('Online tests whose start or end time cannot be read'), rows: R.filter(r => r.test_state === 'Window unknown') }
		].filter(i => i.rows.length);
		const $el = this.$root.find('#ftr-attention');
		if (!items.length) { $el.html('').hide(); return; }
		$el.show().html(`<div class="ftr-panel-head"><div class="ftr-panel-title">${__('To follow up')}</div></div>` + items.map(i => `
			<button type="button" class="ftr-att" data-k="${i.key}"><b>${i.rows.length}</b><span>${this.esc(i.label)}</span><span class="ftr-att-go">${__('View list')}</span></button>`).join(''));
		$el.find('.ftr-att').on('click', (e) => {
			const i = items.find(x => x.key === $(e.currentTarget).data('k'));
			this.open_drilldown(i.label, i.rows);
		});
	}

	// ── breakdown panel (tabs) ────────────────────────────────────────────
	breakdown_tabs() {
		const tabs = [
			{ key: 'batch', label: __('Test batch') },
			{ key: 'dept', label: __('Sub unit') },
			{ key: 'subject', label: __('Subject') },
			{ key: 'role', label: __('Role') },
			{ key: 'mode', label: __('Mode') }
		];
		if ((this.data.sections || []).length) tabs.push({ key: 'section', label: __('Test section') });
		return tabs;
	}

	render_breakdown_panel() {
		if (!this.data) return;
		const $c = this.$root;
		const tabs = this.breakdown_tabs();
		if (!tabs.find(t => t.key === this.bd_tab)) this.bd_tab = 'batch';
		$c.find('#ftr-bd-tabs').html(tabs.map(t =>
			`<button data-t="${t.key}" role="tab" class="${t.key === this.bd_tab ? 'is-on' : ''}" aria-selected="${t.key === this.bd_tab}">${this.esc(t.label)}</button>`).join(''));
		const q = ($c.find('#ftr-bd-search').val() || '').toLowerCase().trim();
		const $el = $c.find('#ftr-bd-table');
		const blank = __('(blank)');
		let res;
		if (this.bd_tab === 'batch') res = this.render_window_table($el, q);
		else if (this.bd_tab === 'section') res = this.render_sections($el, q);
		else {
			const key = { dept: 'department', subject: 'subject', role: 'role', mode: 'mode' }[this.bd_tab];
			const label = tabs.find(t => t.key === this.bd_tab).label;
			res = this.render_breakdown($el, {
				label,
				render: this.bd_tab === 'mode' ? l => this.mode_pill(l.label) : null
			}, this.group_by(this.rows, r => r[key] || blank), { query: q });
		}
		this._bd_cols = res ? res.cols : [];
		this._bd_lines = res ? res.lines : [];
	}

	// ── data panel (tabs: candidates / tests sent / results) ──────────────
	render_data() {
		if (!this.data) return;
		const $c = this.$root;
		const t = this.data_tab;
		$c.find('#ftr-data-tabs button').each((i, b) => {
			const on = $(b).data('t') === t;
			$(b).toggleClass('is-on', on).attr('aria-selected', on);
		});
		$c.find('[data-n="cand"]').text(this.rows.length);
		$c.find('[data-n="tests"]').text(this.raw_records('tests').length);
		$c.find('[data-n="results"]').text(this.raw_records('results').length);
		$c.find('#ftr-data-sub').text({
			cand: __('One row per candidate, latest test first. Click a name for the full test history.'),
			tests: __('Every test link and offline test in these filters.'),
			results: __('Every online and offline result in these filters.')
		}[t]);
		const $el = $c.find('#ftr-data-table');
		let shown, total;
		if (t === 'cand') {
			const rows = this.filtered_main_rows();
			shown = rows.length; total = this.rows.length;
			this.sortable_table($el, this.candidate_columns(), rows, { limit: 200 });
		} else {
			const rows = this.filtered_raw_rows(t);
			shown = rows.length; total = this.raw_records(t).length;
			this.sortable_table($el, this.raw_columns(t), rows, {
				default_sort: 'test_date', default_dir: -1, limit: 200, empty: __('No records in these filters.')
			});
		}
		$c.find('#ftr-data-count').text(shown === total ? '' : __('{0} of {1} shown', [shown, total]));
	}

	// ── tables ─────────────────────────────────────────────────────────────
	pill(v, c, icon) {
		if (!v) return '';
		return `<span class="ftr-pill" style="--c:${c};">${icon ? icon + ' ' : ''}${this.esc(v)}</span>`;
	}
	state_pill(v) {
		const m = {
			Completed: ['#0ca30c', '✓'], 'Not attempted': ['#d03b3b', '⚠'], Absent: ['#d03b3b', '⚠'], 'Window open': ['#2a78d6', '●'],
			'Test today': ['#2a78d6', '●'], 'Result pending': ['#c98500', '⏳'], 'No test': ['#64748B', ''],
			Upcoming: ['#4a3aa7', ''], 'No link': ['#64748B', ''], 'Window unknown': ['#64748B', '?'],
			Open: ['#2a78d6', '●'], Closed: ['#475569', ''], Unknown: ['#64748B', '?']
		}[v] || ['#475569', ''];
		return this.pill(v, m[0], m[1]);
	}
	band_pill(v) {
		const b = this.band_of(v);
		return b ? this.pill(v, b.color, b.icon) : '';
	}
	eval_pill(v) {
		return v === 'Marks pending' ? this.pill(v, '#c98500', '⏳') : v === 'Marks submitted' ? this.pill(v, '#0ca30c', '✓') : '';
	}
	status_pill(r) {
		if (!r.app_status) return '';
		const c = /select|offer|joined/i.test(r.app_status) ? '#0ca30c' : FTR_NEGATIVE.test(r.app_status) ? '#d03b3b' : '#475569';
		return this.pill(r.app_status, c) + (r.status_stale ? `<div class="ftr-warn">⚠ ${__('Not updated after the test')}</div>` : '');
	}
	score_cell(r) {
		if (r.pct === null || r.pct === undefined) return '';
		const b = this.band_of(r.band);
		const sub = r.score !== null && r.score !== undefined && r.max_score ? `<span class="ftr-muted"> ${this.esc(this.num(r.score))}/${this.esc(this.num(r.max_score))}</span>` : '';
		return `<div class="ftr-score" title="${this.esc(r.band || '')}"><b>${this.esc(this.num(r.pct))}%</b>${sub}
			<div class="ftr-score-track"><div style="width:${Math.min(100, Math.max(0, r.pct))}%;background:${b ? b.color : '#94A3B8'};"></div></div></div>`;
	}
	mode_pill(m) {
		const x = FTR_MODES.find(y => y.key === m);
		return x ? `<span class="ftr-mode"><span class="sw" style="background:${x.color};"></span>${this.esc(m)}</span>` : '';
	}
	window_cell(r) {
		if (r.mode === 'Offline') {
			if (!r.window_start) return '';
			return `${this.esc(moment(r.window_start).format('DD MMM YYYY'))}${r.slot ? ' · ' + this.esc(r.slot) : ''}`
				+ `<div class="ftr-muted">${this.esc([r.venue, r.duration].filter(Boolean).join(' · '))}</div>`;
		}
		const venue = r.mode === 'CBT' && r.venue ? `<div class="ftr-muted">${this.esc(r.venue)}</div>` : '';
		if (!r.window_start) return `<span class="ftr-muted">${this.esc(r.window_label || '')}</span>` + venue;
		return `${this.esc(moment(r.window_start).format('DD MMM YYYY · h:mm A'))}`
			+ (r.window_end ? `<div class="ftr-muted">→ ${this.esc(moment(r.window_end).format('DD MMM YYYY · h:mm A'))}</div>` : '') + venue;
	}
	window_text(r) {
		if (r.mode === 'Offline') return [r.window_start ? moment(r.window_start).format('DD MMM YYYY') : '', r.slot, r.venue, r.duration].filter(Boolean).join(' · ');
		const v = r.mode === 'CBT' && r.venue ? ' · ' + r.venue : '';
		if (r.window_start) return this.fmt_dt(r.window_start) + (r.window_end ? ' → ' + this.fmt_dt(r.window_end) : '') + v;
		return (r.window_label || '') + v;
	}

	candidate_columns() {
		return [
			{ key: 'applicant', label: __('Applicant'), render: r => `<a class="ftr-cand" data-app="${this.esc(r.application_id)}">${this.esc(r.applicant || r.application_id)}</a><div class="ftr-muted">${this.esc(r.application_id)}</div>`, csv: r => r.applicant },
			{ key: 'test_date', label: __('Test date'), nw: true, render: r => this.esc(this.fmt_date(r.test_date)), csv: r => r.test_date },
			{ key: 'mode', label: __('Mode'), nw: true, render: r => this.mode_pill(r.mode), csv: r => r.mode },
			{ key: 'online_tests', label: __('Online sent'), sort: r => r.online_tests || 0, render: r => this.count_cell(r.online_tests) },
			{ key: 'online_attended', label: __('Online attended'), sort: r => r.online_attended || 0, render: r => this.count_cell(r.online_attended, r.online_tests) },
			{ key: 'offline_tests', label: __('Offline sent'), sort: r => r.offline_tests || 0, render: r => this.count_cell(r.offline_tests) },
			{ key: 'offline_attended', label: __('Offline attended'), sort: r => r.offline_attended || 0, render: r => this.count_cell(r.offline_attended, r.offline_tests) },
			{ key: 'cbt_tests', label: __('CBT sent'), sort: r => r.cbt_tests || 0, render: r => this.count_cell(r.cbt_tests) },
			{ key: 'cbt_attended', label: __('CBT attended'), sort: r => r.cbt_attended || 0, render: r => this.count_cell(r.cbt_attended, r.cbt_tests) },
			{ key: 'application_id', label: __('Application ID'), hidden: true },
			{ key: 'email', label: __('Email'), hidden: true },
			{ key: 'department', label: __('Sub unit') },
			{ key: 'role', label: __('Role') },
			{ key: 'subject', label: __('Subject') },
			{ key: 'window_start', label: __('Test window / date & venue'), nw: true, sort: r => r.window_start || '', render: r => this.window_cell(r), csv: r => this.window_text(r) },
			{ key: 'test_state', label: __('Test'), render: r => this.state_pill(r.test_state) },
			{ key: 'links_sent', label: __('Tests sent'), hidden: true, sort: r => r.links_sent || 0,
				render: r => this.esc(r.links_sent || '') + ([r.online_tests, r.offline_tests, r.cbt_tests].filter(Boolean).length > 1
					? `<div class="ftr-muted">${[r.online_tests ? r.online_tests + ' on' : '', r.offline_tests ? r.offline_tests + ' off' : '', r.cbt_tests ? r.cbt_tests + ' CBT' : ''].filter(Boolean).join(' · ')}</div>` : '') },
			{ key: 'pct', label: __('Score'), sort: r => r.pct === null ? -1 : r.pct, render: r => this.score_cell(r), csv: r => r.pct === null ? '' : r.pct },
			{ key: 'score', label: __('Marks'), hidden: true, sort: r => r.score === null ? -1 : r.score, nw: true,
				render: r => r.score === null ? '' : `${this.esc(this.num(r.score))}<span class="ftr-muted"> / ${this.esc(this.num(r.max_score))}</span>`,
				csv: r => r.score === null ? '' : `${r.score} / ${r.max_score}` },
			{ key: 'band', label: __('Band'), hidden: true, render: r => this.band_pill(r.band) },
			{ key: 'attempted', label: __('Answered'), hidden: true, sort: r => r.attempted === null ? -1 : r.attempted, nw: true,
				render: r => r.attempted === null ? '' : `${cint(r.attempted)}<span class="ftr-muted"> / ${cint(r.questions)}</span>`,
				csv: r => r.attempted === null ? '' : `${r.attempted} / ${r.questions}` },
			{ key: 'attempts', label: __('Attempts'), sort: r => r.attempts || 0, render: r => r.attempts > 1 ? `<b class="ftr-red">${cint(r.attempts)}</b>` : this.esc(r.attempts || '') },
			{ key: 'eval_state', label: __('Evaluator'), render: r => this.eval_pill(r.eval_state) + (r.eval_result ? ' ' + this.pill(r.eval_result, r.eval_result === 'Select' ? '#0ca30c' : '#d03b3b') : '') + (r.evaluator ? `<div class="ftr-muted">${this.esc(r.evaluator)}</div>` : ''),
				csv: r => [r.eval_state, r.eval_result, r.evaluator].filter(Boolean).join(' · ') },
			{ key: 'app_status', label: __('Application status'), render: r => this.status_pill(r), csv: r => r.app_status + (r.status_stale ? ' (not updated)' : '') },
			{ key: 'result_name', label: __('Records'), sort: r => r.result_name || r.link_name, render: r => [
				r.result_name ? `<a href="/desk/${frappe.router.slug(r.result_doctype)}/${encodeURIComponent(r.result_name)}" target="_blank">${this.esc(r.result_name)}</a>` : '',
				r.link_name ? `<a class="ftr-muted" href="/desk/${frappe.router.slug(r.link_doctype)}/${encodeURIComponent(r.link_name)}" target="_blank">${r.mode === 'Offline' ? __('Test') : __('Link')} ↗</a>` : ''
			].filter(Boolean).join('<br>'), csv: r => r.result_name }
		];
	}

	// 0 shows faint; attended below sent shows red so a missed test is easy to spot.
	count_cell(n, sent) {
		n = cint(n);
		if (!n && !sent) return '<span class="ftr-zero">0</span>';
		return `<span class="ftr-count${sent !== undefined && n < cint(sent) ? ' is-short' : ''}">${n}</span>`;
	}

	filtered_main_rows() {
		const q = (this.$root.find('#ftr-data-search').val() || '').toLowerCase().trim();
		if (!q) return this.rows;
		return this.rows.filter(r => [r.applicant, r.application_id, r.role, r.subject, r.department, r.email, r.app_status, r.mode, r.venue]
			.join(' ').toLowerCase().includes(q));
	}


	// ── breakdown tables ──────────────────────────────────────────────────
	breakdown_metrics() {
		return [
			{ key: 'total', label: __('Candidates'), f: () => true },
			{ key: 'online', label: __('Online'), f: r => r.mode === 'Online' },
			{ key: 'offline', label: __('Offline'), f: r => r.mode === 'Offline' },
			{ key: 'cbt', label: __('CBT'), f: r => r.mode === 'CBT' },
			{ key: 'completed', label: __('Took test'), f: r => r.test_state === 'Completed' },
			{ key: 'noshow', label: __('Not attempted / Absent'), f: r => FTR_MISSED.includes(r.test_state), red: true },
			{ key: 'open', label: __('Upcoming / open'), f: r => FTR_AHEAD.includes(r.test_state) },
			{ key: 'pending', label: __('Result pending'), f: r => FTR_PENDING.includes(r.test_state) },
			{ key: 'b1', label: __('40%+'), f: r => r.band === FTR_BANDS[0].key },
			{ key: 'b3', label: __('Below 25%'), f: r => r.band === FTR_BANDS[2].key, red: true }
		];
	}

	render_breakdown($el, first, groups, opts = {}) {
		const metrics = this.breakdown_metrics();
		const lines = Object.keys(groups).map(k => {
			const line = { label: k, sort_key: opts.sort_key ? opts.sort_key(k) : k };
			metrics.forEach(m => { line[m.key] = groups[k].filter(m.f); });
			const scores = groups[k].filter(r => r.pct !== null && r.pct !== undefined).map(r => r.pct);
			line.avg = this.avg(scores);
			const due = line.completed.length + line.noshow.length;
			line.turnup = due ? this.pct(line.completed.length, due) : null;
			return line;
		}).filter(l => !opts.query || String(opts.text ? opts.text(l) : l.label).toLowerCase().includes(opts.query));
		const cols = [{ key: 'label', label: first.label, sort: l => l.sort_key, render: first.render ? l => first.render(l) : null }]
			.concat(metrics.map(m => ({
				key: m.key, label: m.label,
				sort: l => l[m.key].length,
				csv: l => l[m.key].length,
				render: l => l[m.key].length
					? `<a class="ftr-num ${m.red ? 'is-red' : ''}" data-label="${this.esc(l.label)}" data-metric="${m.key}">${l[m.key].length}</a>`
					: '<span class="ftr-zero">0</span>'
			})))
			.concat([
				{ key: 'turnup', label: __('Turn-up'), sort: l => l.turnup === null ? -1 : l.turnup,
					render: l => l.turnup === null ? '<span class="ftr-zero">—</span>' : `${cint(l.turnup)}%`,
					csv: l => l.turnup === null ? '' : l.turnup + '%' },
				{ key: 'avg', label: __('Avg score'), sort: l => l.avg === null ? -1 : l.avg,
					render: l => l.avg === null ? '<span class="ftr-zero">—</span>' : this.score_cell({ pct: l.avg, band: this.band_key(l.avg) }),
					csv: l => l.avg === null ? '' : this.num(l.avg) }
			]);
		this.sortable_table($el, cols, lines, { default_sort: opts.default_sort || 'total', default_dir: -1, empty: opts.query ? __('Nothing matches this search.') : __('Nothing in these filters.') });
		$el.off('click.ftrnum').on('click.ftrnum', '.ftr-num', (e) => {
			const $a = $(e.currentTarget);
			const line = lines.find(l => l.label === String($a.data('label')));
			const metric = metrics.find(m => m.key === $a.data('metric'));
			if (line) this.open_drilldown(`${opts.title ? opts.title(line) : line.label} · ${metric.label}`, line[metric.key]);
		});
		return { cols, lines };
	}

	group_by(rows, keyfn) {
		const groups = {};
		rows.forEach(r => { const k = keyfn(r); if (k !== null) (groups[k] = groups[k] || []).push(r); });
		return groups;
	}

	render_window_table($el, q) {
		const rows = this.rows.filter(r => r.links_sent);
		const label_of = {}, mode_of = {};
		const groups = this.group_by(rows, r => {
			const k = r.mode === 'Offline'
				? `${(r.window_start || '').slice(0, 10)} ~ ${r.venue || ''}`
				: (r.window_start || ('?' + (r.window_label || '')));
			mode_of[k] = r.mode;
			label_of[k] = r.mode === 'Offline'
				? [r.window_start ? moment(r.window_start).format('DD MMM YYYY') : __('No date'), (r.venue || '').split(' - ')[0] || __('Venue not given')].join(' · ')
				: r.window_start ? this.window_text(r) : __('Unreadable window: "{0}"', [r.window_label || '']);
			return k;
		});
		const res = this.render_breakdown($el, {
			label: __('Test batch'),
			render: l => `<span class="ftr-batch" title="${this.esc(label_of[l.label])}">${this.mode_pill(mode_of[l.label])} ${this.esc(label_of[l.label])}</span>`
		}, groups, { default_sort: 'label', title: l => label_of[l.label], query: q, text: l => `${mode_of[l.label]} ${label_of[l.label]}` });
		res.cols = res.cols.map(c => c.key === 'label' ? Object.assign({}, c, { csv: l => `${mode_of[l.label]} · ${label_of[l.label]}` }) : c);
		return res;
	}

	// Online (MeritTrac) section-wise averages, as a table like the others.
	render_sections($el, q) {
		const by_result = {};
		this.rows.forEach(r => { if (r.result_name) by_result[r.result_name] = r; });
		const lines = (this.data.sections || [])
			.map(s => Object.assign({}, s, { label: s.section, pct: s.max ? (s.score / s.max) * 100 : null }))
			.filter(s => !q || String(s.section || '').toLowerCase().includes(q));
		const cols = [
			{ key: 'label', label: __('Test section (online)') },
			{ key: 'count', label: __('Results'), render: l => `<a class="ftr-num" data-s="${this.esc(l.section)}">${cint(l.count)}</a>` },
			{ key: 'avg_marks', label: __('Average marks'), sort: l => l.count ? l.score / l.count : -1,
				render: l => `${this.esc(this.num(l.score / l.count))}<span class="ftr-muted"> / ${this.esc(this.num(l.max / l.count))}</span>`,
				csv: l => `${this.num(l.score / l.count)} / ${this.num(l.max / l.count)}` },
			{ key: 'pct', label: __('Average score'), sort: l => l.pct === null ? -1 : l.pct,
				render: l => l.pct === null ? '<span class="ftr-zero">—</span>' : this.score_cell({ pct: l.pct, band: this.band_key(l.pct) }),
				csv: l => l.pct === null ? '' : this.num(l.pct) }
		];
		this.sortable_table($el, cols, lines, { default_sort: 'count', default_dir: -1, empty: __('Nothing matches this search.') });
		$el.off('click.ftrnum').on('click.ftrnum', '.ftr-num', (e) => {
			const s = lines.find(x => x.section === String($(e.currentTarget).data('s')));
			if (s) this.open_drilldown(__('Section: {0}', [s.section]), [...new Set(s.results)].map(n => by_result[n]).filter(Boolean));
		});
		return { cols, lines };
	}

	band_key(p) {
		const sel = this.data.thresholds || { select: 40, low: 25 };
		return p >= sel.select ? FTR_BANDS[0].key : p >= sel.low ? FTR_BANDS[1].key : FTR_BANDS[2].key;
	}

	// ── full data (every field of both doctypes) ──────────────────────────
	range_slug() {
		return [this.data.from_date, this.data.to_date].filter(Boolean).join('_to_') || 'all-dates';
	}

	raw_columns(t) {
		const esc = (v) => this.esc(v);
		const defs = (t === 'tests' ? this.data.test_columns : this.data.result_columns) || [];
		const text = (v) => v === null || v === undefined ? '' : String(v);
		return defs.map(d => {
			const f = d.fieldname;
			const col = { key: f, label: d.label, csv: r => text(r[f]) };
			if (f === 'written_test_mode') {
				col.nw = true;
				col.render = r => this.mode_pill(r[f]);
			} else if (f === 'record') {
				col.render = r => r[f] ? `<a href="/desk/${frappe.router.slug(r.record_doctype || '')}/${encodeURIComponent(r[f])}" target="_blank">${esc(r[f])}</a>` : '';
			} else if (f === 'applicant_id') {
				col.nw = true;
				col.render = r => r[f] ? `<a class="ftr-cand" data-app="${esc(r[f])}">${esc(r[f])}</a>` : '';
			} else if (f === 'test_status') {
				col.render = r => this.state_pill(r[f]);
			} else if (f === 'band') {
				col.render = r => this.band_pill(r[f]);
			} else if (f === 'pct') {
				col.sort = r => r.pct === null || r.pct === undefined ? -1 : r.pct;
				col.render = r => r.pct === null || r.pct === undefined ? '' : this.score_cell(r);
			} else if (d.fieldtype === 'Date') {
				col.nw = true;
				col.render = r => esc(this.fmt_date(r[f]));
			} else if (d.fieldtype === 'Float') {
				col.sort = r => r[f] === null || r[f] === undefined ? -1 : r[f];
				col.render = r => esc(this.num(r[f]));
			} else {
				col.render = r => {
					const v = text(r[f]).trim();
					if (!v) return '';
					if (/^https?:\/\//i.test(v)) {
						return `<a class="ftr-trunc" href="${encodeURI(v)}" target="_blank" rel="noopener noreferrer" title="${esc(v)}">${__('Open')} ↗</a>`;
					}
					return v.length > 60 ? `<div class="ftr-trunc" title="${esc(v)}">${esc(v)}</div>` : esc(v);
				};
			}
			return col;
		});
	}

	raw_records(t) {
		return (t === 'tests' ? this.data.test_records : this.data.result_records) || [];
	}

	filtered_raw_rows(t, skip_search) {
		const rows = this.raw_records(t);
		const q = skip_search ? '' : (this.$root.find('#ftr-data-search').val() || '').toLowerCase().trim();
		if (!q) return rows;
		const keys = ((t === 'tests' ? this.data.test_columns : this.data.result_columns) || []).map(c => c.fieldname);
		return rows.filter(r => keys.some(k => r[k] !== null && r[k] !== undefined && String(r[k]).toLowerCase().includes(q)));
	}

	// Excel built on the server from the SAME filters the page last loaded
	// (not unapplied edits in the filter bar), permission-scoped there too.
	download_xlsx(kind) {
		const params = { kind };
		Object.entries(this.applied || {}).forEach(([k, v]) => {
			if (v !== null && v !== undefined && v !== '' && v !== '[]') params[k] = v;
		});
		open_url_post('/api/method/' + FTR_API + 'download_data', params);
		frappe.show_alert({ message: __('Preparing Excel…'), indicator: 'blue' }, 3);
	}

	// Generic sortable table. Clicking a header toggles asc/desc.
	sortable_table($el, columns, rows, opts = {}) {
		const cols = columns.filter(c => !c.hidden);
		let sort_key = $el.data('ftr-sort') || opts.default_sort || null;
		let dir = $el.data('ftr-dir') || opts.default_dir || 1;
		// Long tables draw the first `limit` rows, with a "Show all" button.
		let show_all = false;

		const value_of = (c, r) => c.sort ? c.sort(r) : r[c.key];
		const draw = () => {
			let data = rows.slice();
			if (sort_key) {
				const c = cols.find(x => x.key === sort_key) || cols[0];
				data.sort((a, b) => {
					const x = value_of(c, a), y = value_of(c, b);
					if (typeof x === 'number' && typeof y === 'number') return (x - y) * dir;
					return String(x || '').localeCompare(String(y || ''), undefined, { numeric: true }) * dir;
				});
			}
			if (!data.length) {
				$el.html(`<div class="ftr-empty">${this.esc(opts.empty || __('No candidates match these filters.'))}</div>`);
				return;
			}
			const total = data.length;
			const cut = opts.limit && !show_all && total > opts.limit;
			if (cut) data = data.slice(0, opts.limit);
			$el.html(`<table class="ftr-table"><thead><tr>${cols.map(c => `
				<th data-key="${c.key}" class="${c.key === sort_key ? 'is-sorted' : ''}">${this.esc(c.label)}
				<span class="ftr-sort">${c.key === sort_key ? (dir === 1 ? '▲' : '▼') : '↕'}</span></th>`).join('')}
				</tr></thead><tbody>${data.map(r => `<tr>${cols.map(c =>
					`<td${c.nw ? ' class="nw"' : ''}>${c.render ? c.render(r) : this.esc(r[c.key])}</td>`).join('')}</tr>`).join('')}</tbody></table>`
				+ (cut ? `<div class="ftr-more">${__('Showing {0} of {1} rows', [opts.limit, total])}
					<button class="btn btn-default btn-xs ftr-show-all">${__('Show all')}</button>
					<span class="ftr-muted">${__('— downloads always include every row')}</span></div>` : ''));
		};
		$el.off('click.ftrmore').on('click.ftrmore', '.ftr-show-all', () => { show_all = true; draw(); });
		$el.off('click.ftrsort').on('click.ftrsort', 'th', (e) => {
			const k = $(e.currentTarget).data('key');
			dir = sort_key === k ? -dir : 1;
			sort_key = k;
			$el.data('ftr-sort', sort_key).data('ftr-dir', dir);
			draw();
		});
		this.bind_candidate_links($el);
		draw();
	}

	bind_candidate_links($el) {
		$el.off('click.ftrcand').on('click.ftrcand', '.ftr-cand', (e) => {
			e.preventDefault();
			const app = String($(e.currentTarget).data('app') || '');
			if (app) this.open_candidate(app);
		});
	}

	// ── drilldown (level 1) ───────────────────────────────────────────────
	open_drilldown(title, rows) {
		// Dialog titles are rendered as HTML — the title can hold data
		// (subject / department / window), so escape it.
		const d = new frappe.ui.Dialog({ title: this.esc(title), size: 'extra-large' });
		d.$wrapper.find('.modal-dialog').addClass('modal-dialog-centered');
		d.$body.html(`
			<style>${FTR_CSS}</style>
			<div class="ftr-root">
				<div class="ftr-dd-bar">
					<span class="ftr-muted">${__('{0} candidates', [rows.length])}</span>
					<button class="btn btn-default btn-xs ftr-dd-export">${__('Export CSV')}</button>
				</div>
				<div class="ftr-table-scroll ftr-dd-scroll"></div>
			</div>`);
		const cols = this.candidate_columns();
		this.sortable_table(d.$body.find('.ftr-dd-scroll'), cols, rows);
		d.$body.find('.ftr-dd-export').on('click', () => this.export_csv(title, cols, rows));
		d.show();
	}

	// ── candidate detail (level 2) ─────────────────────────────────────────
	open_candidate(application_id) {
		frappe.call({
			method: FTR_API + 'get_candidate_detail',
			args: { application_id },
			freeze: true,
			callback: (r) => {
				const c = r.message;
				if (!c) return;
				const esc = (v) => this.esc(v);
				const d = new frappe.ui.Dialog({ title: esc(`${c.name} · ${c.application_id}`), size: 'extra-large' });
				d.$wrapper.find('.modal-dialog').addClass('modal-dialog-centered');
				d.$body.html(`
					<style>${FTR_CSS}</style>
					<div class="ftr-root ftr-detail">
						<div class="ftr-detail-top">
							${c.pdf ? `<a class="btn btn-default btn-xs" target="_blank" rel="noopener" href="${encodeURI(c.pdf)}">📄 ${__('MeritTrac result PDF')}</a>` : ''}
							<a class="btn btn-default btn-xs" target="_blank"
								href="/desk/field-registration-form/${encodeURIComponent(c.application_id)}">${__('Open Registration Form')} ↗</a>
						</div>
						<div class="ftr-sec">${__('Profile')}</div>
						<div class="ftr-profile">${c.profile.filter(p => p.value).map(p => `
							<div><div class="ftr-muted">${esc(p.label)}</div><div class="ftr-pv">${esc(p.value)}</div></div>`).join('')}
						</div>

						<div class="ftr-sec">${this.mode_pill('Online')} ${c.links.some(l => l.mode === 'CBT') ? this.mode_pill('CBT') + ' ' + __('Online / CBT test links') : __('Online test links')} (${c.links.length})</div>
						<div class="ftr-journey">${c.links.map(l => `
							<div class="ftr-step ${l.state === 'Closed' ? 'is-done' : ''}">
								<div class="ftr-step-dot"></div>
								<div class="ftr-step-title">${esc(l.start || '—')}</div>
								<div class="ftr-muted">${__('until')} ${esc(l.end || '—')}</div>
								<div style="margin:3px 0;">${this.mode_pill(l.mode || 'Online')} ${this.state_pill(l.state)}</div>
								${l.note ? `<div class="ftr-muted">${esc(l.note)}</div>` : ''}${l.venue ? `<div class="ftr-muted">${esc(l.venue)}</div>` : ''}
								<div class="ftr-muted">${esc(l.sa_code)}${l.subject ? ' · ' + esc(l.subject) : ''}</div>
								${l.assessment_set ? `<div class="ftr-muted" title="${esc(l.assessment_set)}">${esc(l.assessment_set.replace(/^Azim Premji Foundation_/, ''))}</div>` : ''}
								<a class="ftr-muted" target="_blank" href="/desk/field-meritrac-test-url/${encodeURIComponent(l.name)}">${__('Sent')} ${esc(l.sent_on)} ↗</a>
							</div>`).join('') || `<div class="ftr-muted">${__('No links found')}</div>`}
						</div>

						<div class="ftr-sec">${__('Online results')} (${c.results.length})</div>
						${c.results.map(x => this.result_card_html(x, c.thresholds)).join('')
							|| `<div class="ftr-muted">${__('No online result')}</div>`}

						<div class="ftr-sec">${this.mode_pill('Offline')} ${__('Offline tests')} (${(c.offline_tests || []).length})</div>
						<div class="ftr-journey">${(c.offline_tests || []).map(t => `
							<div class="ftr-step ${t.state === 'Completed' ? 'is-done' : ''}">
								<div class="ftr-step-dot"></div>
								<div class="ftr-step-title">${esc(t.date ? moment(t.date).format('DD MMM YYYY') : '—')}${t.time ? ' · ' + esc(t.time) : ''}</div>
								<div class="ftr-muted">${esc(t.venue || '—')}${t.duration ? ' · ' + esc(t.duration) : ''}</div>
								<div style="margin:3px 0;">${this.state_pill(t.state)}</div>
								<a class="ftr-muted" target="_blank" href="/desk/field-offline-test-url/${encodeURIComponent(t.name)}">${__('Scheduled')} ${esc(t.sent_on)} ↗</a>
							</div>`).join('') || `<div class="ftr-muted">${__('No offline test')}</div>`}
						</div>

						<div class="ftr-sec">${__('Offline results')} (${(c.offline_results || []).length})</div>
						${(c.offline_results || []).map(x => `<div class="ftr-res"><div class="ftr-res-head">
							<div><b>${esc(x.name)}</b> · ${__('entered')} ${esc(x.on)} ${x.attendance ? this.pill(x.attendance, /absent/i.test(x.attendance) ? '#d03b3b' : '#0ca30c') : ''} ${x.subject ? '· ' + esc(x.subject) : ''}</div>
							<div class="ftr-res-links"><a target="_blank" href="/desk/field-offline-result/${encodeURIComponent(x.name)}">${__('Open record')} ↗</a></div></div>
							<div class="ftr-res-body"><div class="ftr-res-stats">
								${x.pct !== null && x.pct !== undefined ? `<div><div class="ftr-muted">${__('Score')}</div><div class="ftr-pv">${esc(this.num(x.pct))}% ${this.band_pill(x.band)}</div></div>` : ''}
								${x.score !== '' ? `<div><div class="ftr-muted">${__('Marks')}</div><div class="ftr-pv">${esc(x.score)} / ${esc(x.max_score)}</div></div>` : ''}
								${x.general !== '' ? `<div><div class="ftr-muted">${__('General section')}</div><div class="ftr-pv">${esc(x.general)}</div></div>` : ''}
								${x.subject_score !== '' ? `<div><div class="ftr-muted">${__('Subject section')}</div><div class="ftr-pv">${esc(x.subject_score)}</div></div>` : ''}
							</div></div></div>`).join('') || `<div class="ftr-muted">${__('No offline result')}</div>`}
					</div>`);
				d.show();
			}
		});
	}

	// One result in full — every value escaped; links only if http(s).
	result_card_html(x, th) {
		const esc = (v) => this.esc(v);
		const b = this.band_of(x.band);
		const pct = x.pct === null || x.pct === undefined ? null : x.pct;
		const ring = pct === null ? '' : `
			<div class="ftr-ring" style="--p:${Math.min(100, Math.max(0, pct))};--c:${b ? b.color : '#94A3B8'};">
				<div class="ftr-ring-in"><b>${esc(this.num(pct))}%</b><span>${esc(x.band)}</span></div>
			</div>`;
		const stat = (label, value) => value === '' || value === null || value === undefined ? ''
			: `<div><div class="ftr-muted">${esc(label)}</div><div class="ftr-pv">${esc(value)}</div></div>`;
		const color = (p) => p >= th.select ? FTR_BANDS[0].color : p >= th.low ? FTR_BANDS[1].color : FTR_BANDS[2].color;
		const sections = (x.sections || []).map(s => {
			const p = s.max ? (s.score / s.max) * 100 : null;
			return `<div class="ftr-sec-row is-static">
				<div class="ftr-sec-name">${esc(s.section)}</div>
				<div class="ftr-fun-track"><div class="ftr-fun-bar" style="width:${p === null ? 0 : Math.min(100, p)}%;background:${p === null ? '#94A3B8' : color(p)};"></div></div>
				<div class="ftr-fun-val"><b>${esc(this.num(s.score))}</b><span class="ftr-muted"> / ${esc(this.num(s.max))}</span></div>
			</div>`;
		}).join('');
		const m = x.marks;
		return `<div class="ftr-res">
			<div class="ftr-res-head">
				<div><b>${esc(x.name)}</b> · ${__('taken')} ${esc(x.taken_on || '—')} ${x.attempt_status ? this.pill(x.attempt_status, '#475569') : ''}</div>
				<div class="ftr-res-links">
					${x.report_url ? `<a target="_blank" rel="noopener noreferrer" href="${encodeURI(x.report_url)}">${__('Score report')} ↗</a>` : ''}
					${x.tn_report_url ? `<a target="_blank" rel="noopener noreferrer" href="${encodeURI(x.tn_report_url)}">${__('TN report')} ↗</a>` : ''}
					<a target="_blank" href="/desk/field-merittrac-test-result/${encodeURIComponent(x.name)}">${__('Open record')} ↗</a>
				</div>
			</div>
			<div class="ftr-res-body">
				${ring}
				<div class="ftr-res-stats">
					${stat(__('Marks'), x.score !== '' ? `${x.score} / ${x.max_score}` : '')}
					${stat(__('Questions answered'), x.attempted !== '' ? `${x.attempted} / ${x.questions}` : '')}
					${stat(__('DQ score'), x.dq_score)}
				</div>
			</div>
			${sections ? `<div class="ftr-sub-title">${__('Section-wise scores')}</div><div class="ftr-secs">${sections}</div>` : ''}
			${x.proctor_comment ? `<div class="ftr-sub-title">${__('Proctor comment')}</div><div class="ftr-note">${esc(x.proctor_comment)}</div>` : ''}
			${(x.answers || []).length ? `<details class="ftr-answers"><summary>${__('Written answers')} (${x.answers.length})</summary>
				${x.answers.map((a, i) => `<div class="ftr-qa"><div class="ftr-q">Q${i + 1}. ${esc(a.q)}</div>
					<div class="ftr-a">${esc(a.a) || `<i class="ftr-muted">${__('Not answered')}</i>`}</div></div>`).join('')}
			</details>` : ''}
			${m ? `<div class="ftr-sub-title">${__('Evaluator marks')}</div>
				<div class="ftr-note">${this.pill(m.result || __('No decision'), m.result === 'Select' ? '#0ca30c' : m.result ? '#d03b3b' : '#64748B')}
					<b>${esc(this.num(m.total))}</b><span class="ftr-muted"> / ${esc(this.num(m.max))}</span>
					· ${esc(m.evaluator)} · ${esc(m.on)}
					· <a target="_blank" href="/desk/field-evaluator-marks/${encodeURIComponent(m.name)}">${__('Open')} ↗</a>
					${m.comments ? `<div style="margin-top:4px;">${esc(m.comments)}</div>` : ''}</div>` : ''}
		</div>`;
	}

	// ── CSV ────────────────────────────────────────────────────────────────
	// Exports exactly the rows passed in (already permission-scoped by the
	// server). Cells starting with = + - @ are prefixed with ' so a
	// spreadsheet never evaluates them as formulas.
	export_csv(name, columns, rows) {
		const cell = (v) => {
			let s = v === null || v === undefined ? '' : String(v);
			if (/^[=+\-@]/.test(s)) s = "'" + s;
			return '"' + s.replace(/"/g, '""') + '"';
		};
		const lines = [columns.map(c => cell(c.label)).join(',')].concat(rows.map(r =>
			columns.map(c => cell(c.csv ? c.csv(r) : (Array.isArray(r[c.key]) ? r[c.key].length : r[c.key]))).join(',')));
		const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
		const a = document.createElement('a');
		a.href = URL.createObjectURL(blob);
		a.download = String(name).replace(/[^\w\-]+/g, '_').slice(0, 80) + '.csv';
		document.body.appendChild(a);
		a.click();
		setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
	}
}

const FTR_CSS = `
.ftr-root { --bg:#ffffff; --bg-soft:#F6F7F9; --border:#E2E6EA; --border-soft:#EEF1F4; --text:#18212B;
	--text-2:#3D4A57; --muted:#6B7785; --accent:#1B3A57; --teal:#0F7B6C; --head-text:#ffffff; --link:#1D4ED8; --hover:#F6F8FA; --track:#EDF0F3;
	--good:#0B7A0B; --bad:#B42318; color:var(--text); font-variant-numeric:tabular-nums; }
:root[data-theme="dark"] .ftr-root { --bg:#1C1C1B; --bg-soft:#232322; --border:#3A3A38; --border-soft:#2C2C2A;
	--text:#F5F5F4; --text-2:#D6D5CF; --muted:#A8A7A1; --accent:#2B4C6E; --teal:#3FB3A2; --head-text:#ffffff; --link:#7FB2F5; --hover:#262625; --track:#2C2C2A;
	--good:#5FC45F; --bad:#F08A7E; }
.ftr-root { padding:20px 24px 56px; }
/* skeleton (2026-12-30): first load shows grey shapes, Apply shimmers over the old numbers */
.ftr-sk { display:block; flex-shrink:0; border-radius:5px; background:linear-gradient(90deg, #E3E8EE 0%, #F3F5F8 50%, #E3E8EE 100%);
	background-size:200% 100%; animation:ftr-sk 1.2s ease-in-out infinite; }
:root[data-theme="dark"] .ftr-sk { background-image:linear-gradient(90deg, #2C2C2A 0%, #363634 50%, #2C2C2A 100%); }
.ftr-sk-box { display:flex; flex-direction:column; gap:12px; }
#ftr-alltime .ftr-sk-box { flex-direction:row; align-items:flex-end; gap:22px; height:100%; }
.ftr-sk-fig { cursor:default; gap:0; }
.ftr-sk-head { background:var(--accent); padding:12px 16px; }
.ftr-sk-head .ftr-sk { background-image:linear-gradient(90deg, rgba(255,255,255,.22) 0%, rgba(255,255,255,.38) 50%, rgba(255,255,255,.22) 100%); }
.ftr-sk-body { display:flex; flex-direction:column; gap:10px; padding:16px; }
.ftr-sk-rule { display:block; border-top:2px solid var(--border-soft); }
.ftr-sk-tr { display:flex; gap:14px; align-items:center; padding:8px 2px; border-bottom:1px solid var(--border-soft); }
.ftr-sk-tr .ftr-sk:first-child { margin-right:auto; }
.ftr-refreshing .ftr-fig, .ftr-refreshing .ftr-panel { position:relative; }
.ftr-refreshing .ftr-fig::after, .ftr-refreshing .ftr-panel::after { content:''; position:absolute; inset:0; z-index:3; pointer-events:none;
	background:linear-gradient(100deg, transparent 20%, rgba(255,255,255,.6) 50%, transparent 80%); background-size:200% 100%; animation:ftr-sk 1.2s ease-in-out infinite; }
:root[data-theme="dark"] .ftr-refreshing .ftr-fig::after, :root[data-theme="dark"] .ftr-refreshing .ftr-panel::after {
	background-image:linear-gradient(100deg, transparent 20%, rgba(255,255,255,.06) 50%, transparent 80%); }
@keyframes ftr-sk { from { background-position:150% 0; } to { background-position:-50% 0; } }
@media (prefers-reduced-motion: reduce) { .ftr-sk, .ftr-refreshing .ftr-fig::after, .ftr-refreshing .ftr-panel::after { animation:none; } }
.ftr-root button:focus-visible, .ftr-root input:focus-visible, .ftr-root a:focus-visible { outline:2px solid var(--link); outline-offset:2px; }

/* header */
.ftr-head { display:flex; justify-content:space-between; align-items:flex-end; gap:16px; flex-wrap:wrap;
	padding-bottom:12px; margin-bottom:14px; border-bottom:3px solid var(--teal); }
.ftr-title { font-size:24px; font-weight:600; margin:0; color:var(--text); }
.ftr-sub { font-size:14px; color:var(--muted); margin-top:3px; }
.ftr-alltime { display:flex; gap:22px; }
.ftr-alltime div { display:flex; align-items:baseline; gap:6px; font-size:13.5px; color:var(--muted); }
.ftr-alltime b { font-size:18px; color:var(--text-2); }

/* filters */
.ftr-filters { background:color-mix(in srgb, var(--accent) 9%, var(--bg)); border:1px solid color-mix(in srgb, var(--accent) 25%, var(--bg));
	border-left:4px solid var(--teal); border-radius:8px; padding:14px 16px; margin-bottom:18px; }
.ftr-filters .ftr-f label { color:var(--accent); }
.ftr-filters .ftr-f input[type=date], .ftr-filters .ftr-ms-box { border-color:color-mix(in srgb, var(--accent) 30%, var(--bg)); background:var(--bg); }
.ftr-filters .ftr-presets-note { color:var(--text-2); }
.ftr-presets { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; align-items:center; }
.ftr-presets-note { margin-left:auto; }
.ftr-preset { border:1px solid color-mix(in srgb, var(--accent) 30%, var(--bg)); background:var(--bg); color:var(--accent); border-radius:6px; padding:4px 12px;
	font-size:13.5px; font-weight:600; cursor:pointer; }
.ftr-preset:hover { border-color:var(--accent); background:var(--accent); color:#fff; }
.ftr-root .btn-primary { background:var(--accent); border-color:var(--accent); }
.ftr-f-btns { flex-direction:row; gap:6px; margin-left:auto; }

/* summary cards: navy label band, number on white, teal rule above the note */
.ftr-summary { display:grid; grid-template-columns:repeat(5,minmax(0,1fr)); gap:14px; margin-bottom:18px; }
.ftr-fig { all:unset; box-sizing:border-box; display:flex; flex-direction:column; cursor:pointer; overflow:hidden;
	background:var(--bg); border:1px solid var(--border); border-radius:8px; }
.ftr-fig[disabled] { cursor:default; }
.ftr-fig-label { background:var(--accent); color:#fff; font-size:14px; font-weight:600; padding:9px 16px; display:flex; align-items:center; gap:8px; }
.ftr-fig-label::before { content:''; width:8px; height:8px; border-radius:50%; background:var(--dot, var(--teal)); flex-shrink:0; }
.ftr-fig-value { font-size:34px; font-weight:700; line-height:1.1; color:var(--text); padding:14px 16px 10px; }
.ftr-fig-note { font-size:13px; color:var(--muted); padding:9px 16px 12px; margin:0 16px 0; padding-left:0; padding-right:0;
	border-top:2px solid var(--teal); }
.ftr-fig:hover:not([disabled]) { box-shadow:0 0 0 2px var(--teal); border-color:var(--teal); }
.ftr-fig[data-k="done"] { --dot:#3ccf6a; } .ftr-fig[data-k="done"] .ftr-fig-value { color:var(--good); }
.ftr-fig[data-k="missed"] { --dot:#ff7a6b; } .ftr-fig[data-k="missed"] .ftr-fig-value { color:var(--bad); }
.ftr-fig[data-k="wait"] { --dot:#f2b84b; }
.ftr-fig[data-k="avg"] { --dot:#7cb4f0; }

/* score bands + by subject side by side */
.ftr-pair { display:grid; grid-template-columns:minmax(0,1fr) minmax(0,1fr); gap:18px; }
.ftr-pair > .ftr-panel { margin-bottom:18px; }
.ftr-modes { border-top:1px solid var(--border-soft); padding-top:12px; }
.ftr-modes:empty { display:none; }
.ftr-mini-title { font-size:14px; font-weight:600; color:var(--text-2); margin-bottom:8px; }
.ftr-mode-row { display:grid; grid-template-columns:120px 1fr; gap:4px 12px; align-items:center; margin-bottom:10px; }
.ftr-mode-name { display:flex; gap:8px; align-items:center; }
.ftr-mode-bar { display:flex; gap:2px; height:10px; border-radius:2px; overflow:hidden; background:var(--track); }
.ftr-mode-bar button { all:unset; cursor:pointer; min-width:3px; }
.ftr-mode-bar button:hover { filter:brightness(1.12); }
.ftr-mode-nums { grid-column:2; display:flex; gap:14px; flex-wrap:wrap; font-size:13px; color:var(--muted); }
.ftr-mode-nums span::before { content:''; display:inline-block; width:7px; height:7px; border-radius:50%; background:var(--c); margin-right:5px; }
.ftr-subj { width:100%; border-collapse:collapse; font-size:14px; table-layout:fixed; }
.ftr-subj th:nth-child(2) { width:92px; } .ftr-subj th:nth-child(3) { width:80px; }
.ftr-subj th:nth-child(4) { width:52px; }
.ftr-subj th:nth-child(5) { width:84px; }
.ftr-subj th { font-size:13px; font-weight:600; color:#fff; background:var(--accent); text-align:left; padding:7px 8px; border-bottom:2px solid var(--teal); white-space:nowrap; }
.ftr-subj td { padding:8px 8px; border-bottom:1px solid var(--border-soft); vertical-align:middle; }
.ftr-subj .r { text-align:right; }
.ftr-subj tr:last-child td { border-bottom:0; }
.ftr-subj-name { overflow-wrap:anywhere; line-height:1.3; color:var(--text); }
.ftr-subj-scroll { max-height:268px; overflow-y:auto; overflow-x:hidden; }
.ftr-subj thead th { position:sticky; top:0; z-index:1; }
.ftr-avg { font-weight:600; }
.ftr-search-sm { width:170px; }

/* panels */
.ftr-panel { background:var(--bg); border:1px solid var(--border); border-radius:6px; margin-bottom:18px; overflow:hidden; min-width:0; }
.ftr-panel-head { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap; padding:12px 16px; }
.ftr-panel-title { font-size:16.5px; font-weight:600; color:var(--accent); border-left:3px solid var(--teal); padding-left:8px; line-height:1.3; }
.ftr-panel-sub { padding-left:11px; }
.ftr-panel-sub { font-size:13.5px; color:var(--muted); }
.ftr-panel-tools { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
.ftr-panel-body { padding:4px 16px 16px; }
.ftr-search { height:32px; border:1px solid var(--border); border-radius:6px; padding:0 10px; font-size:13.5px; width:240px; background:var(--bg); color:var(--text); }

/* score bands */
.ftr-band-bar { display:flex; gap:2px; height:22px; border-radius:3px; overflow:hidden; }
.ftr-band-seg { all:unset; box-sizing:border-box; background:var(--c); color:#fff; font-size:13px; font-weight:700; cursor:pointer;
	display:flex; align-items:center; justify-content:center; min-width:4px; }
.ftr-band-seg:hover { filter:brightness(1.1); }
.ftr-band-keys { display:flex; gap:20px; flex-wrap:wrap; margin-top:10px; }
.ftr-band-key { all:unset; display:inline-flex; align-items:center; gap:6px; font-size:14px; color:var(--text-2); cursor:pointer; }
.ftr-band-key[disabled] { cursor:default; opacity:.6; }
.ftr-band-key b { color:var(--text); }
.ftr-band-key .sw { width:10px; height:10px; border-radius:2px; }

/* to follow up */
.ftr-attention { padding-bottom:4px; }
.ftr-att { all:unset; box-sizing:border-box; display:flex; align-items:baseline; gap:12px; width:100%; padding:8px 16px; cursor:pointer;
	font-size:14.5px; color:var(--text-2); border-top:1px solid var(--border-soft); }
.ftr-att:hover { background:var(--hover); }
.ftr-att b { min-width:30px; text-align:right; color:var(--bad); font-weight:600; }
.ftr-att-go { margin-left:auto; color:var(--link); font-size:13.5px; }

/* tabs: segmented, active = navy */
.ftr-tabs-bar { display:flex; justify-content:space-between; align-items:center; gap:10px; flex-wrap:wrap;
	padding:8px 16px 10px; border-bottom:1px solid var(--border); }
.ftr-tabs { display:inline-flex; gap:4px; flex-wrap:wrap; background:var(--bg-soft); border:1px solid var(--border); border-radius:8px; padding:3px; }
.ftr-tabs button { border:0; background:transparent; color:var(--text-2); font-size:14px; font-weight:600; padding:6px 14px;
	border-radius:6px; cursor:pointer; display:inline-flex; align-items:center; gap:7px; }
.ftr-tabs button:hover { background:var(--bg); color:var(--accent); }
.ftr-tabs button.is-on { background:var(--accent); color:#fff; }
.ftr-badge { background:var(--border); color:var(--text-2); border-radius:10px; padding:0 8px; font-size:12px; font-weight:700; line-height:18px; }
.ftr-tabs button.is-on .ftr-badge { background:var(--teal); color:#fff; }

/* tables: light header, rules, sticky first column */
.ftr-table { width:100%; border-collapse:separate; border-spacing:0; font-size:14px; color:var(--text); }
.ftr-table th { position:sticky; top:0; z-index:2; background:var(--accent); color:var(--head-text); text-align:left; font-weight:600;
	padding:10px 12px; white-space:nowrap; cursor:pointer; user-select:none; font-size:13px; border-bottom:2px solid var(--teal); }
.ftr-table th.is-sorted { background:color-mix(in srgb, var(--accent) 82%, #fff); }
.ftr-table tbody tr:nth-child(even) td { background:color-mix(in srgb, var(--accent) 3%, var(--bg)); }
.ftr-sort { opacity:.7; font-size:9px; margin-left:3px; }
.ftr-table td { padding:9px 12px; border-bottom:1px solid var(--border-soft); vertical-align:top; background:var(--bg); }
.ftr-table td.nw, .ftr-nw { white-space:nowrap; }
.ftr-table tbody tr:hover td { background:var(--hover); }
.ftr-table th:first-child, .ftr-table td:first-child { position:sticky; left:0; z-index:1; box-shadow:inset -1px 0 0 var(--border); }
.ftr-table th:first-child { z-index:3; }
.ftr-table td:first-child { min-width:250px; }
.ftr-data .ftr-table td { white-space:nowrap; }
.ftr-data .ftr-table td .ftr-muted { white-space:nowrap; }

/* candidate detail: section score rows */
.ftr-sec-row { display:grid; grid-template-columns:minmax(120px,240px) 1fr 86px; align-items:center; gap:10px; padding:5px 6px; }
.ftr-sec-name { font-size:12.5px; font-weight:600; color:var(--text-2); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.modal-body .ftr-root { padding: 0; }
.ftr-filter-row { display:flex; flex-wrap:wrap; gap:12px 14px; align-items:flex-end; }
.ftr-f { display:flex; flex-direction:column; gap:3px; }
.ftr-f label { font-size:13.5px; font-weight:600; color:var(--text-2); margin:0 0 2px; }
.ftr-f input[type=date] { height:34px; border:1px solid var(--border); border-radius:6px; padding:0 8px; font-size:14px; background:var(--bg); color:var(--text); }
.ftr-ms { position:relative; min-width:160px; max-width:230px; }
.ftr-ms-box { display:flex; flex-wrap:wrap; align-items:center; gap:4px; padding:3px 8px; border:1px solid var(--border);
	border-radius:6px; background:var(--bg); cursor:pointer; min-height:34px; }
.ftr-ms.open .ftr-ms-box { border-color:#274C77; box-shadow:0 0 0 3px rgba(39,76,119,.15); }
.ftr-ms-ph { font-size:14px; color:var(--muted); }
.ftr-ms-chip { display:inline-flex; align-items:center; gap:4px; background:rgba(42,120,214,.12); color:var(--text-2); border-radius:4px;
	padding:1px 5px 1px 7px; font-size:12px; font-weight:600; max-width:120px; }
.ftr-ms-chip .txt { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ftr-ms-chip .x { cursor:pointer; opacity:.7; }
.ftr-ms-more { font-size:11px; color:var(--muted); font-weight:600; }
.ftr-ms-panel { display:none; position:absolute; top:calc(100% + 4px); left:0; z-index:60; background:var(--bg);
	border:1px solid var(--border); border-radius:10px; box-shadow:0 10px 24px -8px rgba(16,24,40,.25);
	width:max(100%,270px); max-width:min(360px,90vw); max-height:300px; overflow-y:auto; }
.ftr-ms.open .ftr-ms-panel { display:block; }
.ftr-ms-search { position:sticky; top:0; background:var(--bg); padding:6px; border-bottom:1px solid var(--border-soft); }
.ftr-ms-search input { width:100%; padding:5px 8px; border:1px solid var(--border); border-radius:6px; font-size:12px; background:var(--bg); color:var(--text); }
.ftr-ms-actions { display:flex; justify-content:space-between; padding:5px 8px; border-bottom:1px solid var(--border-soft); font-size:11px; }
.ftr-ms-actions a { color:var(--link); cursor:pointer; font-weight:600; }
.ftr-ms-opt { display:flex; gap:8px; padding:7px 10px; font-size:14px; cursor:pointer; margin:0; font-weight:400; color:var(--text); }
.ftr-ms-opt:hover { background:var(--hover); }
.ftr-ms-empty { padding:10px; font-size:12px; color:var(--muted); text-align:center; }
.ftr-table-scroll { max-height:520px; overflow:auto; }
.ftr-table-scroll.ftr-short { max-height:360px; }
.ftr-dd-scroll { max-height:65vh; overflow:auto; border:1px solid var(--border); border-radius:8px; }
.ftr-pill { display:inline-block; border:1px solid color-mix(in srgb, var(--c) 45%, transparent); color:var(--c);
	background:color-mix(in srgb, var(--c) 10%, transparent); border-radius:20px; padding:2px 9px; font-size:12px; font-weight:700; white-space:nowrap; }
:root[data-theme="dark"] .ftr-pill { color:color-mix(in srgb, var(--c) 70%, #fff); }
.ftr-warn { color:#b42318; font-size:10.5px; font-weight:700; margin-top:2px; white-space:nowrap; }
.ftr-red { color:#d03b3b; }
.ftr-cand { font-weight:600; cursor:pointer; color:var(--link); }
.ftr-muted { color:var(--muted); font-size:12.5px; }
.ftr-num { font-weight:700; cursor:pointer; color:var(--link); }
.ftr-num.is-red { color:#d03b3b; }
.ftr-zero { color:var(--border); }
.ftr-count { font-weight:600; }
.ftr-count.is-short { color:var(--bad); }
.ftr-empty { padding:24px; text-align:center; color:var(--muted); font-size:14px; }
.ftr-score { min-width:84px; }
.ftr-score b { font-size:14px; }
.ftr-score-track { height:5px; background:var(--track); border-radius:99px; overflow:hidden; margin-top:3px; }
.ftr-score-track > div { height:100%; border-radius:99px; }
.ftr-trunc { display:block; max-width:260px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
a.ftr-trunc { color:var(--link); }
.ftr-more { display:flex; align-items:center; gap:10px; padding:10px 14px; font-size:13px; color:var(--text-2);
	border-top:1px solid var(--border-soft); background:var(--bg-soft); position:sticky; left:0; }
.ftr-sec-row.is-static { cursor:default; grid-template-columns:minmax(120px,240px) 1fr 86px; }
.ftr-fun-track { height:22px; background:var(--track); border-radius:6px; overflow:hidden; }
.ftr-fun-bar { height:100%; border-radius:0 4px 4px 0; background:#2a78d6; transition:width .5s ease; }
.ftr-fun-val { font-size:12.5px; text-align:right; white-space:nowrap; }
.ftr-batch { display:inline-flex; align-items:center; gap:8px; max-width:420px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; vertical-align:top; }
.ftr-mode .sw { width:9px; height:9px; border-radius:50%; display:inline-block; }
.ftr-mode { display:inline-flex; align-items:center; gap:6px; font-weight:600; white-space:nowrap; }
.ftr-tip { position:fixed; z-index:1100; pointer-events:none; background:#0F172A; color:#fff; font-size:11.5px; line-height:1.45;
	padding:6px 9px; border-radius:7px; box-shadow:0 6px 18px rgba(0,0,0,.25); opacity:0; transition:opacity .1s ease; max-width:280px; }
.ftr-tip.show { opacity:1; }
/* drilldown + detail */
.ftr-dd-bar { display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; }
.ftr-detail-top { display:flex; justify-content:flex-end; gap:6px; }
.ftr-sec { font-size:11px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.07em; margin:14px 0 6px; }
.ftr-profile { display:grid; grid-template-columns:repeat(auto-fill,minmax(190px,1fr)); gap:8px 16px;
	background:var(--bg-soft); border:1px solid var(--border); border-radius:10px; padding:12px 14px; }
.ftr-pv { font-size:13px; font-weight:600; color:var(--text); overflow-wrap:anywhere; }
.ftr-journey { display:flex; gap:0; overflow-x:auto; padding:6px 2px 4px; }
.ftr-step { position:relative; min-width:200px; max-width:240px; padding:18px 12px 4px 0; border-top:3px solid #2a78d6; margin-right:6px; }
.ftr-step.is-done { border-top-color:#94A3B8; }
.ftr-step-dot { position:absolute; top:-8px; left:0; width:13px; height:13px; border-radius:50%; background:#2a78d6; border:2px solid var(--bg); }
.ftr-step.is-done .ftr-step-dot { background:#94A3B8; }
.ftr-step-title { font-size:12.5px; font-weight:700; color:var(--text); }
.ftr-res { border:1px solid var(--border); border-radius:12px; background:var(--bg); padding:12px 14px; margin-bottom:10px; }
.ftr-res-head { display:flex; justify-content:space-between; gap:10px; flex-wrap:wrap; align-items:center; font-size:12.5px;
	border-bottom:1px solid var(--border-soft); padding-bottom:8px; margin-bottom:10px; }
.ftr-res-links { display:flex; gap:12px; }
.ftr-res-links a { font-weight:600; color:var(--link); }
.ftr-res-body { display:flex; gap:20px; align-items:center; flex-wrap:wrap; }
.ftr-res-stats { display:grid; grid-template-columns:repeat(auto-fill,minmax(150px,1fr)); gap:8px 16px; flex:1; min-width:220px; }
.ftr-ring { width:104px; height:104px; border-radius:50%; flex-shrink:0;
	background:conic-gradient(var(--c) calc(var(--p) * 1%), var(--track) 0); display:flex; align-items:center; justify-content:center; }
.ftr-ring-in { width:80px; height:80px; border-radius:50%; background:var(--bg); display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; }
.ftr-ring-in b { font-size:19px; line-height:1.1; }
.ftr-ring-in span { font-size:9.5px; color:var(--muted); font-weight:600; padding:0 6px; }
.ftr-sub-title { font-size:11px; font-weight:700; color:var(--link); text-transform:uppercase; letter-spacing:.05em; margin:12px 0 4px; }
.ftr-note { background:var(--bg-soft); border:1px solid var(--border-soft); border-radius:8px; padding:8px 10px; font-size:12.5px; white-space:pre-wrap; overflow-wrap:anywhere; }
.ftr-answers { margin-top:10px; }
.ftr-answers summary { cursor:pointer; font-size:11px; font-weight:700; color:var(--link); text-transform:uppercase; letter-spacing:.05em; }
.ftr-qa { border-left:3px solid var(--border); padding:4px 0 4px 10px; margin:8px 0; }
.ftr-q { font-size:12.5px; font-weight:700; color:var(--text); white-space:pre-wrap; }
.ftr-a { font-size:12.5px; color:var(--text-2); white-space:pre-wrap; overflow-wrap:anywhere; margin-top:3px; }
@media (max-width: 1100px) { .ftr-summary { grid-template-columns:repeat(3,minmax(0,1fr)); } .ftr-pair { grid-template-columns:1fr; } }
@media (max-width: 900px) { .ftr-f-btns { margin-left:0; } .ftr-presets-note { margin-left:0; } }
@media (max-width: 600px) { .ftr-root { padding:12px 10px 40px; } .ftr-search { width:100%; } .ftr-ms { max-width:none; width:100%; }
	.ftr-f { width:100%; } .ftr-summary { grid-template-columns:1fr 1fr; }
	.ftr-sec-row { grid-template-columns:110px 1fr 70px; } }
@media (prefers-reduced-motion: reduce) { .ftr-root * { transition:none !important; } }
`;
