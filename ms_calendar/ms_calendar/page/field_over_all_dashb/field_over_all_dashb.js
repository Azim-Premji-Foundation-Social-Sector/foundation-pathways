frappe.pages['field-over-all-dashb'].on_page_load = function (wrapper) {
	var page = frappe.ui.make_app_page({
		parent: wrapper,
		title: 'Field Over All Dashboard',
		single_column: true
	});

	// ── Data comes from the server ────────────────────────────────────────
	// The page used to download every Field Registration Form record (~1.4
	// lakh) and count in the browser — far too slow on live. Now the server
	// counts (ms_calendar.api.ms_field.get_field_overall_data): the page gets
	// the table numbers, status cards and drop-down options only, and the
	// candidate rows behind a number are fetched when it is clicked
	// (get_field_overall_records). Stages, rows and the state / RP-ST-HL-LH /
	// pipeline-row rules all live on the server, shared with the Excel file.
	let STAGES = [];
	const DATA_COLS = ['RP', 'ST', 'HL', 'LH'];
	const SUB_COLS = ['RP', 'ST', 'HL', 'LH', 'Total'];
	let _states = [], _data = {}, _summary = [], _total = 0;
	let _reqSeq = 0;   // ignore replies to older requests when filters change quickly

	// ── Styles ────────────────────────────────────────────────────────────
	$(wrapper).find('.page-content').append(`
	<style>
		.fod-bar{margin:14px 20px 0;padding:12px 16px;background:#fff;border:1px solid #e5e7eb;border-radius:8px}
		.fod-filters-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
		.fod-filters-div{width:1px;align-self:stretch;background:#e5e7eb;margin:0 2px}
		.fod-bar label{font-size:12px;font-weight:600;color:#374151}
		.fod-bar input[type=date],.fod-bar select{height:30px;padding:4px 8px;border:1px solid #d1d5db;border-radius:5px;font-size:12px;color:#111;background:#fff;min-width:120px}
		.fod-dt{font-size:12px;color:#9ca3af}
		.fod-btn{display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:6px;font-weight:600;font-size:12px;border:none;cursor:pointer;transition:background .15s,box-shadow .15s,transform .1s}
		.btn-blue{background:#1e40af;color:#fff}.btn-blue:hover{background:#1d3a8a}
		.btn-grey{background:#f3f4f6;color:#374151;border:1px solid #d1d5db}.btn-grey:hover{background:#e5e7eb}
		.fod-xl-btn{display:inline-flex;align-items:center;gap:6px;padding:6px 14px;border-radius:6px;font-weight:600;font-size:12px;border:1px solid #2F7D4F;cursor:pointer;background:#2F7D4F;color:#fff;transition:background .15s}
		.fod-xl-btn:hover{background:#276a43}
		.fod-xl-btn:disabled{opacity:.7;cursor:wait;transform:none}
		.fod-xl-btn .ic{display:inline-flex;font-size:14px}
		.fod-xl-btn .spin{display:inline-block;width:13px;height:13px;border:2px solid rgba(255,255,255,.4);border-top-color:#fff;border-radius:50%;animation:fod-spin .7s linear infinite}
		@keyframes fod-spin{to{transform:rotate(360deg)}}
		.fod-sec{margin:14px 20px;background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:14px 16px}
		.fod-sec-h{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px;padding-bottom:8px;border-bottom:1px solid #e5e7eb}
		.fod-sec-t{font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#1A3550}
		.fod-sec-s{font-size:12px;color:#6b7280}
		.fod-wrap{overflow:auto;max-height:calc(100vh - 230px)}
		.fod-load{padding:60px;text-align:center;color:#9ca3af;font-size:14px}
		.fod-tbl{border-collapse:collapse;font-size:12px;white-space:nowrap}
		.fod-tbl th,.fod-tbl td{border:1px solid #d5dce5;padding:7px 10px;text-align:center;vertical-align:middle;line-height:1.35}
		.fod-tbl thead th{padding:8px 10px}
		.fod-tbl .c-stage{width:130px;min-width:130px;max-width:130px;font-weight:700;white-space:normal;position:sticky;left:0;z-index:12}
		.fod-tbl .c-status{min-width:260px;text-align:left;white-space:normal;position:sticky;left:131px;z-index:12;box-shadow:3px 0 6px -3px rgba(0,0,0,.25)}
		.fod-tbl tr.r-first > td{border-top:2px solid #8fa9c4}
		.fod-tbl .g-start{border-left:2px solid #8fa9c4}
		.fod-tbl thead .c-stage,.fod-tbl thead .c-status{z-index:25}
		.fod-tbl .c-num{min-width:44px;font-variant-numeric:tabular-nums;cursor:pointer}
		.fod-tbl .c-num:hover{filter:brightness(0.88)}
		.fod-tbl .c-tot{font-weight:700;background:#BDD7EE!important;color:#1F497D!important}
		.fod-tbl .r-total .c-stage,.fod-tbl .r-total .c-status{background:#BDD7EE!important;font-weight:700;color:#1F497D!important}
		.fod-tbl .r-total .c-num{background:#BDD7EE!important;font-weight:700;color:#1F497D!important}
		.fod-tbl .r-total .c-tot{background:#9ab8d4!important;color:#1F497D!important}
		.fod-tbl thead th{position:sticky;top:0;z-index:20;font-weight:700}
		.fod-tbl thead tr:nth-child(2) th{top:32px;z-index:19}
		.fod-ms{position:relative;min-width:150px;max-width:230px}
		.fod-ms-box{display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding:3px 6px;border:1px solid #d1d5db;border-radius:5px;background:#fff;cursor:pointer;min-height:26px}
		.fod-ms-box:hover{border-color:#9ca3af}
		.fod-ms.open .fod-ms-box{border-color:#1e40af;box-shadow:0 0 0 2px rgba(30,64,175,.12)}
		.fod-ms-ph{font-size:12px;color:#9ca3af;padding:2px 2px}
		.fod-ms-chip{display:inline-flex;align-items:center;gap:4px;background:#e0e7ff;color:#1e3a8a;border-radius:4px;padding:1px 5px 1px 7px;font-size:11px;font-weight:600;max-width:120px}
		.fod-ms-chip span.txt{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
		.fod-ms-chip .x{cursor:pointer;font-size:12px;line-height:1;opacity:.7;padding:0 1px}
		.fod-ms-chip .x:hover{opacity:1}
		.fod-ms-more{font-size:11px;color:#6b7280;font-weight:600;padding:1px 4px}
		.fod-ms-panel{display:none;position:absolute;top:calc(100% + 4px);left:0;z-index:60;background:#fff;border:1px solid #d1d5db;border-radius:6px;box-shadow:0 6px 18px rgba(0,0,0,.15);width:max(100%,270px);max-width:min(360px,90vw);max-height:300px;overflow-y:auto;overflow-x:hidden}
		.fod-ms.open .fod-ms-panel{display:block}
		.fod-ms-search{position:sticky;top:0;background:#fff;padding:6px;border-bottom:1px solid #eee}
		.fod-ms-search input{width:100%;padding:4px 7px;border:1px solid #d1d5db;border-radius:4px;font-size:12px}
		.fod-ms-actions{display:flex;justify-content:space-between;padding:5px 8px;border-bottom:1px solid #eee;font-size:11px}
		.fod-ms-actions a{color:#1e40af;cursor:pointer;font-weight:600}
		.fod-ms-opt{display:flex;align-items:flex-start;gap:8px;padding:6px 10px;font-size:12px;cursor:pointer;white-space:normal;line-height:1.35}
		.fod-ms-opt:hover{background:#f3f4f6}
		.fod-ms-opt input{margin:2px 0 0;flex:none}
		.fod-ms-opt span{overflow-wrap:anywhere}
		.fod-ms-empty{padding:10px;font-size:12px;color:#9ca3af;text-align:center}
		.ss-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px}
		.ss-card{position:relative;background:#fff;border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px 10px;text-align:left;transition:border-color .15s,transform .1s;display:flex;flex-direction:column;justify-content:space-between;min-height:88px}
		.ss-card:hover{border-color:#1A3550;transform:translateY(-1px)}
		.ss-card .l{font-size:11.5px;color:#475569;font-weight:600;line-height:1.3;padding-right:16px;min-height:30px}
		.ss-card .n{font-size:24px;font-weight:700;line-height:1.15;color:#1A3550;font-variant-numeric:tabular-nums;margin-top:6px}
		.ss-card .p{font-size:11px;color:#6b7280;font-variant-numeric:tabular-nums;margin-top:2px}
		.ss-card .i{position:absolute;top:8px;right:9px;font-size:12px;color:#9ca3af;cursor:help;line-height:1}
		.ss-card.ss-all{background:#1A3550;border-color:#1A3550}
		.ss-card.ss-all .l,.ss-card.ss-all .p,.ss-card.ss-all .i{color:#c7d7ea}.ss-card.ss-all .n{color:#fff}
		.fod-recs-dialog{padding:0!important}
		.fod-recs-dialog .modal-dialog{max-width:95vw!important;width:95vw!important;height:92vh!important;margin:4vh auto!important}
		.fod-recs-dialog .modal-content{height:92vh!important;border-radius:8px!important;display:flex;flex-direction:column}
		.fod-recs-dialog .modal-body{flex:1 1 auto;overflow:hidden;display:flex;flex-direction:column}
		.fod-recs-dialog .msgprint{flex:1 1 auto;display:flex;flex-direction:column;min-height:0}
		.fod-recs-dialog .fod-rec-scroll{flex:1 1 auto;min-height:0;max-height:none!important}
	</style>
	<div class="fod-bar">
		<div class="fod-filters-row">
			<label>From:</label><input type="date" id="f-from"/>
			<label>To:</label><input type="date" id="f-to"/>
			<div class="fod-ms" id="f-state" data-placeholder="All States"></div>
			<div class="fod-ms" id="f-district" data-placeholder="All Districts"></div>
			<div class="fod-ms" id="f-source" data-placeholder="All Sources"></div>
			<div class="fod-ms" id="f-role" data-placeholder="All Roles"></div>
			<div class="fod-ms" id="f-department" data-placeholder="All Departments"></div>
			<div class="fod-ms" id="f-location" data-placeholder="All Locations"></div>
			<div class="fod-filters-div"></div>
			<button class="fod-btn btn-blue" id="f-apply">Apply</button>
			<button class="fod-btn btn-grey"  id="f-clear">Clear</button>
			<button class="fod-xl-btn" id="f-xl"><span class="ic">&#8659;</span> Download Excel</button>
			<div class="fod-filters-div"></div>
			<span class="fod-dt" id="f-dt"></span>
		</div>
	</div>
	<div class="fod-sec">
		<div class="fod-sec-h">
			<span class="fod-sec-t">Stage-wise Summary by State</span>
			<span class="fod-sec-s">RP / ST / HL / LH = Resource Person / School Teacher / Health / Livelihood · click a number to see the candidates</span>
		</div>
		<div class="fod-wrap" id="f-wrap"><div class="fod-load">Loading…</div></div>
	</div>
	<div class="fod-sec" id="ss-wrap" style="display:none">
		<div class="fod-sec-h">
			<span class="fod-sec-t">Application Status Summary</span>
			<span class="fod-sec-s" id="ss-sub"></span>
		</div>
		<div class="ss-grid" id="ss-grid"></div>
	</div>`);

	// Escapes text for both HTML content and (double-quoted) attribute
	// contexts — option values come straight from DB fields (district,
	// role, department, ...) with no guarantee they're free of < > & ",
	// and were previously inserted as raw HTML/attribute text.
	function escHtml(s) {
		return (s == null ? '' : String(s))
			.replace(/&/g, '&amp;')
			.replace(/</g, '&lt;')
			.replace(/>/g, '&gt;')
			.replace(/"/g, '&quot;');
	}

	// ── Multiselect (tag/chip) widget ─────────────────────────────────────
	// Each filter is a plain div#f-xxx; this turns it into a chip-input
	// multiselect and exposes get/setOptions/val via $.data(el, 'fodMs').
	function makeMultiselect($el, onChange) {
		var placeholder = $el.data('placeholder') || 'All';
		var options = []; // full list of selectable string values
		var selected = []; // currently-selected string values

		$el.html(
			'<div class="fod-ms-box"><span class="fod-ms-ph">' + escHtml(placeholder) + '</span></div>' +
			'<div class="fod-ms-panel">' +
				'<div class="fod-ms-search"><input type="text" placeholder="Search…"/></div>' +
				'<div class="fod-ms-actions"><a class="fod-ms-all">Select all</a><a class="fod-ms-none">Clear</a></div>' +
				'<div class="fod-ms-list"></div>' +
			'</div>'
		);
		var $box = $el.find('.fod-ms-box');
		var $panel = $el.find('.fod-ms-panel');
		var $search = $el.find('.fod-ms-search input');
		var $list = $el.find('.fod-ms-list');

		function renderBox() {
			$box.empty();
			if (!selected.length) {
				$box.append('<span class="fod-ms-ph">' + escHtml(placeholder) + '</span>');
				return;
			}
			var shown = selected.slice(0, 2);
			shown.forEach(function (v) {
				var esc = escHtml(v);
				$box.append(
					'<span class="fod-ms-chip" title="' + esc + '">' +
						'<span class="txt">' + esc + '</span><span class="x" data-v="' + esc + '">&times;</span>' +
					'</span>'
				);
			});
			if (selected.length > shown.length) {
				$box.append('<span class="fod-ms-more">+' + (selected.length - shown.length) + ' more</span>');
			}
		}

		function renderList(filterText) {
			var q = (filterText || '').toLowerCase();
			$list.empty();
			var matches = options.filter(function (v) { return v.toLowerCase().indexOf(q) !== -1; });
			if (!matches.length) {
				$list.append('<div class="fod-ms-empty">No matches</div>');
				return;
			}
			matches.forEach(function (v) {
				var checked = selected.indexOf(v) !== -1;
				var esc = escHtml(v);
				$list.append(
					'<label class="fod-ms-opt"><input type="checkbox" data-v="' + esc + '"' + (checked ? ' checked' : '') + '/>' +
						'<span>' + esc + '</span></label>'
				);
			});
		}

		function open() {
			if ($el.hasClass('open')) return;
			$('.fod-ms.open').each(function () { $(this).removeClass('open'); });
			$el.addClass('open');
			renderList($search.val());
			$search.val('').trigger('focus');
		}
		function close() { $el.removeClass('open'); }

		$box.on('click', function (e) {
			if ($(e.target).hasClass('x')) return; // handled below
			$el.hasClass('open') ? close() : open();
		});
		$box.on('click', '.x', function (e) {
			e.stopPropagation();
			var v = $(this).data('v').toString();
			selected = selected.filter(function (s) { return s !== v; });
			renderBox();
			if ($el.hasClass('open')) renderList($search.val());
			onChange(selected.slice());
		});
		$search.on('input', function () { renderList($(this).val()); });
		$search.on('click', function (e) { e.stopPropagation(); });
		$list.on('click', '.fod-ms-opt', function (e) {
			e.stopPropagation();
		});
		$list.on('change', 'input[type=checkbox]', function () {
			var v = $(this).data('v').toString();
			if (this.checked) {
				if (selected.indexOf(v) === -1) selected.push(v);
			} else {
				selected = selected.filter(function (s) { return s !== v; });
			}
			renderBox();
			onChange(selected.slice());
		});
		$el.find('.fod-ms-all').on('click', function (e) {
			e.stopPropagation();
			var q = ($search.val() || '').toLowerCase();
			var visible = options.filter(function (v) { return v.toLowerCase().indexOf(q) !== -1; });
			visible.forEach(function (v) { if (selected.indexOf(v) === -1) selected.push(v); });
			renderBox(); renderList($search.val());
			onChange(selected.slice());
		});
		$el.find('.fod-ms-none').on('click', function (e) {
			e.stopPropagation();
			selected = [];
			renderBox(); renderList($search.val());
			onChange(selected.slice());
		});

		var api = {
			setOptions: function (opts) {
				options = opts.slice();
				selected = selected.filter(function (s) { return options.indexOf(s) !== -1; });
				renderBox();
				if ($el.hasClass('open')) renderList($search.val());
			},
			val: function () { return selected.slice(); },
			setVal: function (vals) {
				selected = (vals || []).filter(function (s) { return options.indexOf(s) !== -1; });
				renderBox();
			},
			clear: function () { selected = []; renderBox(); }
		};
		$el.data('fodMs', api);
		return api;
	}

	// Global: close any open multiselect when clicking elsewhere on the page.
	// Unbind first in case on_page_load runs again for this same page instance.
	$(document).off('click.fodMsOutside').on('click.fodMsOutside', function (e) {
		if ($(e.target).closest('.fod-ms').length) return;
		$(wrapper).find('.fod-ms.open').removeClass('open');
	});

	const MS_IDS = ['f-state', 'f-district', 'f-source', 'f-role', 'f-department', 'f-location'];
	const _msWidgets = {};
	let _msTimer = null;
	MS_IDS.forEach(function (id) {
		_msWidgets[id] = makeMultiselect($(wrapper).find('#' + id), function () {
			clearTimeout(_msTimer);
			_msTimer = setTimeout(function () { loadData(false); }, 300);
		});
	});
	function msVal(id) { return _msWidgets[id].val(); }

	// ── Event handlers ────────────────────────────────────────────────────
	// Bound once here (not inside renderSummary, which re-runs on every
	// filter change). Rows are fetched from the server on click.
	$(wrapper).find('#ss-grid').on('click', '.ss-card', function () {
		var status = $(this).attr('data-status') || '';
		openRecords(status || 'Overall', { status: status });
	});
	$(wrapper).find('#f-apply').on('click', function () { loadData(true); });
	$(wrapper).find('#f-clear').on('click', function () {
		$(wrapper).find('#f-from,#f-to').val('');
		MS_IDS.forEach(function (id) { _msWidgets[id].clear(); });
		loadData(true);
	});
	$(wrapper).find('#f-xl').on('click', function () {
		const $btn = $(this);
		if ($btn.prop('disabled')) return;
		const from = $(wrapper).find('#f-from').val();
		const to = $(wrapper).find('#f-to').val();
		let url = '/api/method/ms_calendar.api.ms_field.download_field_overall_excel';
		const p = [];
		if (from) p.push('from_date=' + encodeURIComponent(from));
		if (to) p.push('to_date=' + encodeURIComponent(to));
		var paramName = { 'f-state': 'state', 'f-district': 'district', 'f-source': 'source', 'f-role': 'role', 'f-department': 'department', 'f-location': 'location' };
		MS_IDS.forEach(function (id) {
			var vals = msVal(id);
			if (vals.length) p.push(paramName[id] + '=' + encodeURIComponent(JSON.stringify(vals)));
		});
		if (p.length) url += '?' + p.join('&');

		// Visual feedback while the file generates — the request is a plain
		// navigation (needed so the browser's download/save-as flow kicks
		// in), so there's no XHR "done" event to key off; re-enable after a
		// fixed delay just to restore the button for a possible re-click.
		var origHtml = $btn.html();
		$btn.prop('disabled', true).html('<span class="spin"></span> Preparing file…');
		setTimeout(function () { $btn.prop('disabled', false).html(origHtml); }, 3000);

		window.location.href = url;
	});

	// Current filters as server arguments (multiselects as JSON arrays).
	function filterArgs() {
		var args = {
			from_date: $(wrapper).find('#f-from').val() || '',
			to_date: $(wrapper).find('#f-to').val() || ''
		};
		var paramName = { 'f-state': 'state', 'f-district': 'district', 'f-source': 'source', 'f-role': 'role', 'f-department': 'department', 'f-location': 'location' };
		MS_IDS.forEach(function (id) {
			var vals = msVal(id);
			if (vals.length) args[paramName[id]] = JSON.stringify(vals);
		});
		return args;
	}

	// ── Load ──────────────────────────────────────────────────────────────
	// withOptions: refresh the filter drop-downs too (page load / Apply /
	// Clear). A drop-down change only redraws the numbers.
	function loadData(withOptions) {
		var seq = ++_reqSeq;
		if (withOptions !== false) {
			$(wrapper).find('#f-wrap').html('<div class="fod-load">Loading dashboard…</div>');
			$(wrapper).find('#ss-wrap').hide();
		} else {
			$(wrapper).find('#f-wrap, #ss-grid').css('opacity', 0.5);
		}
		$(wrapper).find('#f-dt').text('Date of Report: ' + frappe.datetime.now_date());
		frappe.call({
			method: 'ms_calendar.api.ms_field.get_field_overall_data',
			args: filterArgs(),
			callback: function (r) {
				if (seq !== _reqSeq) return;
				$(wrapper).find('#f-wrap, #ss-grid').css('opacity', '');
				var m = r.message || {};
				STAGES = m.stages || [];
				_states = m.states || [];
				_data = m.data || {};
				_summary = m.summary || [];
				_total = m.total || 0;
				if (withOptions !== false) {
					var o = m.options || {};
					_msWidgets['f-state'].setOptions(o.state || []);
					_msWidgets['f-district'].setOptions(o.district || []);
					_msWidgets['f-source'].setOptions(o.source || []);
					_msWidgets['f-role'].setOptions(o.role || []);
					_msWidgets['f-department'].setOptions(o.department || []);
					_msWidgets['f-location'].setOptions(o.location || []);
				}
				renderTable();
				renderSummary();
			},
			error: function () {
				if (seq !== _reqSeq) return;
				$(wrapper).find('#f-wrap, #ss-grid').css('opacity', '');
				$(wrapper).find('#f-wrap').html('<div class="fod-load">Failed to load. Please refresh.</div>');
			}
		});
	}

	// Candidate rows behind one number (cell or status card), from the server.
	function openRecords(title, extra) {
		var args = Object.assign(filterArgs(), extra);
		frappe.call({
			method: 'ms_calendar.api.ms_field.get_field_overall_records',
			args: args,
			freeze: true,
			freeze_message: __('Loading candidates…'),
			callback: function (r) {
				var m = r.message || {};
				var rows = m.rows || [];
				if (!rows.length) { frappe.msgprint('No records found.'); return; }
				showRecordsDialog(title, rows, m.headers || [], function (row) { return row; });
			}
		});
	}

	function cnt(s, c, k) { return ((_data[s] || {})[c] || {})[k] || 0; }
	function stTot(s, k) { return DATA_COLS.reduce(function (a, c) { return a + cnt(s, c, k); }, 0); }

	// ── Render count table with clickable cells ───────────────────────────
	function renderTable() {
		const groups = _states.concat(['Grand Total']);
		const HDR = '#1F497D', COL_A = '#DDEBF7', COL_B = '#BDD7EE', GRAND = '#1F497D';

		let h = '<table class="fod-tbl"><thead><tr>';
		h += `<th class="c-stage" rowspan="2" style="background:${HDR};color:#fff;top:0;z-index:25">Stages</th>`;
		h += `<th class="c-status" rowspan="2" style="background:${HDR};color:#fff;top:0;z-index:25">Status</th>`;
		groups.forEach(function (g, gi) {
			const isG = gi === groups.length - 1;
			const bg = isG ? GRAND : (gi % 2 === 0 ? COL_A : COL_B);
			const fg = isG ? '#fff' : '#1e293b';
			h += `<th class="g-start" colspan="${SUB_COLS.length}" style="background:${bg};color:${fg}">${g}</th>`;
		});
		h += '</tr><tr>';
		groups.forEach(function (_, gi) {
			const isG = gi === groups.length - 1;
			const bg = isG ? GRAND : (gi % 2 === 0 ? COL_A : COL_B);
			const fg = isG ? '#fff' : '#374151';
			SUB_COLS.forEach(function (sc, si) {
				h += `<th class="c-num${si === 0 ? ' g-start' : ''}" style="background:${bg};color:${fg};${sc === 'Total' ? 'font-weight:700' : ''};">${sc}</th>`;
			});
		});
		h += '</tr></thead><tbody>';

		STAGES.forEach(function (st) {
			st.rows.forEach(function (row, ri) {
				const isTot = row.total;
				const rbg = isTot ? '#BDD7EE' : '#ffffff';
				const rfg = '#1F497D';
				var trCls = (isTot ? 'r-total ' : '') + (ri === 0 ? 'r-first' : '');
				h += `<tr${trCls ? ' class="' + trCls.trim() + '"' : ''}>`;
				if (ri === 0) {
					h += `<td class="c-stage" rowspan="${st.rows.length}" style="background:#ffffff;color:#1F497D">${st.stage}</td>`;
				}
				h += `<td class="c-status" style="background:${rbg};color:${rfg}">${row.label}</td>`;

				groups.forEach(function (g, gi) {
					const isG = gi === groups.length - 1;
					const nbg = isG ? '#1F497D' : rbg;
					const nfg = isG ? '#fff' : rfg;

					DATA_COLS.forEach(function (col, ci) {
						const v = cnt(g, col, row.key);
						const attr = 'data-state="' + g + '" data-col="' + col + '" data-rowkey="' + row.key + '"';
						h += `<td class="c-num fod-cell${ci === 0 ? ' g-start' : ''}" ${attr} style="background:${nbg};color:${nfg}">${v || ''}</td>`;
					});
					const t = stTot(g, row.key);
					const tbg = isG ? '#1F497D' : '#BDD7EE';
					h += `<td class="c-num c-tot fod-cell" data-state="${g}" data-col="Total" data-rowkey="${row.key}" style="background:${tbg};color:${isG ? '#fff' : '#000'}">${t || ''}</td>`;
				});
				h += '</tr>';
			});
		});

		h += '</tbody></table>';
		$(wrapper).find('#f-wrap').html(h);
		// Second header row sits right under the first — its real height,
		// not a fixed 32px (the gap let body rows show through when scrolled).
		var $hr = $(wrapper).find('#f-wrap thead tr');
		$hr.eq(1).children('th').css('top', $hr.eq(0).outerHeight() + 'px');
		var stageW = $(wrapper).find('#f-wrap thead .c-stage').outerWidth();
		if (stageW) $(wrapper).find('#f-wrap .c-status').css('left', stageW + 'px');

		// Click handler on number cells
		$(wrapper).find('#f-wrap').off('click.fodCell').on('click.fodCell', '.fod-cell', function () {
			var state  = $(this).data('state');
			var col    = $(this).data('col');
			var rowkey = $(this).data('rowkey');
			if (!$(this).text().trim()) return;

			var title = (state === 'Grand Total' ? 'All States' : state)
				+ ' | ' + col + ' | ' + $(this).closest('tr').find('.c-status').text().trim();
			openRecords(title, { cell_state: state, cell_col: col, rowkey: rowkey });
		});
	}

	// ── Application Status summary cards ──────────────────────────────────
	function renderSummary() {
		// Server sends [status, count] already in stage order (Application
		// Status drop-down: each round Scheduled, Select, Reject; unknown
		// statuses last, biggest first).
		const entries = _summary;
		if (!entries.length) return;
		const overallTotal = _total;

		// Overall card first — every status card below is a slice of this
		// same total (current filters applied), so it's the one number that
		// lets you sanity-check the rest at a glance. data-status="" (empty)
		// means "no status filter" for the click handler below, same
		// convention the Overall card's total already uses.
		function fmt(n) { return Number(n).toLocaleString('en-IN'); }
		let html = `<div class="ss-card ss-all" data-status="" style="cursor:pointer;">
			<span class="i" title="All candidates matching the filters above. Click to see the list.">&#9432;</span>
			<div class="l">Overall</div>
			<div class="n">${fmt(overallTotal)}</div>
			<div class="p">100% of candidates</div></div>`;
		entries.forEach(function (e) {
			var st = escHtml(e[0]);
			var pct = overallTotal ? (e[1] * 100 / overallTotal) : 0;
			html += `<div class="ss-card" data-status="${st}" style="cursor:pointer;">
				<span class="i" title="Candidates whose Application Status is &quot;${st}&quot; (filters above applied). Click to see the list.">&#9432;</span>
				<div class="l">${st}</div>
				<div class="n">${fmt(e[1])}</div>
				<div class="p">${pct < 0.1 && e[1] ? '&lt;0.1' : pct.toFixed(1)}% of total</div></div>`;
		});
		$(wrapper).find('#ss-grid').html(html);
		$(wrapper).find('#ss-sub').text(entries.length + ' statuses · in stage order · click a card to see the candidates');
		$(wrapper).find('#ss-wrap').show();
		// Click handling for these cards is bound once, outside this
		// function (see the "Event handlers" section near the top).
	}

	// ── Records dialog: CSV + Print/PDF + open in Frappe ─────────────────
	function showRecordsDialog(title, records, headers, rowFn) {
		function csvDownload() {
			var lines = [headers.join(',')];
			records.forEach(function (r) {
				lines.push(rowFn(r).map(function (v) {
					return '"' + (v || '').toString().replace(/"/g, '""') + '"';
				}).join(','));
			});
			var blob = new Blob([lines.join('\n')], { type: 'text/csv' });
			var url = URL.createObjectURL(blob);
			var a = document.createElement('a'); a.href = url;
			a.download = title.replace(/[^a-z0-9]/gi, '_').slice(0, 40) + '.csv';
			document.body.appendChild(a); a.click();
			document.body.removeChild(a); URL.revokeObjectURL(url);
		}

		var thCells = headers.map(function (h) {
			return '<th style="padding:6px 8px;white-space:nowrap;position:sticky;top:0;background:#1F497D;color:#fff;z-index:1;">' + h + '</th>';
		}).join('');

		var rows = records.map(function (r) {
			var vals = rowFn(r);
			var id = vals[0];
			var formUrl = frappe.utils.get_url_to_form
				? frappe.utils.get_url_to_form('Field Registration Form', id)
				: '/app/field-registration-form/' + encodeURIComponent(id);
			return '<tr>' + vals.map(function (v, i) {
				return i === 0
					? '<td style="padding:4px 8px;white-space:nowrap;"><a href="' + formUrl + '" target="_blank" style="color:#1F497D;font-weight:600;">' + (v || '') + '</a></td>'
					: '<td style="padding:4px 8px;">' + (v || '') + '</td>';
			}).join('') + '</tr>';
		}).join('');

		var html = '<div style="margin-bottom:8px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">'
			+ '<button id="rec-csv-btn" style="padding:5px 14px;background:#166534;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:600;">⬇ Download CSV/Excel</button>'
			+ '<button id="rec-print-btn" style="padding:5px 14px;background:#1e40af;color:#fff;border:none;border-radius:4px;cursor:pointer;font-size:12px;font-weight:600;">🖨 Print / PDF</button>'
			+ '<span style="font-size:11px;color:#6b7280;">Click the ID to open record in Frappe</span>'
			+ '</div>'
			+ '<div class="fod-rec-scroll" style="overflow:auto;max-height:65vh;">'
			+ '<table id="rec-dlg-tbl" style="width:100%;border-collapse:collapse;font-size:12px;">'
			+ '<thead><tr>' + thCells + '</tr></thead>'
			+ '<tbody>' + rows + '</tbody></table></div>';

		// Full-screen popup. Use the dialog msgprint returns: a ':visible'
		// lookup runs before the fade-in ends, so the class was never added.
		var dlg = frappe.msgprint({ title: title + ' (' + records.length + ')', wide: true, message: html });
		var $modal = (dlg && dlg.$wrapper) ? dlg.$wrapper : $('.modal.msgprint-dialog').last();
		$modal.addClass('fod-recs-dialog');
		// msgprint reuses one dialog: drop the full-screen class when it closes
		// so later normal messages on this page are not full screen.
		$modal.one('hidden.bs.modal', function () { $modal.removeClass('fod-recs-dialog'); });

		setTimeout(function () {
			$('#rec-csv-btn').off('click').on('click', csvDownload);
			$('#rec-print-btn').off('click').on('click', function () {
				var tbl = document.getElementById('rec-dlg-tbl');
				var w = window.open('', '_blank');
				w.document.open();
				w.document.write('<html><head><title>' + title + '</title>'
					+ '<style>body{font-family:sans-serif}table{border-collapse:collapse;font-size:12px;width:100%}'
					+ 'th,td{border:1px solid #ccc;padding:4px 8px;text-align:left}'
					+ 'th{background:#1F497D;color:#fff}a{color:#1F497D}</style></head><body>'
					+ '<h3>' + title + ' (' + records.length + ')</h3>'
					+ (tbl ? tbl.outerHTML : '') + '</body></html>');
				w.document.close(); w.focus(); w.print();
			});
		}, 100);
	}

	loadData();
};
