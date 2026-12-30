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
	doc.application_status = U.STATUS_NEW
	U.check_duplicates(doc)


def application_validate(doc, method=None):
	if doc.is_new() and doc.get("job_opening"):
		for r in doc.get("jd_documents") or []:
			if cint(r.mandatory) and not r.attachment:
				frappe.throw(_("Please attach: {0}").format(r.document_name))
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
		+ f"</p><p><b>Feedback:</b> {escape_html(doc.comments or '')}</p>"
		+ (f"<p><b>Overall feedback:</b> {escape_html(doc.overall_feedback)}</p>" if doc.get("overall_feedback") else "")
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
	# Acknowledgement to the referee who submitted the letter, recruiter marked.
	referee = (doc.get("referee_email") or "").strip()
	if referee:
		U.send(
			referee,
			f"Acknowledgement of Recommendation Letter – {app.full_name} ({app.job_title}), {_campus_label(app)}",
			f"<p>Hi {escape_html(doc.get('referee_name') or 'Sir/Madam')},</p>"
			f"<p>Thank you for sharing the recommendation letter for {escape_html(app.full_name)}.</p>"
			"<p>This is an automated email to confirm that we have received the recommendation letter.</p>"
			"<p>Regards,<br>People Function<br>Azim Premji University</p>",
			doc.doctype,
			doc.name,
			cc=[U.recruiter_email(app)],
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
	panel, when = [], "the scheduled date"
	if schedule:
		sch = frappe.get_doc(U.SCHEDULE, schedule[0])
		panel = [p.email for p in sch.panel_members if p.email]
		when = getdate(sch.interview_date).strftime("%d %b %Y")
	file_url = doc.get("presentation")
	link = f'<p><a href="{escape_html(get_url(file_url))}">Open the presentation</a></p>' if file_url else ""
	U.send(
		panel or U.recruiter_email(app),
		f"Presentation Document – {app.full_name} ({app.job_title}), {_campus_label(app)}",
		f"<p>Hi All,</p><p>Please find attached the presentation file submitted by {escape_html(app.full_name)} "
		f"for their discussion scheduled on {escape_html(when)}.</p>"
		+ link
		+ "<p>Regards,<br>People Function<br>Azim Premji University</p>",
		doc.doctype,
		doc.name,
		cc=[U.recruiter_email(app)] if panel else None,
	)


def _offer_documents_uploaded(doc):
	"""Tick the Fitment checklist and tell the recruiter."""
	fitment_name = frappe.db.get_value(U.APP, doc.application, "fitment")
	if fitment_name:
		fitment = frappe.get_doc(U.FITMENT, fitment_name)
		U.tick_fitment(fitment, doc)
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
def _sync_panel(doc, app):
	"""Same as the other units: "Interviewers" (in person) plus, in Hybrid only,
	"Joining online (MS Teams)". Each person is mailed once, never the candidate.
	Falls back to the panel table when no interviewer is picked."""
	from ms_calendar.api.enablers_panel import _emails, _unique

	if doc.mode != "Hybrid":
		doc.online_panel = []
	picked = _unique(_emails(doc.get("interviewer_email")) + _emails(doc.get("online_panel")), app.email)
	old = {(p.email or "").strip().lower(): p for p in doc.panel_members if p.email}
	if picked:
		names = dict(
			frappe.get_all(
				"Interviewer Email List",
				filters={"name": ["in", picked]},
				fields=["name", "interviewer_name"],
				as_list=True,
			)
		)
		rows = [
			{
				"member_name": names.get(e) or getattr(old.get(e.lower()), "member_name", None) or e,
				"email": e,
				"panel_role": getattr(old.get(e.lower()), "panel_role", None),
			}
			for e in picked
		]
	else:
		rows = [
			{"member_name": p.member_name, "email": p.email, "panel_role": p.panel_role}
			for p in _unique_rows(doc.panel_members, app.email)
		]
	doc.set("panel_members", rows)


def _unique_rows(rows, candidate=""):
	seen, out = {(candidate or "").strip().lower()}, []
	for p in rows:
		e = (p.email or "").strip().lower()
		if e and e not in seen:
			seen.add(e)
			out.append(p)
	return out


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
	_sync_panel(doc, app)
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


def _application_pdf(app):
	"""One PDF with the candidate's registration form (application details) and,
	when filled, the Information Summary Sheet. Saved as a private File on the
	application (the old copy is replaced) and returned as its file_url."""
	from io import BytesIO

	from pypdf import PdfWriter

	writer = PdfWriter()
	for doctype, name in ((U.APP, app.name), (U.ISS, app.get("information_summary"))):
		if name:
			writer.append(BytesIO(frappe.get_print(doctype, name, as_pdf=True)))
	out = BytesIO()
	writer.write(out)
	file_name = f"Application-{app.full_name}.pdf".replace("/", "-")
	for old in frappe.get_all("File", filters={"attached_to_doctype": U.APP, "attached_to_name": app.name, "file_name": file_name}, pluck="name"):
		frappe.delete_doc("File", old, ignore_permissions=True, force=True)
	f = frappe.get_doc(
		{
			"doctype": "File",
			"file_name": file_name,
			"attached_to_doctype": U.APP,
			"attached_to_name": app.name,
			"is_private": 1,
			"content": out.getvalue(),
		}
	).insert(ignore_permissions=True)
	return f.file_url


def _panel_files(app):
	"""File urls the panel gets as attachments: the CV the candidate submitted,
	the other papers, and the application PDF."""
	files = [app.cv, app.cover_letter, app.why_join_note, app.teaching_research_statement, _application_pdf(app)]
	return [f for f in files if f]


def _panel_attachments(app):
	"""The same files as email attachments (fname + content)."""
	out = []
	for url in _panel_files(app):
		f = frappe.get_doc("File", {"file_url": url})
		out.append({"fname": f.file_name, "fcontent": f.get_content()})
	return out


def _panel_documents(s, app):
	"""Earlier rounds' feedback; final rounds also the medical fitness declaration
	and consolidated feedback. The papers themselves are attached, not linked."""
	html = ""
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


_DISCUSSION = {
	"Exploratory Round": "Exploratory Discussion",
	"Recruiter Round": "Initial Discussion",
	U.PANEL: "Panel presentation",
	"Associate Director Round": "Formal Discussion",
	"Function Leader Round": "Formal Discussion",
	"Director Round": "Formal Discussion",
	U.LEADER: "Final Discussion",
	U.HEAD_TEACHING: "Final Discussion",
	U.HEAD_NON_TEACHING: "Final Discussion",
}


def _discussion(s):
	return _DISCUSSION.get(s.interview_round) or f"{s.interview_round} Discussion"


def _teams_info(s, teams=("", "", "")):
	"""(join link, meeting id, passcode): the given ones, else the schedule's own."""
	if teams[0]:
		return teams
	return (
		s.get("teams_join_url") or s.get("meeting_link") or "",
		s.get("teams_meeting_id") or "",
		s.get("teams_passcode") or "",
	)


def _teams_html(s, teams=("", "", "")):
	"""MS Teams join link, meeting ID and passcode (not for In-Person)."""
	if s.mode == "In-Person":
		return ""
	link, meeting_id, passcode = _teams_info(s, teams)
	if not link:
		return ""
	html = f'<b>MS Teams:</b> <a href="{escape_html(link)}">Join the meeting</a>'
	if meeting_id:
		html += f"<br><b>Meeting ID:</b> {escape_html(meeting_id)}"
	if passcode:
		html += f"<br><b>Passcode:</b> {escape_html(passcode)}"
	return html


def _venue_html(s):
	if s.mode == "Online (MS Teams)":
		return ""
	parts = []
	if s.get("meeting_room"):
		parts.append(f"Room: {escape_html(s.get('meeting_room'))}")
	if s.venue:
		parts.append(escape_html(s.venue))
	if s.get("google_map_link"):
		parts.append(f'<a href="{escape_html(s.get("google_map_link"))}">Google Maps</a>')
	return "<br>".join(parts)


def _panel_mail(s, app, prefix="", member=None, teams=("", "", "")):
	"""(subject, body) of the panel's invite: one member's email, or the whole
	panel's Outlook event when no member is given. Wording of the People Function's
	panel email drafts (Online / In-person / Hybrid)."""
	campus = _campus_label(app)
	kind = _discussion(s)
	what = "a panel presentation by" if s.interview_round == U.PANEL else f"{'an' if kind[0] in 'AEIOU' else 'a'} {kind.lower()} with"
	calendar = "calendars" if s.mode == "Hybrid" else "calendar"
	lines = [f"<p><b>When:</b> {_when(s)}</p>"]
	venue, join = _venue_html(s), _teams_html(s, teams)
	if venue:
		lines.append(f"<p><b>Discussion Venue:</b><br>{venue}</p>")
	if join:
		lines.append(f"<p>Join the meeting using the link below.<br>{join}</p>")
	body = (
		"<p>Hi All,</p>"
		f"<p>Request you to block your {calendar} for {what} <b>{escape_html(app.full_name)}</b>.</p>"
		f"<p>We are exploring the profile for {escape_html(app.job_title)}, {escape_html(campus)}.</p>"
		+ "".join(lines)
		+ _topic(s)
		+ "<p>Please find attached the papers of the candidate for your reference.</p>"
		+ _panel_documents(s, app)
		+ (
			"<p><b>Note:</b> We will share the presentation document with you via a separate email "
			"once we receive it from the candidate.</p>"
			if s.interview_round == U.PANEL
			else ""
		)
		+ (f"<p><b>Remarks:</b> {escape_html(s.message_to_panel)}</p>" if s.message_to_panel else "")
		+ "<p>After the discussion please submit your feedback (each member separately, or one member for the panel "
		"after the debrief — tick “final” on the consolidated one). Feedback cannot be changed once submitted.</p>"
		+ U.button(s.feedback_link, "Submit feedback")
		+ "<p>Regards,<br>People Function<br>Azim Premji University</p>"
	)
	subject = f"{prefix}{kind} – {app.full_name} ({app.job_title}), {campus}"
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
		return (
			"<p>Kindly upload your presentation using the link provided below at least one day before your "
			"scheduled panel presentation, so that we can share it with the panel members in advance.</p>"
			+ U.button(url, "Presentation document Submission Link")
		)
	return ""


_TWO_DOCS = (
	"<p>Please also find attached two documents about the University and write-up on the Foundation for your "
	"reference. Request you to kindly go through them.</p>"
)
_MEDICAL = (
	"<p>We have also attached a medical declaration form. Requesting you to kindly fill the form and share it "
	"with us before the discussion.</p>"
)
_GUIDELINE = (
	"<p>Please find attached the Faculty Guideline document for your reference. Request you to kindly go "
	"through the document.</p>"
)
_TRAVEL_NOTE = (
	"<p><b>Note:</b></p><ul>"
	"<li>For candidates based in venue location, below is not applicable.</li>"
	"<li>For candidates from other locations, please refer to the details below:"
	"<ul style=\"list-style-type:'– '\">"
	"<li>Please find attached the flight/ train tickets for your travel for the discussions. I am also attaching "
	"the accommodation confirmation voucher for your reference.</li>"
	"<li>As per the policy, food bill up to Rs.500 per day will be reimbursed. Please retain all the conveyance "
	"and food bills with you. This would be needed to arrange for reimbursement.</li>"
	"<li>You will also need to share your bank details with us to reimburse the amount. The reimbursement will "
	"be made in sync with our policy. You can avail Ola/Uber for your local travel for the days of discussion. "
	"Please do retain the bills for reimbursement.</li></ul></li></ul>"
)
_FORMAL_ROUNDS = ("Associate Director Round", "Function Leader Round", "Director Round")


def _staff_type(app):
	"""Teaching / Non-Teaching (Academic Associate) / Operations (the other non-teaching jobs)."""
	job = frappe.db.get_value(
		U.JOB, app.job_opening, ["track", "non_teaching_category"], as_dict=True
	) or frappe._dict()
	if job.track == "Teaching":
		return "Teaching"
	return "Non-Teaching" if job.non_teaching_category == "Academic Associate" else "Operations"


def _candidate_extras(staff, in_person, r):
	"""Round-specific lines of People Function's candidate drafts (before the in-person Note)."""
	leader = r == U.LEADER
	if staff == "Teaching":
		if (r == "Exploratory Round" and not in_person) or (in_person and r in _FORMAL_ROUNDS):
			return _TWO_DOCS
		if leader:
			return _GUIDELINE + _MEDICAL if in_person else _GUIDELINE
		if r == "Director Round" and not in_person:
			return _MEDICAL
		return ""
	if staff == "Non-Teaching":
		if (r == "Recruiter Round" and not in_person) or (r == "Exploratory Round" and in_person):
			return _TWO_DOCS
		if (leader and not in_person) or (r in _FORMAL_ROUNDS and in_person):
			return _MEDICAL
		return ""
	if r == "Recruiter Round" and not in_person:
		return _TWO_DOCS
	if leader:
		return _TWO_DOCS + _MEDICAL if in_person else _MEDICAL
	return ""


def _candidate_remarks(s, in_person):
	"""Remarks line: the recruiter's text, else People Function's co-ordinator line (in-person / presentation)."""
	if s.message_to_panel:
		return f"<p><b>Remarks:</b> {escape_html(s.message_to_panel)}</p>"
	if not (in_person or s.interview_round == U.PANEL):
		return ""
	email = (s.get("organizer_email") or "").strip()
	name = (frappe.db.get_value("User", email, "full_name") if email else "") or email or "our co-ordinator"
	contact = f" ({escape_html(email)})" if email and email != name else ""
	return (
		f"<p><b>Remarks:</b> I am marking {escape_html(name)}{contact} (Part of People Function team). "
		"Sharing his/her contact information for your reference. He/She will be your point of contact for the "
		"discussion.</p>"
	)


def _candidate_mail(s, app, prefix=""):
	"""(subject, body) of the candidate's scheduling email, per People Function's drafts.
	Hybrid is the same as In-Person for the candidate."""
	name = escape_html(app.full_name)
	if s.interview_round == "Assignment Round":
		when = getdate(s.interview_date).strftime("%d %b %Y")
		return (
			f"{prefix}Azim Premji University – Assignment ({app.full_name})",
			f"<p>Hi {name},</p><p>Greetings from Azim Premji University.</p>"
			"<p>As the next step in the process, please find an assignment attached with this email.</p>"
			f"<p>Kindly share your completed assignment with us by {when}.</p>"
			"<p>Please reach out to us for any clarifications.</p>"
			+ (f"<p><b>Remarks:</b> {escape_html(s.message_to_panel)}</p>" if s.message_to_panel else ""),
		)
	staff = _staff_type(app)
	in_person = s.mode != "Online (MS Teams)"
	start, end = _slot(s)
	panel = ", ".join(p.member_name for p in s.panel_members if p.member_name) or "-"
	block = (
		f"<p><b>Date:</b> {start.strftime('%A, %d %b %Y')}<br>"
		f"<b>Time:</b> {start.strftime('%I:%M %p')} – {end.strftime('%I:%M %p')} IST<br>"
		f"<b>Discussion with:</b> {escape_html(panel)}<br>"
	)
	if in_person:
		block += f"<b>Location:</b> {escape_html(app.get('campus') or '-')}<br>"
		venue = "<br>".join(
			x
			for x in (
				f"Room: {escape_html(s.meeting_room)}" if s.get("meeting_room") else "",
				escape_html(s.venue) if s.venue else "",
				f'<a href="{escape_html(s.google_map_link)}">Google Maps</a>' if s.get("google_map_link") else "",
			)
			if x
		) or "-"
		block += f"<b>Venue:</b> {venue}</p>"
	else:
		block += "<b>Mode:</b> Microsoft Teams</p>"
		teams = _teams_html(s)
		block += f"<p>{teams}</p>" if teams else ""
		block += (
			"<p>You can join the discussion by opening the link on your browser. Please do let us know in case "
			"you find any difficulty in joining the discussion.</p>"
			if s.interview_round != U.LEADER
			else "<p>You can join the discussion by opening the link on your browser. Please do let us know in "
			"case you find any difficulty in joining the call.</p>"
		)
	body = (
		f"<p>Hi {name},</p><p>Greetings from Azim Premji University.</p>"
		+ (
			"<p>Your discussion was rescheduled. Please find the new schedule.</p>"
			if prefix
			else "<p>As discussed, please find the schedule for your discussion.</p>"
		)
		+ block
		+ _candidate_extras(staff, in_person, s.interview_round)
		+ (_round_note(s) if s.interview_round == U.PANEL else "")
		+ (_TRAVEL_NOTE if in_person or s.interview_round == U.PANEL else "")
		+ _candidate_remarks(s, in_person)
		+ _topic(s)
	)
	return f"{prefix}Azim Premji University – Your Discussion ({app.full_name})", body


def _send_invites(s, prefix="", method="REQUEST"):
	"""Emails the candidate, and the panel too unless they are on an Outlook event."""
	app = frappe.get_doc(U.APP, s.application)
	outlook = bool(s.get("event_id"))
	panel = [] if outlook else [p.email for p in s.panel_members if p.email]
	ics = [{"fname": "Interview.ics", "fcontent": _ics(s, method, [app.email, *panel])}]
	subject, body = _candidate_mail(s, app, prefix)
	U.send(app.email, subject, body, s.doctype, s.name, attachments=ics, sender=s.organizer_email)
	if outlook:
		return
	papers = _panel_attachments(app)
	for i, p in enumerate(s.panel_members):
		subject, body = _panel_mail(s, app, prefix, member=p)
		# CC only on the first member's email, so each CC gets one copy.
		U.send(p.email, subject, body, s.doctype, s.name, attachments=ics + papers, cc=_cc(s) if i == 0 else None, sender=s.organizer_email)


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
		_attach_files_to_event(headers, organizer, event_id, None, _panel_files(app), new_event=new)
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


@frappe.whitelist(methods=["POST"])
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


@frappe.whitelist(methods=["POST"])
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


@frappe.whitelist(methods=["POST"])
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
			sender=s.organizer_email,
		)
	return s.status


@frappe.whitelist(methods=["POST"])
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
				sender=s.organizer_email,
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
	doc.chk_info_summary = 1 if (app.information_summary or app.get('teaching_experience') or app.get('references')) else 0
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


@frappe.whitelist(methods=["POST"])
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


@frappe.whitelist(methods=["POST"])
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


@frappe.whitelist(methods=["POST"])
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


@frappe.whitelist(methods=["POST"])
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


def send_presentation_reminders():
	"""Daily: remind the candidate 2 days before the Panel Presentation to upload the presentation.
	Skipped when it is already uploaded; sent once (a Comment on the schedule marks it)."""
	target = add_days(getdate(nowdate()), 2)
	for name in frappe.get_all(
		U.SCHEDULE,
		filters={"interview_round": U.PANEL, "interview_date": target, "status": ["in", ["Scheduled", "Rescheduled"]]},
		pluck="name",
	):
		s = frappe.get_doc(U.SCHEDULE, name)
		marker = "Presentation reminder sent to candidate"
		if frappe.db.exists("Comment", {"reference_doctype": s.doctype, "reference_name": s.name, "content": marker}):
			continue
		if frappe.db.exists(
			U.DOCS, {"application": s.application, "presentation": ["is", "set"]}
		):
			continue
		app = frappe.get_doc(U.APP, s.application)
		url = U.public_url(U.PRESENTATION_ROUTE, app_id=app.name, key=U.access_key(app))
		U.send(
			app.email,
			f"Azim Premji University – Your Discussion ({app.full_name})",
			f"<p>Hi {escape_html(app.full_name)},</p>"
			"<p>Kindly upload your presentation using the link provided below at least one day before your "
			"scheduled panel presentation, so that we can share it with the panel members in advance.</p>"
			+ U.button(url, "Presentation document Submission Link"),
			s.doctype,
			s.name,
			sender=s.organizer_email,
		)
		s.add_comment("Info", marker)
