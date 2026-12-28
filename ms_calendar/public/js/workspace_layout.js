// Every workspace page (/app/<workspace>): full width, and the left sidebar
// starts hidden. "Show sidebar" (top right of the page) or Frappe's ☰ button
// brings it back for that page only — opening another workspace (e.g. from
// the sidebar itself) hides it again.
// Loaded on every desk page via app_include_js; it only touches the
// Workspaces page (#page-Workspaces), so forms, lists and other pages keep
// their own sidebars. Below 992px Frappe already uses an overlay sidebar, so
// nothing changes there.
// On v16 the workspace sidebar is the app-wide one (no .layout-side-section
// on the page), so only the full width applies. From v16.65 the cap is on
// .layout-main (900px unless the user turned on full width), so that is lifted too.
// ---------------------------------------------------------------------------
(function () {
	if (window.pw_workspace_layout) return;
	window.pw_workspace_layout = true;

	var PW_WS_MIN_WIDTH = 992;
	var pw_ws_sidebar_open = false;  // opened on the current workspace; reset on every route change

	var on_workspace = () => (frappe.get_route() || [])[0] === 'Workspaces';
	var $ws_page = () => $('#page-Workspaces');
	var $ws_side = () => $ws_page().find('.layout-side-section').first();
	var wide = () => window.innerWidth >= PW_WS_MIN_WIDTH;

	var add_css = () => {
		if (document.getElementById('pw-ws-layout-css')) return;
		$('head').append(`<style id="pw-ws-layout-css">
#page-Workspaces.pw-ws-wide .container { max-width:none !important; width:100% !important; padding-left:24px; padding-right:24px; }
#page-Workspaces.pw-ws-wide .layout-main { max-width:none !important; }
.pw-ws-side-btn { margin-right:8px; }
</style>`);
	};

	var paint_button = () => {
		var $p = $ws_page();
		var $side = $ws_side();
		var $btn = $p.find('.pw-ws-side-btn');
		if (!$side.length || !wide()) { $btn.remove(); return; }
		if (!$btn.length) {
			$btn = $(`<button type="button" class="btn btn-default btn-sm pw-ws-side-btn"></button>`)
				.on('click', () => {
					$ws_side().toggle();
					pw_ws_sidebar_open = $ws_side().is(':visible');
					paint_button();
				});
			$p.find('.page-head .page-actions').first().prepend($btn);
		}
		$btn.text($side.is(':visible') ? __('Hide sidebar') : __('Show sidebar'));
	};

	var apply = () => {
		if (!on_workspace()) return false;
		var $p = $ws_page();
		if (!$p.length) return false;
		add_css();
		$p.addClass('pw-ws-wide');
		var $side = $ws_side();
		if ($side.length && wide()) $side.toggle(pw_ws_sidebar_open);
		paint_button();
		return true;
	};

	// The Workspaces page is created on the first visit, a moment after the
	// route changes — retry briefly until it exists.
	var apply_soon = () => {
		var tries = 0;
		var tick = () => { if (!apply() && on_workspace() && ++tries < 30) setTimeout(tick, 100); };
		setTimeout(tick, 0);
	};

	$(document).ready(() => {
		frappe.router.on('change', () => {
			pw_ws_sidebar_open = false;
			apply_soon();
		});
		apply_soon();
		// ☰ toggles the sidebar itself — remember the choice and fix the label.
		$(document.body).on('toggleSidebar', () => setTimeout(() => {
			if (!on_workspace()) return;
			pw_ws_sidebar_open = $ws_side().is(':visible');
			paint_button();
		}, 0));
		$(window).on('resize', frappe.utils.debounce(() => { if (on_workspace()) apply(); }, 200));
	});
})();
