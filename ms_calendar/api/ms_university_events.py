"""Document events and desk actions of the University DocTypes.

The University DocTypes are custom DocTypes (editable on the site, no files in
the app), so they have no controller class: hooks.py wires the events below
through doc_events, and the form buttons call the whitelisted actions with the
document name.
"""

from datetime import datetime, timedelta, timezone

import frappe
import requests
from frappe import _
from frappe.utils import (
	add_days,
	cint,
	date_diff,
	escape_html,
	flt,
	get_datetime,
	get_timedelta,
	get_url,
	get_url_to_form,
	getdate,
	now_datetime,
	nowdate,
)

from ms_calendar.api import ms_university as U

FEEDBACK_DECISION = {
	"Shortlist for next round": "Shortlist",
	"Reject": "Reject",
	"On Hold": "On Hold",
	"Suitable for another role": "On Hold",
}


def _needs_key():
	# Web forms insert with ignore_permissions, so any logged-in website user
	# (a candidate, say) must show the link's key too. Only staff skip it.
	return not {U.RECRUITER_ROLE, "System Manager"} & set(frappe.get_roles())


# ---------------------------------------------------------------- University Registration Form
def application_before_insert(doc, method=None):
	job_status = frappe.db.get_value(U.JOB, doc.job_opening, "jd_status")
	if job_status != U.JD_POSTED and not doc.flags.ignore_job_status:
		frappe.throw(_("This position is not open for applications."))
	doc.email = (doc.email or "").strip().lower()
	doc.current_stage = U.HR_REVIEW
	doc.application_status = U.HR_REVIEW
	U.check_duplicates(doc)


def application_validate(doc, method=None):
	if doc.date_of_birth:
		doc.age = int(date_diff(nowdate(), doc.date_of_birth) / 365.25)
		if doc.age < 18:
			frappe.throw(_("Please check the date of birth (applicants must be 18 or older)."))
	if doc.is_alumni and doc.graduation_year and not str(doc.graduation_year).isdigit():
		frappe.throw(_("Graduation year should be a year, e.g. 2023."))
	if not doc.declaration_date:
		doc.declaration_date = getdate(nowdate())
	_status_moved(doc)


def _status_moved(doc):
	"""Recruiter changed Application status by hand: pick the round / outcome up the same
	way the Shortlist / Reject buttons do (those set doc.flags.in_decision and skip this)."""
	if doc.is_new() or doc.flags.in_decision or not doc.has_value_changed("application_status"):
		return
	before = doc.get_doc_before_save()
	old, new = before.application_status, doc.application_status
	if old in U.CLOSED_STATUSES and "System Manager" not in frappe.get_roles():
		frappe.throw(_("This application is closed ({0}).").format(old))
	if new in U.ALL_STAGES:
		if new != doc.current_stage:
			U.log(doc, doc.current_stage, f"Status changed: {old} → {new}")
			doc.current_stage = new
			doc.flags.stage_entered = new
	elif new in U.REJECTED_STATUSES:
		U.log(doc, doc.current_stage, "Rejected (status changed)")
		doc.regret_type = doc.regret_type or "General"
		doc.regret_due_on = add_days(nowdate(), cint(U.settings().get("regret_delay_days")))
	else:
		U.log(doc, doc.current_stage, f"Status changed: {old} → {new}")


def application_on_update(doc, method=None):
	stage = doc.flags.stage_entered
	if stage:
		doc.flags.stage_entered = None
		U.on_stage_entered(doc, frappe.get_doc(U.JOB, doc.job_opening), stage)


# ---------------------------------------------------------------- University Feedback
def feedback_validate(doc, method=None):
	"""Panel feedback. Several panel members can each submit; the one ticked
	"final" carries the panel's decision. It cannot be changed afterwards."""
	if not doc.is_new() and "System Manager" not in frappe.get_roles():
		frappe.throw(_("Feedback cannot be changed after it is submitted."))
	schedule = frappe.db.get_value(
		U.SCHEDULE,
		doc.interview_schedule,
		["application", "applicant_name", "interview_round", "job_title", "feedback_key", "status"],
		as_dict=True,
	)
	if not schedule:
		frappe.throw(_("Unknown interview."))
	if doc.is_new():
		# Panel members come through the web form with the link's key.
		if _needs_key() and doc.feedback_key != schedule.feedback_key:
			frappe.throw(_("This feedback link is not valid."), frappe.PermissionError)
		if schedule.status == "Cancelled":
			frappe.throw(_("This interview was cancelled."))
		if doc.is_final and frappe.db.exists(U.FEEDBACK, {"interview_schedule": doc.interview_schedule, "is_final": 1}):
			frappe.throw(_("The panel's final feedback was already submitted for this interview."))
	doc.application = schedule.application
	doc.applicant_name = schedule.applicant_name
	doc.interview_round = schedule.interview_round
	doc.job_title = schedule.job_title
	doc.feedback_key = None  # never stored
	if doc.recommendation == "Suitable for another role" and not doc.suggested_role:
		frappe.throw(_("Please say which role the candidate is relevant for."))
	doc.submitted_on = doc.submitted_on or now_datetime()


def feedback_after_insert(doc, method=None):
	app = frappe.get_doc(U.APP, doc.application)
	job = frappe.get_doc(U.JOB, app.job_opening)
	U.send(
		U.recruiter_email(job),
		f"Feedback received: {doc.applicant_name} – {doc.interview_round} ({doc.panel_member_name})",
		f"<p><b>{escape_html(doc.panel_member_name)}</b> submitted {'the panel’s <b>final</b> ' if doc.is_final else ''}"
		f"feedback for <b>{escape_html(doc.applicant_name)}</b> ({doc.interview_round}).</p>"
		f"<p>Recommendation: <b>{escape_html(doc.recommendation)}</b>"
		+ (f" — relevant for {escape_html(doc.suggested_role)}" if doc.suggested_role else "")
		+ f"</p><p>{escape_html(doc.comments or '')}</p>"
		+ U.button(get_url_to_form(U.APP, app.name), "Open application"),
		doc.doctype,
		doc.name,
	)
	if not doc.is_final:
		return
	frappe.db.set_value(U.SCHEDULE, doc.interview_schedule, "status", "Completed")
	if app.current_stage != doc.interview_round or app.application_status in U.CLOSED_STATUSES:
		return  # the recruiter already moved the candidate
	# The link's key was checked in validate, so the decision is applied on the
	# system's behalf (panel members submit as Guest).
	app.flags.ignore_permissions = True
	remark = f"{doc.interview_round} panel ({doc.panel_member_name}): {doc.recommendation}"
	if doc.suggested_role:
		remark += f" — relevant for {doc.suggested_role}"
	decision = FEEDBACK_DECISION[doc.recommendation]
	# On Reject the recruiter speaks to the candidate first; the regret email
	# waits the Settings delay.
	U.apply_decision(app, decision, remark, spoke_to_candidate=1 if decision == "Reject" else 0)


# ---------------------------------------------------------------- University Information Summary
def information_summary_validate(doc, method=None):
	if doc.is_new() and _needs_key():
		U._check_key(doc.application, doc.key)
	doc.key = None
	app = frappe.db.get_value(U.APP, doc.application, ["full_name", "job_title", "nationality"], as_dict=True)
	doc.applicant_name = app.full_name
	doc.position_applied_for = app.job_title
	doc.nationality = doc.nationality or app.nationality
	if len(doc.references or []) > 3:
		frappe.throw(_("Please give three references."))


def information_summary_after_insert(doc, method=None):
	frappe.db.set_value(U.APP, doc.application, "information_summary", doc.name)
	app = frappe.get_doc(U.APP, doc.application)
	U.send(
		U.recruiter_email(app),
		f"Information Summary Sheet received – {doc.applicant_name} ({doc.application})",
		f"<p>{escape_html(doc.applicant_name)} filled the Information Summary Sheet. "
		"It goes to the School Director / University Leaders for their discussions.</p>"
		+ U.button(get_url_to_form(doc.doctype, doc.name), "Open the sheet"),
		doc.doctype,
		doc.name,
	)


# ---------------------------------------------------------------- University Document Collection
def document_collection_validate(doc, method=None):
	if doc.is_new() and _needs_key():
		U._check_key(doc.application, doc.key)
	doc.key = None
	doc.applicant_name = frappe.db.get_value(U.APP, doc.application, "full_name")


def document_collection_after_insert(doc, method=None):
	"""Route by upload type: offer documents, recommendation letters or the panel presentation."""
	if doc.get("upload_type") == "Recommendation Letters":
		return _recommendation_uploaded(doc)
	if doc.get("upload_type") == "Presentation":
		return _presentation_uploaded(doc)
	_offer_documents_uploaded(doc)


def _recommendation_uploaded(doc):
	"""Keep the letters on the application (they feed the fitment check) and tell the recruiter."""
	app = frappe.get_doc(U.APP, doc.application)
	for field in ("recommendation_letter_1", "recommendation_letter_2"):
		if doc.get(field) and not app.get(field):
			frappe.db.set_value(U.APP, app.name, field, doc.get(field), update_modified=False)
	U.send(
		U.recruiter_email(app),
		f"Recommendation letters received – {app.full_name} ({app.job_title}), {_campus_label(app)}",
		f"<p>{escape_html(app.full_name)} submitted recommendation letters.</p>"
		+ U.button(get_url_to_form(U.APP, app.name), "Open application"),
		doc.doctype,
		doc.name,
	)


def _presentation_uploaded(doc):
	"""Mail the presentation to the panel of the candidate's Panel Presentation round."""
	app = frappe.get_doc(U.APP, doc.application)
	schedule = frappe.get_all(
		U.SCHEDULE,
		filters={"application": app.name, "interview_round": U.PANEL, "status": ["!=", "Cancelled"]},
		order_by="creation desc",
		limit=1,
		pluck="name",
	)
	panel = []
	if schedule:
		panel = [p.email for p in frappe.get_doc(U.SCHEDULE, schedule[0]).panel_members if p.email]
	file_url = doc.get("presentation")
	link = f'<p><a href="{escape_html(get_url(file_url))}">Open the presentation</a></p>' if file_url else ""
	U.send(
		panel or U.recruiter_email(app),
		f"Presentation Document – {app.full_name} ({app.job_title}), {_campus_label(app)}",
		f"<p>Hi All,</p><p>{escape_html(app.full_name)} has uploaded the presentation for the panel presentation.</p>" + link,
		doc.doctype,
		doc.name,
		cc=[U.recruiter_email(app)] if panel else None,
	)


def _offer_documents_uploaded(doc):
	"""Tick the Fitment checklist and tell the recruiter."""
	fitment_name = frappe.db.get_value(U.APP, doc.application, "fitment")
	if fitment_name:
		fitment = frappe.get_doc(U.FITMENT, fitment_name)
		ticks = {
			"chk_payslips": doc.payslip_1 or doc.payslip_2 or doc.payslip_3,
			"chk_last_offer_letter": doc.offer_or_revision_letter,
			"chk_medical_fitness": doc.medical_fitness_form,
			"chk_application_form": doc.signed_application_form,
			"chk_photograph": doc.photograph,
		}
		for field, uploaded in ticks.items():
			if uploaded:
				fitment.set(field, 1)
		if fitment.offer_status == "Documents Requested":
			fitment.offer_status = "Documents Received"
		fitment.save(ignore_permissions=True)
	app = frappe.get_doc(U.APP, doc.application)
	U.send(
		U.recruiter_email(app),
		f"Offer documents received – {doc.applicant_name} ({doc.application})",
		f"<p>{escape_html(doc.applicant_name)} uploaded the offer documents. Next: prepare the fitment and send it to C&amp;B.</p>"
		+ U.button(get_url_to_form(U.FITMENT, fitment_name) if fitment_name else get_url_to_form(doc.doctype, doc.name), "Open fitment"),
		doc.doctype,
		doc.name,
	)


# ---------------------------------------------------------------- University Interview Schedule
def schedule_validate(doc, method=None):
	app = frappe.get_doc(U.APP, doc.application)
	# Cancelling must still work after the candidate is rejected or withdraws.
	if doc.status != "Cancelled" and app.application_status in U.CLOSED_STATUSES:
		frappe.throw(_("{0} is {1} — no interviews can be scheduled.").format(app.full_name, app.application_status))
	if doc.is_new() or not doc.interview_round:
		if app.current_stage not in U.INTERVIEW_STAGES:
			frappe.throw(
				_("{0} is at {1}. Interviews can be scheduled once the candidate is in an interview round.").format(
					app.full_name, app.current_stage
				)
			)
		doc.interview_round = app.current_stage
	if doc.from_time and doc.to_time and get_timedelta(str(doc.to_time)) <= get_timedelta(str(doc.from_time)):
		frappe.throw(_("The end time must be after the start time."))
	# One row per panel member (same name + email twice → once).
	seen, rows = set(), []
	for p in doc.panel_members:
		k = ((p.member_name or "").strip().lower(), (p.email or "").strip().lower())
		if k not in seen:
			seen.add(k)
			rows.append(p)
	if len(rows) != len(doc.panel_members):
		doc.set("panel_members", rows)
	if not doc.feedback_key:
		doc.feedback_key = frappe.generate_hash(length=20)


def schedule_after_insert(doc, method=None):
	doc.db_set("feedback_link", U.public_url(U.FEEDBACK_ROUTE, schedule=doc.name, key=doc.feedback_key))


def _slot(s):
	start = get_datetime(f"{getdate(s.interview_date)} {s.from_time}")
	end = get_datetime(f"{getdate(s.interview_date)} {s.to_time}")
	return start, end


def _when(s):
	start, end = _slot(s)
	return f"{start.strftime('%A, %d %b %Y')}, {start.strftime('%I:%M %p')} – {end.strftime('%I:%M %p')} IST"


def _where(s):
	parts = []
	if s.mode != "In-Person" and s.meeting_link:
		parts.append(f'MS Teams: <a href="{escape_html(s.meeting_link)}">{escape_html(s.meeting_link)}</a>')
	if s.mode != "Online (MS Teams)":
		if s.get("meeting_room"):
			parts.append(f"Room: {escape_html(s.get('meeting_room'))}")
		if s.venue:
			parts.append(f"Venue: {escape_html(s.venue)}")
		if s.get("google_map_link"):
			parts.append(f'<a href="{escape_html(s.get("google_map_link"))}">Google Maps</a>')
	return "<br>".join(parts) or escape_html(s.mode)


def _ics(s, method="REQUEST", attendees=()):
	start, end = _slot(s)

	def utc(d):  # IST → UTC
		return (d - timedelta(hours=5, minutes=30)).strftime("%Y%m%dT%H%M%SZ")

	lines = [
		"BEGIN:VCALENDAR",
		"PRODID:-//Azim Premji University//Recruitment//EN",
		"VERSION:2.0",
		f"METHOD:{method}",
		"BEGIN:VEVENT",
		f"UID:{s.name}@university-recruitment",
		f"SEQUENCE:{cint(s.invite_sequence)}",
		f"DTSTAMP:{datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ')}",
		f"DTSTART:{utc(start)}",
		f"DTEND:{utc(end)}",
		f"SUMMARY:{s.interview_round} – {s.applicant_name} – {s.job_title}",
		"LOCATION:" + (s.meeting_link or (s.venue or "").replace("\n", " ") or s.mode or ""),
		f"ORGANIZER:mailto:{U.sender_email() or ''}",
	]
	lines += [f"ATTENDEE;ROLE=REQ-PARTICIPANT;RSVP=TRUE:mailto:{email}" for email in attendees]
	lines += ["STATUS:" + ("CANCELLED" if method == "CANCEL" else "CONFIRMED"), "END:VEVENT", "END:VCALENDAR"]
	return "\r\n".join(lines)


def _panel_documents(s, app):
	"""CV, application documents, earlier rounds' feedback; final rounds also
	the medical fitness declaration + consolidated feedback."""
	docs = [
		("CV", app.cv),
		("Cover letter", app.cover_letter),
		("Why join note", app.why_join_note),
		("Teaching / research statement", app.teaching_research_statement),
	]
	out = [f'<li><a href="{get_url(url)}">{label}</a></li>' for label, url in docs if url]
	if app.information_summary:
		out.append(f'<li><a href="{get_url_to_form(U.ISS, app.information_summary)}">Information Summary Sheet</a></li>')
	earlier = frappe.get_all(
		U.FEEDBACK,
		filters={"application": app.name, "interview_round": ["!=", s.interview_round]},
		fields=["interview_round", "panel_member_name", "recommendation", "comments"],
		order_by="creation asc",
	)
	fb = "".join(
		f"<li><b>{escape_html(r.interview_round)}</b> – {escape_html(r.panel_member_name)} "
		f"({escape_html(r.recommendation)}): {escape_html((r.comments or '')[:400])}</li>"
		for r in earlier
	)
	html = f"<p><b>Documents</b></p><ul>{''.join(out) or '<li>-</li>'}</ul>"
	if fb:
		html += f"<p><b>Earlier feedback</b></p><ul>{fb}</ul>"
	if s.interview_round in (U.LEADER, U.HEAD_TEACHING, U.HEAD_NON_TEACHING):
		html += f"<p><b>Medical fitness self-declaration:</b> {escape_html(app.medical_fitness or 'Nothing declared')}</p>"
		html += U.button(U.consolidated_feedback_url(app.name), "Consolidated feedback sheet")
	return html


def _cc(s):
	"""Addresses of "Interviewers CC Email" (optional on the Outlook invite)."""
	emails = [(r.get("interviewer_email") or "").strip() for r in s.get("interviewers_cc_email") or []]
	panel = {(p.email or "").strip().lower() for p in s.panel_members}
	return [e for e in emails if e and e.lower() not in panel]


def _topic(s):
	return f"<p><b>Topic / material:</b> {escape_html(s.topic)}</p>" if s.topic else ""


def _campus_label(app):
	return f"{app.campus} Campus" if app.get("campus") else ""


def _panel_mail(s, app, prefix="", member=None, teams=("", "", "")):
	"""(subject, body) of the panel's invite: one member's email, or the whole
	panel's Outlook event when no member is given. Format of "Panel email format"."""
	campus = _campus_label(app)
	where = _where(s)
	if teams[0]:
		from ms_calendar.api.ms_health import _health_meeting_html

		where = _where(frappe._dict(s.as_dict(), meeting_link=None)) + _health_meeting_html(*teams)
	in_person = s.mode == "In-Person"
	where_label = "Discussion Venue" if in_person else "Meeting link" if s.mode != "Hybrid" else "Discussion Venue / meeting link"
	body = (
		"<p>Hi All,</p>"
		f"<p>Request you to block your calendar for the <b>{escape_html(s.interview_round)}</b> of "
		f"<b>{escape_html(app.full_name)}</b>. We are exploring the profile for "
		f"{escape_html(app.job_title)}, {escape_html(campus)}.</p>"
		f"<p><b>When:</b> {_when(s)}<br><b>{where_label}:</b> {where}</p>{_topic(s)}"
		"<p>Please find attached the papers of the candidate.</p>"
		+ _panel_documents(s, app)
		+ (f"<p><b>Remarks:</b> {escape_html(s.message_to_panel)}</p>" if s.message_to_panel else "")
		+ "<p>After the discussion please submit your feedback (each member separately, or one member for the panel "
		"after the debrief — tick “final” on the consolidated one). Feedback cannot be changed once submitted.</p>"
		+ U.button(s.feedback_link, "Submit feedback")
	)
	subject = f"{prefix}{s.interview_round} – {app.full_name} ({app.job_title}), {campus}"
	return subject, body


def _round_note(s):
	"""Round-specific line of the candidate's scheduling email."""
	r = s.interview_round
	if r == "Exploratory Round":
		return "<p>Two documents about the University and a write-up on the Foundation are shared with you for your reference.</p>"
	if r == "Assignment Round":
		return "<p>Kindly share your completed assignment by the date mentioned in the remarks.</p>"
	if r == U.PANEL:
		app = frappe.get_doc(U.APP, s.application)
		url = U.public_url(U.PRESENTATION_ROUTE, app_id=app.name, key=U.access_key(app))
		return "<p>Please upload your presentation document at least one day before the discussion.</p>" + U.button(
			url, "Upload Presentation"
		)
	return ""


def _send_invites(s, prefix="", method="REQUEST"):
	"""Emails the candidate, and the panel too unless they are on an Outlook event."""
	app = frappe.get_doc(U.APP, s.application)
	outlook = bool(s.get("event_id"))
	panel = [] if outlook else [p.email for p in s.panel_members if p.email]
	ics = [{"fname": "Interview.ics", "fcontent": _ics(s, method, [app.email, *panel])}]
	U.send(
		app.email,
		f"{prefix}Azim Premji University – {s.interview_round} ({app.full_name})",
		f"<p>Hi {escape_html(app.full_name)},</p>"
		f"<p>{'Your discussion was rescheduled. ' if prefix else ''}We would like to invite you for the "
		f"<b>{escape_html(s.interview_round)}</b> for <b>{escape_html(app.job_title)}</b>. Details:</p>"
		f"<p><b>Date / Time:</b> {_when(s)}<br>"
		f"<b>Discussion with:</b> {escape_html(', '.join(p.member_name for p in s.panel_members if p.member_name) or '-')}<br>"
		f"<b>Mode:</b> {escape_html(s.mode)}<br><b>{'Venue' if s.mode == 'In-Person' else 'Link'}:</b> {_where(s)}</p>"
		f"{_topic(s)}"
		+ (f"<p><b>Remarks:</b> {escape_html(s.message_to_panel)}</p>" if s.message_to_panel else "")
		+ _round_note(s)
		+ "<p>The calendar invite is attached.</p>",
		s.doctype,
		s.name,
		attachments=ics,
	)
	if outlook:
		return
	for i, p in enumerate(s.panel_members):
		subject, body = _panel_mail(s, app, prefix, member=p)
		# CC only on the first member's email, so each CC gets one copy.
		U.send(p.email, subject, body, s.doctype, s.name, attachments=ics, cc=_cc(s) if i == 0 else None)


# ---- Outlook event of the panel (Microsoft Graph), same as the other units
def _outlook_on(s):
	"""Graph sends its own invites, so it must stay off where email is muted
	(local sites). Without an organizer the panel gets emails with an .ics."""
	return bool((s.get("organizer_email") or "").strip()) and not cint(frappe.conf.mute_emails)


def _event_url(s, event_id=None):
	from ms_calendar.api.ms_finance import GRAPH

	url = f"{GRAPH}/users/{s.organizer_email.strip()}/events"
	return f"{url}/{event_id}" if event_id else url


def _event_attendees(s, app):
	"""Panel required, CC optional, room as resource. The candidate is never
	added: the event carries the feedback link. "Only send to" in University
	Settings replaces everyone and books no room."""
	only = (U.settings().get("only_send_to") or "").strip()
	if only:
		people = [(only, "required")]
	else:
		people = [((p.email or "").strip(), "required") for p in s.panel_members]
		people += [(e, "optional") for e in _cc(s)]
		if s.mode != "Online (MS Teams)" and s.get("room_email"):
			people.append((s.get("room_email").strip(), "resource"))
	seen, out = {(app.email or "").strip().lower()} if not only else set(), []
	for email, kind in people:
		if email and email.lower() not in seen:
			seen.add(email.lower())
			out.append({"emailAddress": {"address": email}, "type": kind})
	return out


def _event_slot(s):
	start, end = _slot(s)
	place = ""
	if s.mode != "Online (MS Teams)":
		place = s.get("meeting_room") or ((s.venue or "").strip().splitlines() or [""])[0]
	return {
		"start": {"dateTime": start.strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": "Asia/Kolkata"},
		"end": {"dateTime": end.strftime("%Y-%m-%dT%H:%M:%S"), "timeZone": "Asia/Kolkata"},
		"location": {"displayName": place},
		"showAs": "busy",
	}


def _graph_call(method, url, headers, payload, title):
	res = requests.request(method, url, headers=headers, json=payload, timeout=30)
	if res.status_code not in (200, 201):
		frappe.log_error(title=title, message=res.text[:2000])
		frappe.throw(_("Outlook did not accept the invite ({0}). Please try again.").format(res.status_code))
	return res.json()


def _sync_event(s, prefix=""):
	"""Creates the panel's Outlook event, or moves the existing one, and keeps
	its id and Teams details on the schedule."""
	from ms_calendar.api.ms_health import _attach_files_to_event, _graph_headers, _health_teams_info

	app = frappe.get_doc(U.APP, s.application)
	headers, organizer = _graph_headers(), s.organizer_email.strip()
	new = not s.get("event_id")
	online = s.mode != "In-Person"
	teams = tuple(s.get(f) or "" for f in ("teams_join_url", "teams_meeting_id", "teams_passcode"))
	# A link the recruiter typed is used as it is; otherwise Outlook makes one.
	make_teams = online and not s.meeting_link
	teams_on = {"isOnlineMeeting": True, "onlineMeetingProvider": "teamsForBusiness"} if make_teams else {}

	event_id, event = s.get("event_id"), None
	if new:
		draft = {
			"subject": f"{s.interview_round} – {app.full_name}",
			"body": {"contentType": "HTML", "content": "<p>Interview scheduled.</p>"},
			**_event_slot(s),
			**teams_on,
		}
		event = _graph_call("POST", _event_url(s), headers, draft, "UNIVERSITY_INTERVIEW_CREATE")
		event_id = event["id"]
	elif make_teams:
		event = _graph_call("PATCH", _event_url(s, event_id), headers, teams_on, "UNIVERSITY_INTERVIEW_TEAMS")

	try:
		if make_teams:
			teams = _health_teams_info(organizer, event_id, headers, event_json=event)
			s.meeting_link = teams[0]
		elif not online or s.meeting_link != teams[0]:
			teams = ("", "", "")
		# Files go on before the attendees: Outlook sends the invite when they are set.
		files = [app.cv, app.cover_letter, app.why_join_note, app.teaching_research_statement]
		_attach_files_to_event(headers, organizer, event_id, None, [f for f in files if f], new_event=new)
		subject, body = _panel_mail(s, app, prefix, teams=teams)
		payload = {
			**_event_slot(s),
			"subject": subject,
			"attendees": _event_attendees(s, app),
			"body": {"contentType": "HTML", "content": body},
		}
		_graph_call("PATCH", _event_url(s, event_id), headers, payload, "UNIVERSITY_INTERVIEW_INVITE")
	except Exception:
		if new:  # nobody was invited yet: leave no half-made event behind
			requests.delete(_event_url(s, event_id), headers=headers, timeout=30)
		raise
	values = {
		"event_id": event_id,
		"scheduled_on": now_datetime(),
		"meeting_link": s.meeting_link,
		"teams_join_url": teams[0],
		"teams_meeting_id": teams[1],
		"teams_passcode": teams[2],
	}
	s.db_set({k: v for k, v in values.items() if s.meta.has_field(k)})


def _for_write(doctype, name):
	doc = frappe.get_doc(doctype, name)
	doc.check_permission("write")
	return doc


@frappe.whitelist()
def send_invites(name):
	s = _for_write(U.SCHEDULE, name)
	if s.status != "Draft":
		frappe.throw(_("Invites were already sent. Use Reschedule to change the slot."))
	if not [p for p in s.panel_members if p.email]:
		frappe.throw(_("Please add at least one interviewer."))
	s.status = "Scheduled"
	s.save()
	# event_id must be stored, or a later change or cancel could not reach the event.
	if _outlook_on(s) and s.meta.has_field("event_id"):
		_sync_event(s)
	_send_invites(s)
	return s.status


@frappe.whitelist()
def reschedule(name, interview_date, from_time, to_time, meeting_link=None, venue=None):
	s = _for_write(U.SCHEDULE, name)
	if s.status not in ("Scheduled", "Rescheduled"):
		frappe.throw(_("Only a scheduled interview can be rescheduled."))
	s.interview_date, s.from_time, s.to_time = interview_date, from_time, to_time
	if meeting_link is not None:
		s.meeting_link = meeting_link
	if venue is not None:
		s.venue = venue
	s.invite_sequence = cint(s.invite_sequence) + 1
	s.status = "Rescheduled"
	s.save()
	if s.get("event_id") and _outlook_on(s):
		_sync_event(s, prefix="Rescheduled: ")
	_send_invites(s, prefix="Rescheduled: ")
	return s.status


@frappe.whitelist()
def cancel_interview(name, reason):
	s = _for_write(U.SCHEDULE, name)
	if s.status in ("Cancelled", "Completed"):
		frappe.throw(_("This interview is already {0}.").format(s.status))
	s.invite_sequence = cint(s.invite_sequence) + 1
	s.status = "Cancelled"
	s.cancel_reason = reason
	s.save()
	app = frappe.get_doc(U.APP, s.application)
	everyone = [app.email]
	if s.get("event_id") and _outlook_on(s):
		# Outlook tells the panel and frees the room.
		from ms_calendar.api.ms_health import _cancel_graph_event, _graph_headers

		_cancel_graph_event(_graph_headers(), s.organizer_email.strip(), s.event_id, reason)
		s.db_set("event_id", None)
	else:
		everyone += [p.email for p in s.panel_members] + _cc(s)
	ics = [{"fname": "Cancelled.ics", "fcontent": _ics(s, "CANCEL", everyone)}]
	for to in everyone:
		U.send(
			to,
			f"Cancelled: {s.interview_round} – {app.full_name}",
			f"<p>The {s.interview_round} on {_when(s)} is cancelled.</p><p>{escape_html(reason or '')}</p>",
			s.doctype,
			s.name,
			attachments=ics,
		)
	return s.status


@frappe.whitelist()
def remind_panel(name):
	"""Feedback reminder to panel members who have not submitted yet."""
	s = _for_write(U.SCHEDULE, name)
	if s.status in ("Cancelled", "Completed"):
		frappe.throw(_("This interview is already {0}.").format(s.status))
	done = {
		(r.panel_member_email or "").lower()
		for r in frappe.get_all(U.FEEDBACK, filters={"interview_schedule": s.name}, fields=["panel_member_email"])
	}
	sent = 0
	for p in s.panel_members:
		if p.email and p.email.lower() not in done:
			U.send(
				p.email,
				f"Reminder: feedback for {s.applicant_name} ({s.interview_round})",
				f"<p>Dear {escape_html(p.member_name)}, please share your feedback for the {s.interview_round} "
				f"of {escape_html(s.applicant_name)}.</p>" + U.button(s.feedback_link, "Submit feedback"),
				s.doctype,
				s.name,
			)
			sent += 1
	return sent


# ---------------------------------------------------------------- University Fitment
def fitment_before_insert(doc, method=None):
	"""Pre-fill the fitment format from the application."""
	app = frappe.get_doc(U.APP, doc.application)
	job = frappe.get_doc(U.JOB, app.job_opening)
	doc.candidate_name = app.full_name
	doc.designation_location = f"{job.level or job.job_title} / {job.campus}"
	doc.contact_no = app.phone
	doc.offer_email = app.email
	doc.postal_address = ", ".join(x for x in (app.current_address, app.district, app.state) if x)
	doc.dob_age_gender = " / ".join(str(x) for x in (app.date_of_birth, app.age, app.gender) if x)
	doc.total_experience = f"{flt(app.total_experience_years)} years"
	doc.current_organisation = app.current_organisation
	doc.last_designation = app.current_designation
	doc.last_drawn_ctc = str(app.annual_ctc or "")
	doc.expected_salary = str(app.expected_ctc or "")
	doc.education_qualification = "\n".join(
		f"{e.degree} {e.specialisation or ''} – {e.institution or ''} ({e.year_of_completion or ''})" for e in app.education
	)
	doc.nationality = app.nationality
	doc.stream = f"University, {job.campus} Campus"
	doc.employment_category = "Teaching Member" if job.track == "Teaching" else "Non Teaching Member"
	doc.function = job.university_school if job.track == "Teaching" else (job.function or "University Operations")
	doc.function_leader = job.head_name
	doc.recruiter = job.recruiter_name
	doc.source = app.source
	doc.member_or_fte = "FTE" if job.non_teaching_category in ("Bridge Programme", "Academic Associate") else "Member"
	if job.non_teaching_category == "Bridge Programme":
		doc.contract_period = "1 year"
	doc.parity_required = 1 if flt(app.total_experience_years) > 12 else 0
	doc.reference_check_required = 1 if U.needs_reference_check(job) else 0
	doc.reference_check_status = "Pending" if doc.reference_check_required else ""
	doc.chk_resume = 1 if app.cv else 0
	doc.chk_info_summary = 1 if app.information_summary else 0
	doc.chk_recommendation_letters = 1 if (app.recommendation_letter_1 and app.recommendation_letter_2) else 0
	doc.chk_consolidated_feedback = 1
	doc.chk_feedback_functional = 1 if frappe.db.exists(U.FEEDBACK, {"application": app.name}) else 0
	last = frappe.get_all(
		U.SCHEDULE,
		filters={"application": app.name, "status": ["!=", "Cancelled"]},
		fields=["interview_date"],
		order_by="interview_date desc",
		limit=1,
	)
	doc.date_of_final_interview = last[0].interview_date if last else None


def fitment_validate(doc, method=None):
	if doc.offer_status == "Fitment Sent to C&B" and doc.parity_required and not doc.parity_details:
		frappe.throw(_("More than 12 years' experience: please fill the parity details."))


def _require_setting_email(fieldname):
	"""Stop before the status changes when nobody would get the email."""
	if not (U.setting_email(fieldname) or U.settings().get("only_send_to")):
		frappe.throw(_("Please fill {0} in University Settings first.").format(fieldname))


@frappe.whitelist()
def send_to_cb(name):
	"""Fitment email to C&B with the documents (process doc annexure 5)."""
	f = _for_write(U.FITMENT, name)
	if f.offer_status not in ("Documents Requested", "Documents Received"):
		frappe.throw(_("The fitment was already sent ({0}).").format(f.offer_status))
	if not f.date_of_joining or not f.reporting_manager:
		frappe.throw(_("Please fill the Date of Joining and the Reporting manager (from the School Director / Function Head)."))
	if f.reference_check_required and f.reference_check_status in ("", None, "Pending"):
		frappe.throw(_("Please complete the reference check (or mark it “After unsigned offer”)."))
	if f.parity_required and not f.parity_details:
		frappe.throw(_("More than 12 years' experience: please fill the parity details."))
	_require_setting_email("cb_email")
	app = frappe.get_doc(U.APP, f.application)
	missing = [df.label for df in f.meta.fields if df.fieldname.startswith("chk_") and not f.get(df.fieldname)]
	f.offer_status = "Fitment Sent to C&B"
	f.fitment_sent_on = now_datetime()
	f.save()
	U.set_offer_stage(f.application, U.OFFER_FITMENT)
	pdf = frappe.attach_print(f.doctype, f.name, file_name=f"Fitment-{f.candidate_name}")
	links = "".join(
		f'<li><a href="{get_url(url)}">{label}</a></li>'
		for label, url in (
			("CV", app.cv),
			("Cover letter", app.cover_letter),
			("Recommendation letter 1", app.recommendation_letter_1),
			("Recommendation letter 2", app.recommendation_letter_2),
		)
		if url
	)
	U.send(
		U.setting_email("cb_email"),
		f"Fitment document – {f.candidate_name} – {f.designation_location}",
		f"<p>Hi,</p><p>Please find attached the fitment document for <b>{escape_html(f.candidate_name)}</b> "
		f"({escape_html(f.designation_location)}), DOJ {f.date_of_joining}, reporting to {escape_html(f.reporting_manager)}.</p>"
		+ (f"<p><b>Parity:</b> {escape_html(f.parity_details)}</p>" if f.parity_details else "")
		+ f"<p>Documents:</p><ul>{links}</ul>"
		+ U.button(U.consolidated_feedback_url(app.name), "Consolidated feedback")
		+ (f"<p style='color:#B7651B'>Not yet in the checklist: {escape_html(', '.join(missing))}</p>" if missing else "")
		+ ("<p>First-time supervisor: PF Lead approval + ERP supervisor access needed.</p>" if f.first_time_supervisor else ""),
		f.doctype,
		f.name,
		attachments=[pdf],
		cc=[U.setting_email("pf_lead_email"), U.setting_email("recruitment_lead_email")],
	)
	return f.offer_status


@frappe.whitelist()
def mark_offer_released(name, final_offer_amount=None):
	f = _for_write(U.FITMENT, name)
	if f.offer_status != "Fitment Sent to C&B":
		frappe.throw(_("Send the fitment to C&B first."))
	if final_offer_amount:
		f.final_offer_amount = flt(final_offer_amount)
	f.offer_status = "Offer Released"
	f.offer_released_on = nowdate()
	f.save()
	U.set_offer_stage(f.application, U.OFFER_RELEASED)
	app = frappe.get_doc(U.APP, f.application)
	U.send(
		app.email,
		f"Azim Premji University – Offer for {app.job_title}",
		f"<p>Dear {escape_html(app.full_name)},</p><p>We are happy to share the offer for <b>{escape_html(app.job_title)}</b>. "
		"The offer letter is shared by the School Director / Function Head. Please reply with your acceptance.</p>"
		"<p>Besides the compensation you will be entitled to research and conference funding, medical insurance, "
		"medical domiciliary reimbursements and the annual compensation revision.</p>",
		f.doctype,
		f.name,
		attachments=[{"file_url": f.offer_letter}] if f.offer_letter else None,
	)
	return f.offer_status


@frappe.whitelist()
def mark_offer_accepted(name):
	f = _for_write(U.FITMENT, name)
	if f.offer_status != "Offer Released":
		frappe.throw(_("The offer is not released yet."))
	_require_setting_email("onboarding_email")
	f.offer_status = "Offer Accepted"
	f.offer_accepted_on = nowdate()
	f.save()
	app = U.set_offer_stage(f.application, U.OFFER_ACCEPTED, U.STATUS_OFFER_ACCEPTED)
	job = frappe.get_doc(U.JOB, app.job_opening)
	U.send(
		U.setting_email("onboarding_email"),
		f"Offer accepted – {f.candidate_name} – {f.designation_location}, DOJ {f.date_of_joining}",
		f"<p><b>{escape_html(f.candidate_name)}</b> accepted the offer for {escape_html(job.job_title)} "
		f"({escape_html(job.campus)}). Date of joining: <b>{f.date_of_joining}</b>; reporting to "
		f"{escape_html(f.reporting_manager or '-')}.</p>"
		+ ("<p>Bhopal: please also inform the Registrar and Deputy Registrar.</p>" if job.campus == "Bhopal" else "")
		+ U.button(get_url_to_form(f.doctype, f.name), "Open fitment"),
		f.doctype,
		f.name,
		cc=[U.setting_email("pf_lead_email"), U.setting_email("recruitment_lead_email")],
	)
	job_apps = frappe.get_all(U.APP, {"job_opening": job.name}, pluck="name")
	filled = frappe.db.count(
		U.FITMENT, {"offer_status": ["in", ("Offer Accepted", "Handed to Onboarding")], "application": ["in", job_apps]}
	)
	if filled >= (job.vacancies or 1):
		U.send(
			U.recruiter_email(job),
			f"All positions filled: {job.job_title}",
			f"<p>All {job.vacancies or 1} position(s) for {escape_html(job.job_title)} are filled. "
			"Please close the job opening (deactivate the JD).</p>" + U.button(get_url_to_form(U.JOB, job.name), "Open job"),
			U.JOB,
			job.name,
		)
	return f.offer_status


@frappe.whitelist()
def mark_offer_declined(name, reason):
	f = _for_write(U.FITMENT, name)
	if f.offer_status not in ("Offer Released", "Fitment Sent to C&B"):
		frappe.throw(_("Only a released offer can be declined."))
	f.offer_status = "Offer Declined"
	f.decline_reason = reason
	f.save()
	app = U.set_offer_stage(f.application, U.OFFER_RELEASED, U.STATUS_OFFER_DECLINED, reason)
	U.send(
		U.recruiter_email(app),
		f"Offer declined – {f.candidate_name}",
		f"<p>{escape_html(f.candidate_name)} declined the offer. Reason: {escape_html(reason or '-')}</p>",
		f.doctype,
		f.name,
	)
	return f.offer_status


@frappe.whitelist()
def hand_to_onboarding(name):
	f = _for_write(U.FITMENT, name)
	if f.offer_status != "Offer Accepted":
		frappe.throw(_("The offer is not accepted yet."))
	f.offer_status = "Handed to Onboarding"
	f.save()
	U.set_offer_stage(f.application, U.ONBOARDING, U.STATUS_JOINED)
	return f.offer_status
