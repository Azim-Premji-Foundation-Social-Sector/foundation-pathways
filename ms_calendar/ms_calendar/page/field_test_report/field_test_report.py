"""
Field Test Report (desk page /desk/field-test-report).

The Field MeritTrac Dashboard, with offline written tests added: one row per
candidate across both written test modes.

  Online  = "Field Meritrac Test URL" (link sent) + "Field MeritTrac Test Result"
  Offline = "Field Offline Test URL" (test scheduled) + "Field Offline Result"
  CBT     = computer based test at a venue: "Field Meritrac Test URL" rows with Test Mode = CBT
            (the admit card log + the MeritTrac link, kept and shared on the test day) and the
            MeritTrac results that come back for them

A candidate's row shows their latest test (by test date), whichever mode it
was in; "Written Test Mode" says which. The "Full data" tabs list every test
initiated and every result of both modes together, each with its mode.

Permissions and helpers are the MeritTrac Dashboard's (imported from it):
every list is read with frappe.get_list, so a doctype the user can't read
simply contributes nothing, and the Excel download runs the same _build.
"""

import frappe
from frappe.utils import add_days, cint, flt, getdate, now_datetime, nowdate

from ms_calendar.ms_calendar.page.field_merittrac_dashboard.field_merittrac_dashboard import (
	ASSESS_DT,
	FRF,
	LOW_PCT,
	MARKS_DT,
	MAX_ROWS,
	PRE_TEST_STATUSES,
	RES_DT,
	SELECT_PCT,
	URL_DT,
	_band,
	_can_read,
	_chunks,
	_get_list_in,
	_http_url,
	_needs_evaluator,
	_parse_window,
	_qpm_index,
	_qpm_row,
	_score_pct,
	_str_list,
	_xlsx,
)

OFF_URL_DT = "Field Offline Test URL"
OFF_RES_DT = "Field Offline Result"
ONLINE, OFFLINE, CBT = "Online", "Offline", "CBT"
ADMIT_LOG, REPLACED = "Admit Card Sent", "Replaced - subject changed"
SECTION_DT = "Field MeritTrac Section Score"


def _check_read():
	if not any(_can_read(dt) for dt in (URL_DT, RES_DT, OFF_URL_DT, OFF_RES_DT)):
		frappe.throw("Not permitted to view written test links or results", frappe.PermissionError)


def _fields(doctype, wanted):
	"""Only the fields this doctype has (live and local differ a little)."""
	meta = frappe.get_meta(doctype)
	return [f for f in wanted if f in ("name", "creation", "owner") or meta.has_field(f)]


def _list(doctype, fields):
	if not _can_read(doctype):
		return []
	return frappe.get_list(doctype, fields=_fields(doctype, fields), order_by="creation asc", limit_page_length=MAX_ROWS)


def _num(v):
	v = str(v if v is not None else "").strip()
	if not v or v.upper() == "NA":
		return None
	try:
		return flt(v)
	except Exception:
		return None


def _offline_pct(r):
	p = _num(r.get("percentage"))
	if p is not None:
		return round(p, 2)
	got, out_of = _num(r.get("secured_score")), _num(r.get("total_score"))
	return round(got * 100 / out_of, 2) if got is not None and out_of else None


def _venue(o):
	if cint(o.get("other_test_location")):
		return ("Other: " + (o.get("other_location_address") or "").strip()).strip(": ")
	return " - ".join(x for x in ((o.get("test_location") or "").strip(), (o.get("venue_address") or "").strip()) if x)


def _time(v):
	"""Time field (timedelta / 'HH:MM:SS') -> '10:00 AM'."""
	if v in (None, ""):
		return ""
	s = str(v)
	try:
		h, m = int(s.split(":")[0]), int(s.split(":")[1])
		return f"{(h % 12) or 12}:{m:02d} {'AM' if h < 12 else 'PM'}"
	except Exception:
		return s


def _online_link_state(link, results, now):
	"""One online link: Completed if a result came in inside its window (a day either side).
	A result's updated_at is when the test was written (created_at is when the link was set up)."""
	start, end = _parse_window(link.start_time), _parse_window(link.end_time)
	lo = add_days(start or link.creation, -1)
	hi = add_days(end or start or link.creation, 1)
	for r in results:
		taken = r.get("updated_at") or r.creation
		if taken and lo <= taken <= hi:
			return "Completed", start, end
	if start and now < start:
		return "Upcoming", start, end
	if end and now > end:
		return "Not attempted", start, end
	if start or end:
		return "Window open", start, end
	return "Window unknown", start, end


def _offline_state(test, results, today):
	"""One offline test: from the result entered after it was scheduled, else by its date."""
	after = [r for r in results if r.creation >= test.creation] if test else results
	if after:
		return "Absent" if (after[-1].get("test") or "").lower() == "absent" else "Completed"
	if not test:
		return "No test"
	d = getdate(test.test_date) if test.test_date else None
	if d and d > today:
		return "Upcoming"
	if d and d == today:
		return "Test today"
	return "Result pending"


@frappe.whitelist()
def get_dashboard_data(from_date=None, to_date=None, departments=None, roles=None, subjects=None, statuses=None,
					   modes=None, created_from=None, created_to=None, created_by=None):
	_check_read()
	return _build(from_date, to_date, departments, roles, subjects, statuses, modes, created_from, created_to, created_by)


def _build(from_date=None, to_date=None, departments=None, roles=None, subjects=None, statuses=None,
		   modes=None, created_from=None, created_to=None, created_by=None):
	now, today = now_datetime(), getdate(nowdate())
	from_date = getdate(from_date) if from_date else None
	to_date = getdate(to_date) if to_date else None
	if from_date and to_date and from_date > to_date:
		from_date, to_date = to_date, from_date
	created_from = getdate(created_from) if created_from else None
	created_to = getdate(created_to) if created_to else None
	if created_from and created_to and created_from > created_to:
		created_from, created_to = created_to, created_from
	created_by = set(_str_list(created_by))
	departments, roles, subjects, statuses, modes = (_str_list(x) for x in (departments, roles, subjects, statuses, modes))

	links = _list(URL_DT, ["name", "applicant_id", "applicant_name", "applicant_email", "applicant_role", "assessment_id",
						   "subject", "start_time", "end_time", "test_url", "creation", "owner", "test_mode", "application_status"])
	results = _list(RES_DT, ["name", "applicant_id", "applicant_name", "subject", "attempt_status", "total_score", "max_score",
							 "score_percentile", "overall_percentage_score", "credit_score", "total_questions",
							 "total_attempted", "created_at", "updated_at", "score_report", "creation", "owner"])
	off_tests = _list(OFF_URL_DT, ["name", "applicant_id", "applicant_name", "role", "test_date", "reporting_time",
								   "test_duration", "test_location", "venue_address", "other_test_location",
								   "other_location_address", "creation", "owner"])
	off_results = _list(OFF_RES_DT, ["name", "applicant_id", "applicant_name", "email_id", "phone_number", "job_code", "role",
									 "department", "test_subject", "total_score", "secured_score", "percentage",
									 "general_section_score", "subject_section_score", "test", "creation", "owner"])

	def by_app(rows):
		out = {}
		for x in rows:
			if x.applicant_id:
				out.setdefault(x.applicant_id, []).append(x)
		return out

	links_by, results_by = by_app(links), by_app(results)

	# CBT: a candidate's CBT test is the admit card log row and, later, the MeritTrac link row. The log row
	# stands for the test only until the link exists; a link replaced after a subject change is not the test.
	def lmode(l):
		return CBT if (l.get("test_mode") == CBT or l.get("application_status") in (ADMIT_LOG, REPLACED)) else ONLINE

	hidden_logs = set()
	for app, ls in links_by.items():
		for l in ls:
			if l.get("application_status") == ADMIT_LOG and any(
					x.name != l.name and lmode(x) == CBT and x.creation >= l.creation and x.get("application_status") != ADMIT_LOG for x in ls):
				hidden_logs.add(l.name)
	links = [l for l in links if l.name not in hidden_logs]
	links_by = by_app(links)
	active_by = {app: [l for l in ls if l.get("application_status") != REPLACED] for app, ls in links_by.items()}

	def result_mode(r):
		"""A MeritTrac result belongs to the candidate's latest link sent before it came back."""
		taken = r.get("updated_at") or r.creation
		before = [l for l in active_by.get(r.applicant_id, []) if l.creation <= taken] or active_by.get(r.applicant_id, [])
		return lmode(max(before, key=lambda l: l.creation)) if before else ONLINE
	off_by, off_res_by = by_app(off_tests), by_app(off_results)
	applicants = set(links_by) | set(results_by) | set(off_by) | set(off_res_by)

	frf = {}
	if applicants and _can_read(FRF):
		for f in _get_list_in(FRF, "name", applicants, _fields(FRF, ["name", "full_name_aadhaar", "email_address", "phone_number",
				"role", "department", "written_subject", "application_status", "state", "job_code", "test_location"])):
			frf[f.name] = f

	assess = {}
	codes = {l.assessment_id for l in links if l.assessment_id}
	if codes and _can_read(ASSESS_DT):
		assess = {a.name: a.assessment_set or "" for a in _get_list_in(ASSESS_DT, "name", codes, ["name", "assessment_set"])}

	marks = {}
	if results and _can_read(MARKS_DT):
		for m in _get_list_in(MARKS_DT, "test_result", [r.name for r in results],
							  ["name", "test_result", "result", "total_marks", "max_total_marks"]):
			marks[m.test_result] = m
	qpm = _qpm_index()

	# ── every test initiated / every result, one record each (the "Full data" tabs) ──
	test_records, result_records = [], []
	link_state = {}
	for l in links:
		state, start, end = _online_link_state(l, results_by.get(l.applicant_id, []), now)
		link_state[l.name] = (state, start, end)
		if l.get("application_status") == REPLACED:
			state = "Replaced (subject changed)"
		test_records.append({"_mode": lmode(l), "_app": l.applicant_id, "_owner": l.owner, "_created": str(getdate(l.creation)),
			"test_date": str(getdate(start or l.creation)), "record": l.name, "record_doctype": URL_DT,
			"test_status": state, "subject": l.subject or "",
			"slot": l.start_time or "", "ends": l.end_time or "",
			"venue": ((frf.get(l.applicant_id) or {}).get("test_location") or "") if lmode(l) == CBT else "",
			"assessment": " · ".join(x for x in (l.assessment_id or "", assess.get(l.assessment_id, "").replace("Azim Premji Foundation_", "")) if x),
			"test_url": _http_url(l.test_url)})
	for o in off_tests:
		state = _offline_state(o, off_res_by.get(o.applicant_id, []), today)
		test_records.append({"_mode": OFFLINE, "_app": o.applicant_id, "_owner": o.owner, "_created": str(getdate(o.creation)),
			"test_date": str(getdate(o.test_date or o.creation)), "record": o.name, "record_doctype": OFF_URL_DT,
			"test_status": state, "subject": "",
			"slot": _time(o.reporting_time), "ends": o.test_duration or "", "venue": _venue(o),
			"assessment": "", "test_url": ""})
	for r in results:
		pct = _score_pct(r)
		m = marks.get(r.name)
		result_records.append({"_mode": result_mode(r), "_app": r.applicant_id, "_owner": r.owner, "_created": str(getdate(r.creation)),
			"test_date": str(getdate(r.get("updated_at") or r.creation)), "record": r.name, "record_doctype": RES_DT,
			"attendance": "Submitted" if (r.attempt_status or "").upper() == "SUBMITTED" else (r.attempt_status or ""),
			"subject": r.subject or "", "score": _num(r.total_score), "max_score": _num(r.max_score), "pct": pct, "band": _band(pct),
			"answered": f"{cint(r.total_attempted)} / {cint(r.total_questions)}" if r.total_questions else "",
			"sections": "", "evaluator": " · ".join(x for x in ((m.result or "") if m else "", f"{flt(m.total_marks):g} / {flt(m.max_total_marks):g}" if m else "") if x),
			"report_url": _http_url(r.score_report)})
	for r in off_results:
		pct = _offline_pct(r)
		absent = (r.test or "").lower() == "absent"
		secs = "; ".join(f"{label}: {r.get(f)}" for label, f in (("General", "general_section_score"), ("Subject", "subject_section_score")) if r.get(f) not in (None, ""))
		result_records.append({"_mode": OFFLINE, "_app": r.applicant_id, "_owner": r.owner, "_created": str(getdate(r.creation)),
			"test_date": "", "record": r.name, "record_doctype": OFF_RES_DT,
			"attendance": r.test or "", "subject": r.test_subject or "",
			"score": None if absent else _num(r.secured_score), "max_score": _num(r.total_score),
			"pct": None if absent else pct, "band": "" if absent else _band(pct),
			"answered": "", "sections": secs, "evaluator": "", "report_url": ""})
	# an offline result is dated by the candidate's offline test it belongs to (latest on or before entry)
	for rec in result_records:
		if rec["_mode"] == OFFLINE:
			r = next(x for x in off_results if x.name == rec["record"])
			dates = [getdate(t.test_date) for t in off_by.get(r.applicant_id, []) if t.test_date and getdate(t.test_date) <= getdate(r.creation)]
			rec["test_date"] = str(max(dates) if dates else getdate(r.creation))

	# ── one row per candidate: their latest test, whichever mode ──
	rows = []
	for app in applicants:
		f = frf.get(app) or {}
		cand = []   # (test date, mode, payload)
		app_links = active_by.get(app, [])
		app_results = sorted(results_by.get(app, []), key=lambda r: str(r.get("updated_at") or r.creation))
		if app_links or app_results:
			dated = [(link_state[l.name][1], l) for l in app_links if link_state[l.name][1]]
			link = max(dated, key=lambda x: x[0])[1] if dated else (app_links[-1] if app_links else None)
			res = app_results[-1] if app_results else None
			if link:
				state, start, end = link_state[link.name]
				if res and state != "Completed" and not (start and now < start):
					state = "Completed" if getdate(res.get("updated_at") or res.creation) >= getdate(start or link.creation) else state
			else:
				state, start, end = "No link", None, None
			if res and not link:
				state = "Completed"
			d = getdate((res and state == "Completed" and (res.get("updated_at") or res.creation)) or start or (link and link.creation))
			cand.append((d, lmode(link) if link else result_mode(res), dict(link=link, res=res, state=state, start=start, end=end)))
		app_off = sorted(off_by.get(app, []), key=lambda t: (str(t.test_date or ""), str(t.creation)))
		app_off_res = sorted(off_res_by.get(app, []), key=lambda r: str(r.creation))
		if app_off or app_off_res:
			test = app_off[-1] if app_off else None
			state = _offline_state(test, app_off_res, today)
			res = app_off_res[-1] if app_off_res and state in ("Completed", "Absent") else None
			d = getdate((test and test.test_date) or (res and res.creation) or (test and test.creation))
			cand.append((d, OFFLINE, dict(test=test, res=res, state=state)))
		d, mode, x = max(cand, key=lambda c: (str(c[0]), c[1] != OFFLINE))

		subject = (f.get("written_subject") or "").strip()
		row = {
			"application_id": app, "mode": mode,
			"online_tests": len([l for l in app_links if lmode(l) == ONLINE]),
			"cbt_tests": len([l for l in app_links if lmode(l) == CBT]), "offline_tests": len(app_off),
			# attended = a result came back (online / CBT) / result entered and not marked Absent (offline)
			"online_attended": len([r for r in app_results if result_mode(r) == ONLINE]),
			"cbt_attended": len([r for r in app_results if result_mode(r) == CBT]),
			"offline_attended": len([r for r in app_off_res if (r.get("test") or "").lower() != "absent"]),
			"links_sent": len(app_links) + len(app_off),
			"department": (f.get("department") or "").strip(), "state": f.get("state") or "",
			"app_status": (f.get("application_status") or "").strip(), "job_code": f.get("job_code") or "",
			"email": f.get("email_address") or "", "phone": f.get("phone_number") or "",
			"test_state": x["state"], "test_date": str(d) if d else "",
			"needs_eval": 0, "evaluator": "", "eval_state": "", "eval_result": "",
			"dq_score": None, "attempted": None, "questions": None, "report_url": "", "sa_code": "", "assessment_set": "",
		}
		if mode != OFFLINE:
			link, res = x["link"], x["res"]
			pct = _score_pct(res) if res else None
			sa = (link.assessment_id or "") if link else ""
			subject = ((link.subject if link else "") or subject).strip()
			qp = _qpm_row(qpm, sa, subject)
			needs = _needs_evaluator(qp)
			m = marks.get(res.name) if res else None
			row.update({
				"applicant": f.get("full_name_aadhaar") or (link and link.applicant_name) or (res and res.applicant_name) or "",
				"email": row["email"] or (link and link.applicant_email) or "",
				"role": (f.get("role") or (link and link.applicant_role) or "").strip(),
				"link_name": link.name if link else "", "link_doctype": URL_DT,
				"window_start": x["start"].strftime("%Y-%m-%d %H:%M") if x["start"] else "",
				"window_end": x["end"].strftime("%Y-%m-%d %H:%M") if x["end"] else "",
				"window_label": (link.start_time or "") if link else "",
				"venue": (f.get("test_location") or "") if mode == CBT else "",
				"sa_code": sa, "assessment_set": assess.get(sa, ""),
				"result_name": res.name if res else "", "result_doctype": RES_DT,
				"attempts": len(app_results),
				"score": _num(res.total_score) if res else None, "max_score": _num(res.max_score) if res else None,
				"pct": pct, "band": _band(pct),
				"dq_score": _num(res.get("credit_score")) if res else None,
				"attempted": cint(res.total_attempted) if res and res.total_attempted else None,
				"questions": cint(res.total_questions) if res and res.total_questions else None,
				"report_url": _http_url(res.score_report) if res else "",
				"needs_eval": 1 if (res and needs) else 0,
				"evaluator": (qp.get("evaluator_name") or qp.get("evaluator_email") or "") if (res and needs) else "",
				"eval_state": ("Marks submitted" if m else "Marks pending") if (res and needs) else "",
				"eval_result": (m.result or "") if m else "",
			})
		else:
			test, res = x["test"], x["res"]
			absent = x["state"] == "Absent"
			pct = None if (absent or not res) else _offline_pct(res)
			subject = ((res.test_subject if res else "") or subject).strip()
			row.update({
				"applicant": f.get("full_name_aadhaar") or (test and test.applicant_name) or (res and res.applicant_name) or "",
				"role": (f.get("role") or (test and test.role) or (res and res.role) or "").strip(),
				"department": row["department"] or ((res.department or "").strip() if res else ""),
				"link_name": test.name if test else "", "link_doctype": OFF_URL_DT,
				"window_start": f"{test.test_date} {str(test.reporting_time or '00:00')[:5].rjust(5, '0')}" if test and test.test_date else "",
				"window_end": "", "window_label": "",
				"venue": _venue(test) if test else "", "slot": _time(test.reporting_time) if test else "",
				"duration": (test.test_duration or "") if test else "",
				"result_name": res.name if res else "", "result_doctype": OFF_RES_DT,
				"attempts": len(app_off_res),
				"score": None if absent or not res else _num(res.secured_score),
				"max_score": _num(res.total_score) if res else None,
				"pct": pct, "band": _band(pct),
			})
		row["subject"] = subject
		row["status_stale"] = 1 if x["state"] == "Completed" and row["app_status"] in PRE_TEST_STATUSES else 0
		rows.append(row)

	# ── filters ──
	def distinct(key):
		return sorted({r[key] for r in rows if r.get(key)})

	owners = sorted({x.owner for x in links + results + off_tests + off_results if x.owner})
	options = {
		"departments": distinct("department"), "roles": distinct("role"), "subjects": distinct("subject"),
		"statuses": distinct("app_status"), "modes": [ONLINE, OFFLINE, CBT],
		"creators": sorted(({"value": u, "label": frappe.utils.get_fullname(u) or u} for u in owners), key=lambda o: o["label"].lower()),
	}
	all_time = {"applicants": len(rows), "links": len([l for l in links if lmode(l) == ONLINE]),
				"cbt_links": len([l for l in links if lmode(l) == CBT and l.get("application_status") != REPLACED]),
				"results": len([r for r in results if result_mode(r) == ONLINE]),
				"cbt_results": len([r for r in results if result_mode(r) == CBT]),
				"offline_tests": len(off_tests), "offline_results": len(off_results)}

	def in_range(d, lo, hi):
		return not ((lo and (not d or d < str(lo))) or (hi and (not d or d > str(hi))))

	def created_ok(rec):
		return in_range(rec["_created"], created_from, created_to) and (not created_by or rec["_owner"] in created_by)

	created_filtered = bool(created_from or created_to or created_by)
	created_apps = {r["_app"] for r in test_records + result_records if created_ok(r)} if created_filtered else None

	def attrs_ok(r):
		return ((not departments or r["department"] in departments) and (not roles or r.get("role") in roles)
				and (not subjects or r["subject"] in subjects) and (not statuses or r["app_status"] in statuses))

	def keep(r):
		if created_apps is not None and r["application_id"] not in created_apps:
			return False
		if modes and r["mode"] not in modes:
			return False
		return in_range(r["test_date"], from_date, to_date) and attrs_ok(r)

	out = sorted((r for r in rows if keep(r)), key=lambda r: (r["test_date"], r["application_id"]), reverse=True)

	row_by_app = {r["application_id"]: r for r in rows}

	def record_ok(rec):
		if modes and rec["_mode"] not in modes:
			return False
		if created_filtered and not created_ok(rec):
			return False
		if not in_range(rec["test_date"], from_date, to_date):
			return False
		app = row_by_app.get(rec["_app"])
		return bool(app) and attrs_ok(app)

	def finish(recs):
		kept = []
		for rec in sorted((r for r in recs if record_ok(r)), key=lambda r: r["test_date"], reverse=True):
			app = row_by_app[rec["_app"]]
			rec = dict(rec, written_test_mode=rec["_mode"], applicant_id=rec["_app"], applicant=app.get("applicant"),
					   email=app.get("email"), phone=app.get("phone"), role=app.get("role"), department=app.get("department"),
					   job_code=app.get("job_code"), app_status=app.get("app_status"), subject=rec.get("subject") or app.get("subject"))
			kept.append(rec)
		return kept

	test_records, result_records = finish(test_records), finish(result_records)

	# Section-wise averages (online results shown) + section text on the online result records.
	shown = {r["result_name"] for r in out if r["mode"] != OFFLINE and r.get("result_name")}
	recs_online = {r["record"]: r for r in result_records if r["_mode"] != OFFLINE}
	section_rows = []
	for part in _chunks(shown | set(recs_online)):
		section_rows += frappe.get_all(SECTION_DT, filters={"parenttype": RES_DT, "parent": ["in", part]},
									   fields=["parent", "section_name", "score", "max_score", "idx"], order_by="idx asc", limit_page_length=0)
	sections = {}
	for s in section_rows:
		rec = recs_online.get(s.parent)
		if rec is not None:
			rec["sections"] = (rec["sections"] + "; " if rec["sections"] else "") + f"{(s.section_name or '').strip()}: {flt(s.score):g} / {flt(s.max_score):g}"
		if s.parent in shown:
			name = (s.section_name or "").strip() or "(unnamed)"
			agg = sections.setdefault(name, {"section": name, "count": 0, "score": 0.0, "max": 0.0, "results": []})
			agg["count"] += 1
			agg["score"] += flt(s.score)
			agg["max"] += flt(s.max_score)
			agg["results"].append(s.parent)

	return {
		"rows": out,
		"test_columns": TEST_COLUMNS, "test_records": test_records,
		"result_columns": RESULT_COLUMNS, "result_records": result_records,
		"sections": sorted(sections.values(), key=lambda a: -a["count"]),
		"truncated": any(len(x) >= MAX_ROWS for x in (links, results, off_tests, off_results)),
		"from_date": str(from_date) if from_date else "", "to_date": str(to_date) if to_date else "",
		"created_from": str(created_from) if created_from else "", "created_to": str(created_to) if created_to else "",
		"created_by": sorted(created_by), "modes": modes,
		"now": now.strftime("%Y-%m-%d %H:%M"),
		"options": options, "all_time": all_time,
		"thresholds": {"select": SELECT_PCT, "low": LOW_PCT},
	}


# "Full data" columns. When / by whom a record was created is a filter at the top, not a column.
def _c(fieldname, label, fieldtype="Data"):
	return {"fieldname": fieldname, "label": label, "fieldtype": fieldtype}


_CANDIDATE = [_c("written_test_mode", "Written Test Mode"), _c("test_date", "Test Date", "Date"),
	_c("applicant_id", "Candidate ID"), _c("applicant", "Candidate Name"), _c("email", "Email"), _c("phone", "Phone"),
	_c("job_code", "Job Code"), _c("role", "Role"), _c("department", "Sub Unit"), _c("subject", "Subject")]
TEST_COLUMNS = _CANDIDATE + [_c("test_status", "Test Status"), _c("slot", "Window Start / Reporting Time"),
	_c("ends", "Window End / Duration"), _c("venue", "Venue (Offline / CBT)"), _c("assessment", "Assessment (Online / CBT)"),
	_c("test_url", "Test Link (Online / CBT)"), _c("app_status", "Application Status"), _c("record", "Record")]
RESULT_COLUMNS = _CANDIDATE + [_c("attendance", "Attendance"), _c("score", "Marks", "Float"), _c("max_score", "Out Of", "Float"),
	_c("pct", "Score %", "Float"), _c("band", "Score Band"), _c("answered", "Answered (Online)"),
	_c("sections", "Section-wise Scores"), _c("evaluator", "Evaluator Result (Online)"), _c("report_url", "Score Report (Online)"),
	_c("app_status", "Application Status"), _c("record", "Record")]


@frappe.whitelist(methods=["POST"])
def download_data(kind="both", **filters):
	"""Excel of the "Full data" tabs for the applied filters (same permission-scoped _build)."""
	_check_read()
	if kind not in ("tests", "results", "both"):
		frappe.throw("Unknown download")
	args = {k: filters.get(k) for k in ("from_date", "to_date", "departments", "roles", "subjects", "statuses", "modes",
										"created_from", "created_to", "created_by")}
	data = _build(**args)

	def sheet(columns, records):
		return [[c["label"] for c in columns]] + [[r.get(c["fieldname"]) for c in columns] for r in records]

	sheets = []
	if kind in ("tests", "both"):
		sheets.append(("Tests initiated", sheet(data["test_columns"], data["test_records"])))
	if kind in ("results", "both"):
		sheets.append(("Test results", sheet(data["result_columns"], data["result_records"])))
	span = "-".join(filter(None, [data["from_date"], data["to_date"]])) or "all-dates"
	frappe.response["filename"] = f"field-test-report-{kind}-{span}.xlsx"
	frappe.response["filecontent"] = _xlsx(sheets)
	frappe.response["type"] = "binary"


@frappe.whitelist()
def get_candidate_detail(application_id):
	"""The MeritTrac Dashboard's candidate detail, plus the candidate's offline tests and results."""
	from ms_calendar.ms_calendar.page.field_merittrac_dashboard.field_merittrac_dashboard import (
		get_candidate_detail as online_detail,
	)

	_check_read()
	application_id = (application_id or "").strip()
	if not application_id or not frappe.db.exists(FRF, application_id):
		frappe.throw("Applicant not found")
	if not frappe.has_permission(FRF, "read", doc=application_id):
		frappe.throw("Not permitted to view this applicant", frappe.PermissionError)
	if _can_read(URL_DT) or _can_read(RES_DT):
		detail = online_detail(application_id)
	else:
		detail = {"application_id": application_id, "name": application_id, "profile": [], "pdf": "", "links": [], "results": [],
				  "thresholds": {"select": SELECT_PCT, "low": LOW_PCT}}
	# each link's written test mode (Online / CBT) and the CBT venue
	names = [l.get("name") for l in detail.get("links") or [] if l.get("name")]
	if names:
		info = {x.name: x for x in frappe.get_list(URL_DT, filters={"name": ["in", names]},
				fields=_fields(URL_DT, ["name", "test_mode", "application_status"]), limit_page_length=0)}
		venue = frappe.db.get_value(FRF, application_id, "test_location") if frappe.get_meta(FRF).has_field("test_location") else ""
		for l in detail["links"]:
			x = info.get(l.get("name")) or {}
			cbt = x.get("test_mode") == CBT or x.get("application_status") in (ADMIT_LOG, REPLACED)
			l["mode"] = CBT if cbt else ONLINE
			l["venue"] = (venue or "") if cbt else ""
			l["note"] = {ADMIT_LOG: "Admit card sent (no link yet)", REPLACED: "Replaced (subject changed)"}.get(x.get("application_status"), "")
	today = getdate(nowdate())
	off_results = frappe.get_list(OFF_RES_DT, filters={"applicant_id": application_id}, fields=_fields(OFF_RES_DT,
		["name", "test", "test_subject", "secured_score", "total_score", "percentage", "general_section_score",
		 "subject_section_score", "creation"]), order_by="creation asc") if _can_read(OFF_RES_DT) else []
	detail["offline_tests"] = []
	if _can_read(OFF_URL_DT):
		for t in frappe.get_list(OFF_URL_DT, filters={"applicant_id": application_id}, order_by="creation asc",
								 fields=_fields(OFF_URL_DT, ["name", "test_date", "reporting_time", "test_duration", "test_location",
										"venue_address", "other_test_location", "other_location_address", "creation"])):
			detail["offline_tests"].append({"name": t.name, "date": str(t.test_date or ""), "time": _time(t.reporting_time),
				"duration": t.test_duration or "", "venue": _venue(t), "state": _offline_state(t, off_results, today),
				"sent_on": str(t.creation)[:16]})
	detail["offline_results"] = []
	for r in off_results:
		absent = (r.test or "").lower() == "absent"
		pct = None if absent else _offline_pct(r)
		detail["offline_results"].append({"name": r.name, "attendance": r.test or "", "subject": r.test_subject or "",
			"score": r.secured_score or "", "max_score": r.total_score or "", "pct": pct, "band": _band(pct),
			"general": r.general_section_score or "", "subject_score": r.subject_section_score or "", "on": str(r.creation)[:16]})
	return detail
