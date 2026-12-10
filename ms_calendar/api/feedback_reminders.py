# Copyright (c) 2026, Azim Premji Foundation and contributors
# For license information, please see license.txt

"""Interview "feedback pending" reminders for every unit.

The rule (agreed with the recruitment team, December 2026):

- 24 hours after the interview ends: a reminder to each panel member who
  has not submitted feedback.
- 48 hours after: a second reminder, again only to those still pending.
- 72 hours after: no more mails to the panel. One mail goes to the
  aligned recruiter (the schedule's organizer mailbox) naming who is still
  pending.
- Mails go out only between 8:30 am and 6 pm. A reminder that falls due
  outside those hours waits for 8:30 am.
- No reminder ever goes out from UAT (reminders_blocked).
- Each unit sends from its own mailbox: Field field.recruitment@, Philanthropy
  grants.recruitment@, Health health.jobs@ / health.fellowship@, Scholarship
  recruitment.scholarship@, Enablers enablers.jobs@, Finance Fellowship
  finance.fellowship@ (unit_mailbox).

Nobody who has submitted gets a reminder:

- Field, Health and Scholarship feedback forms are one per interview, so any
  feedback for the round closes the reminders for the whole panel.
- Philanthropy, Enablers and Finance Fellowship are per panel member. A
  "Consolidated" feedback covers the whole panel, whoever submits it.
- When feedback is submitted, reminders for that interview still waiting in
  the mail queue for people who are no longer pending are deleted
  (on_feedback_insert), so a slow queue cannot deliver one after the Submit.

Every reminder is a Communication on the interview schedule, so it shows in
the form's Activity, and the job uses those to know what was already sent.
"""

import re
from datetime import time, timedelta

import frappe
from frappe.utils import add_days, escape_html, get_datetime, get_url_to_form, getdate, now_datetime

PANEL_SUBJECT = "Reminder: Interview Feedback Pending"
RECRUITER_SUBJECT = "Interview Feedback Still Pending"

PANEL_REMINDERS = (timedelta(hours=24), timedelta(hours=48))
RECRUITER_AFTER = timedelta(hours=72)
# The recruiter mail is due at 72 hours; it can wait up to 14.5 hours for
# 8:30 am. After this, the interview is no longer chased.
STOP_AFTER = timedelta(days=4)

WORK_START = time(8, 30)
WORK_END = time(18, 0)


def reminders_blocked():
	"""True on UAT, or where site_config has "block_reminder_emails": 1.

	UAT holds copies of live interviews, but feedback submitted on live never
	reaches it, so reminders from UAT go to real people for feedback they have
	already given (10 Dec 2026: 102 such mails). Every reminder job checks this
	first."""
	if frappe.conf.get("block_reminder_emails"):
		return True
	from frappe.utils import get_url

	return any("uat-careers" in (x or "") for x in (frappe.local.site, get_url()))


def in_working_hours(now=None):
	now = now or now_datetime()
	return WORK_START <= now.time() < WORK_END


# ---------------------------------------------------------------- units
# Each unit says which schedules to look at and, for one schedule, who is
# still pending and what their personal feedback link is.


def _field_pending(s, doc):
	from ms_calendar.api.ms_field import (
		FIELD_FEEDBACK_ROUND_MAP,
		_field_schedule_interviewer_emails,
		_field_without_candidate,
	)

	base_round = re.sub(r"\s+(Select|Reject)$", "", (s.interview_round or "").strip())
	feedback_doctypes = FIELD_FEEDBACK_ROUND_MAP.get(base_round)
	if not feedback_doctypes:
		# No feedback form for this round (CV Shortlist, Offer, ...).
		return []
	since = {"applicant_id": s.application_id, "creation": [">=", s.interview_date]}
	if any(frappe.db.exists(dt, since) for dt in feedback_doctypes):
		return []
	return _field_without_candidate(_field_schedule_interviewer_emails(doc), doc.get("attendees"))


def _field_link(s, doc):
	from ms_calendar.api.ms_field import _resolve_field_feedback_url

	return _resolve_field_feedback_url(
		s.department, s.interview_round, s.role, s.application_id, s.applicants_name, s.feedback_form_link
	)


# Statuses a schedule can be made from that are not an interview, so there is
# no feedback to chase (live: Health "Document Collection", Phil "CV
# Shortlist" / "On Hold").
NOT_INTERVIEW_ROUNDS = {"CV Shortlist", "New Applicant", "On Hold", "Document Collection", "Interview No Show"}


def _phil_pending(s, doc):
	from ms_calendar.api.ms_philanthropy import _pending_feedback_interviewers

	if (s.interview_round or "").strip() in NOT_INTERVIEW_ROUNDS:
		return []
	return _pending_feedback_interviewers(s.name, s.application_id)[1]


def _phil_link(s, doc):
	from ms_calendar.api.ms_philanthropy import _phil_feedback_url

	return _phil_feedback_url(s.application_id, s.applicants_name, s.role)


def _health_pending(s, doc):
	from ms_calendar.api.ms_field import _field_without_candidate
	from ms_calendar.api.ms_health import (
		ROUND_ALIASES,
		ROUND_TO_FEEDBACK_DOCTYPE,
		_health_feedback_submitted,
		_schedule_interviewer_emails,
	)

	status = (s.interview_round or "").strip()
	if status not in ROUND_ALIASES and status not in ROUND_TO_FEEDBACK_DOCTYPE:
		# Not an interview round (Document Collection, New Applicant, ...).
		return []
	if _health_feedback_submitted(s):
		return []
	return _field_without_candidate(_schedule_interviewer_emails(doc), doc.get("attendees"))


def _health_link(s, doc):
	from ms_calendar.api.ms_health import _health_feedback_url

	return _health_feedback_url(s.interview_round, s.application_id, s.applicants_name, s.role)


def _scholarship_pending(s, doc):
	from ms_calendar.api.msgraph import _interview_schedule_panel_emails, _scholarship_feedback_doctype

	feedback_doctype = _scholarship_feedback_doctype(s.interview_round)
	if not feedback_doctype:
		return []
	if frappe.db.exists(feedback_doctype, {"applicant_id": s.application_id, "creation": [">=", s.interview_date]}):
		return []
	return _interview_schedule_panel_emails(doc)


def _scholarship_link(s, doc):
	from ms_calendar.api.msgraph import _scholarship_feedback_url

	return _scholarship_feedback_url(s.interview_round, s.application_id, s.applicants_name)


def _enablers_pending(s, doc):
	from ms_calendar.api.enablers_panel import pending_panel

	return pending_panel(doc)


def _enablers_link(s, doc):
	from ms_calendar.api.enablers_panel import flow

	return flow(doc).base_link


def _enablers_personal_link(link, email, name):
	from ms_calendar.api.enablers_panel import personal_feedback_link

	return personal_feedback_link(link, email, name)


def _enablers_mailbox(s, doc):
	from ms_calendar.api.enablers_panel import is_fellowship_schedule

	return FINANCE_FELLOWSHIP_MAILBOX if is_fellowship_schedule(doc) else ENABLERS_MAILBOX


def _field_feedback_doctypes():
	from ms_calendar.api.ms_field import FIELD_FEEDBACK_ROUND_MAP

	return {dt for dts in FIELD_FEEDBACK_ROUND_MAP.values() for dt in dts}


def _health_feedback_doctypes():
	from ms_calendar.api.ms_health import ROUND_TO_FEEDBACK_DOCTYPE

	return set(ROUND_TO_FEEDBACK_DOCTYPE.values())


def _scholarship_feedback_doctypes():
	from ms_calendar.api.msgraph import SCHOLARSHIP_FEEDBACK_DOCTYPES

	return set(SCHOLARSHIP_FEEDBACK_DOCTYPES.values())


# Each unit's reminders go from that unit's own recruitment mailbox. The
# schedule's organizer is kept only when it is one of the unit's mailboxes
# (Health has two); a person's address as organizer is not used.
_DOMAIN = "@azimpremjifoundation.org"
FIELD_MAILBOX = "field.recruitment" + _DOMAIN
PHILANTHROPY_MAILBOXES = ("grants.recruitment" + _DOMAIN, "jobs.philanthropy" + _DOMAIN)
HEALTH_MAILBOXES = ("health.jobs" + _DOMAIN, "health.fellowship" + _DOMAIN)
SCHOLARSHIP_MAILBOX = "recruitment.scholarship" + _DOMAIN
ENABLERS_MAILBOX = "enablers.jobs" + _DOMAIN
FINANCE_FELLOWSHIP_MAILBOX = "finance.fellowship" + _DOMAIN

_COMMON_FIELDS = ["name", "application_id", "role", "interview_round", "organizer_email", "owner", "interview_date", "start_time", "end_time"]

UNITS = (
	frappe._dict(
		doctype="Field Interview Schedule",
		filters={"is_cancelled": 0, "ms_event_id": ["is", "set"]},
		fields=[*_COMMON_FIELDS, "applicants_name", "department", "feedback_form_link"],
		pending=_field_pending,
		link=_field_link,
		feedback_doctypes=_field_feedback_doctypes,
		mailboxes=(FIELD_MAILBOX,),
		signature="Recruitment Team",
	),
	frappe._dict(
		doctype="Philanthropy Interview Schedule",
		filters={"is_cancelled": 0, "event_id": ["is", "set"]},
		fields=[*_COMMON_FIELDS, "applicants_name"],
		pending=_phil_pending,
		link=_phil_link,
		feedback_doctypes=lambda: {"Philanthrophy Feedback Form"},
		mailboxes=PHILANTHROPY_MAILBOXES,
		signature="People Function",
	),
	frappe._dict(
		doctype="Health Interview Schedule",
		filters={"is_cancelled": 0, "event_id": ["is", "set"]},
		fields=[*_COMMON_FIELDS, "applicants_name"],
		pending=_health_pending,
		link=_health_link,
		feedback_doctypes=_health_feedback_doctypes,
		mailboxes=HEALTH_MAILBOXES,
		signature="People Function",
	),
	frappe._dict(
		# Scholarship
		doctype="Interview Schedule",
		filters={"is_cancelled": 0, "event_id": ["is", "set"]},
		fields=[*_COMMON_FIELDS, "applicants_name"],
		pending=_scholarship_pending,
		link=_scholarship_link,
		feedback_doctypes=_scholarship_feedback_doctypes,
		mailboxes=(SCHOLARSHIP_MAILBOX,),
		signature="People Function",
	),
	frappe._dict(
		# Enablers and Finance Fellowship
		doctype="Enablers Interview Schedule",
		filters={"status": ["in", ["Scheduled", "Completed"]], "event_id": ["is", "set"]},
		fields=[*_COMMON_FIELDS, "applicant_name as applicants_name"],
		pending=_enablers_pending,
		link=_enablers_link,
		personal_link=_enablers_personal_link,
		mailbox=_enablers_mailbox,
		feedback_doctypes=lambda: {"Enablers Feedback Form", "Finance Fellowship Feedback Form"},
		signature="People Function",
	),
)


# ---------------------------------------------------------------- the job
def send_feedback_reminders():
	"""Every 10 minutes (hooks.py): sends whatever reminder is due, in working
	hours only."""
	if reminders_blocked():
		return
	now = now_datetime()
	if not in_working_hours(now):
		return
	today = getdate(now)
	oldest = add_days(today, -(STOP_AFTER.days + 1))
	for unit in UNITS:
		if not frappe.db.table_exists(unit.doctype):
			continue
		rows = frappe.get_all(
			unit.doctype,
			filters=dict(unit.filters, interview_date=["between", [oldest, today]]),
			fields=unit.fields,
		)
		for s in rows:
			try:
				remind(unit, s, now)
				frappe.db.commit()  # nosemgrep: each interview's mails stand alone; one failure must not undo the rest
			except Exception:
				frappe.db.rollback()
				frappe.log_error(title=f"{unit.doctype} Feedback Reminder Error", message=f"{s.name}\n{frappe.get_traceback()}")


def remind(unit, s, now):
	"""Send the reminder that is due for one schedule, if any. Returns
	"panel", "recruiter" or None."""
	if not (s.interview_date and s.end_time and s.application_id):
		return None
	end = get_datetime(f"{s.interview_date} {s.end_time}")
	elapsed = now - end
	if elapsed < PANEL_REMINDERS[0] or elapsed > STOP_AFTER:
		return None

	if elapsed >= RECRUITER_AFTER:
		if _sent_since(unit.doctype, s.name, RECRUITER_SUBJECT, end):
			return None
		doc = frappe.get_doc(unit.doctype, s.name)
		pending = unit.pending(s, doc)
		if not pending:
			return None
		_send_recruiter(unit, s, doc, pending)
		return "recruiter"

	# Panel reminder 1 is due from 24 hours, reminder 2 from 48 hours.
	due_from = PANEL_REMINDERS[1] if elapsed >= PANEL_REMINDERS[1] else PANEL_REMINDERS[0]
	if _sent_since(unit.doctype, s.name, PANEL_SUBJECT, end + due_from):
		return None
	doc = frappe.get_doc(unit.doctype, s.name)
	pending = unit.pending(s, doc)
	if not pending:
		return None
	_send_panel(unit, s, doc, pending)
	return "panel"


def _sent_since(doctype, name, subject, since):
	return frappe.db.exists(
		"Communication",
		{
			"reference_doctype": doctype,
			"reference_name": name,
			"subject": ["like", f"{subject}%"],
			"creation": [">=", since],
		},
	)


def _outgoing_sender(organizer_email):
	from ms_calendar.api.ms_field import _outgoing_sender as sender

	return sender(organizer_email)


def unit_mailbox(unit, s, doc):
	"""The unit's own mailbox for this schedule: the organizer if it is one of
	the unit's mailboxes, else the unit's first mailbox."""
	if unit.get("mailbox"):
		return unit.mailbox(s, doc)
	organizer = (s.organizer_email or "").strip().lower()
	return organizer if organizer in unit.mailboxes else unit.mailboxes[0]


def _sender(unit, s, doc):
	"""Send from the unit's mailbox, shown with its Email Account name. A
	site without that outgoing account (ms.local, UAT) uses its default one."""
	mailbox = unit_mailbox(unit, s, doc)
	account = frappe.db.get_value("Email Account", {"email_id": mailbox, "enable_outgoing": 1}, "name")
	if account:
		return f"{account} <{mailbox}>"
	return _outgoing_sender(None)


def _names(emails):
	from ms_calendar.api.ms_field import _field_panelist_names

	return _field_panelist_names(emails)


def _personal_link(unit, link, email, name):
	if not link:
		return ""
	if unit.get("personal_link"):
		return unit.personal_link(link, email, name)
	from ms_calendar.api.ms_field import _field_personal_feedback_url

	return _field_personal_feedback_url(link, email, name)


def _when(s):
	start = s.get("start_time") or s.end_time
	try:
		return get_datetime(f"{s.interview_date} {start}").strftime("%d %b %Y")
	except Exception:
		return str(s.interview_date)


def _communicate(doctype, name, recipients, subject, content, sender):
	from frappe.core.doctype.communication.email import _make as make_communication

	make_communication(
		doctype=doctype,
		name=name,
		content=content,
		subject=subject,
		sender=sender,
		recipients=recipients,
		send_email=True,
		add_signature=False,
	)


def _send_panel(unit, s, doc, pending):
	link = unit.link(s, doc)
	names = _names(pending)
	sender = _sender(unit, s, doc)
	subject = f"{PANEL_SUBJECT} – {s.applicants_name}"
	for email in pending:
		name = names.get(email.strip().lower(), "")
		own_link = _personal_link(unit, link, email, name)
		content = (
			f"<p>Dear {escape_html(name or 'Panel member')},</p>"
			f"<p>This is a reminder that the interview with <b>{escape_html(s.applicants_name or '')}</b> "
			f"for the role of <b>{escape_html(s.role or '')}</b> ({escape_html(s.interview_round or '')}) "
			"has concluded, and your feedback is still pending.</p>"
			+ (
				f'<p><strong>Feedback form:</strong> <a href="{escape_html(own_link)}" target="_blank">Click here</a></p>'
				if own_link
				else ""
			)
			+ "<p>You can click <b>Save</b> on the form to keep a draft and finish it later; "
			"your feedback is recorded only when you click <b>Submit</b>.</p>"
			f"<p>Regards,<br>{unit.signature}<br>Azim Premji Foundation</p>"
		)
		_communicate(unit.doctype, s.name, [email], subject, content, sender)


def recruiter_email(s, doc):
	"""The aligned recruiter: the mailbox the invite was sent from, else the
	person who made the schedule."""
	if s.organizer_email:
		return s.organizer_email
	owner = s.owner or doc.owner
	if owner and owner not in ("Administrator", "Guest"):
		return owner
	return None


def _send_recruiter(unit, s, doc, pending):
	to = recruiter_email(s, doc)
	if not to:
		return
	names = _names(pending)
	people = "".join(
		f"<li>{escape_html(names.get(e.strip().lower()) or e)} ({escape_html(e)})</li>" for e in pending
	)
	content = (
		"<p>Dear Recruiter,</p>"
		f"<p>Feedback for the interview with <b>{escape_html(s.applicants_name or '')}</b> "
		f"({escape_html(s.application_id)}, {escape_html(s.role or '')}, {escape_html(s.interview_round or '')}) "
		f"on {_when(s)} is still pending from:</p><ul>{people}</ul>"
		"<p>The panel was reminded 24 and 48 hours after the interview. "
		"They will not get more reminders; please follow up with them.</p>"
		f'<p><a href="{get_url_to_form(unit.doctype, s.name)}">Open the interview schedule</a></p>'
		f"<p>Regards,<br>{unit.signature}<br>Azim Premji Foundation</p>"
	)
	_communicate(
		unit.doctype,
		s.name,
		[to],
		f"{RECRUITER_SUBJECT} – {s.applicants_name} – {s.interview_round}",
		content,
		_sender(unit, s, doc),
	)


# ---------------------------------------------------------------- on submit
_FEEDBACK_UNITS = None


def _unit_for_feedback(doctype):
	global _FEEDBACK_UNITS
	if _FEEDBACK_UNITS is None:
		_FEEDBACK_UNITS = {dt: unit for unit in UNITS for dt in unit.feedback_doctypes()}
	return _FEEDBACK_UNITS.get(doctype)


def on_feedback_insert(doc, method=None):
	"""doc_events "*" after_insert: when an interview feedback is submitted,
	delete that applicant's reminders still waiting in the mail queue for
	anyone who is no longer pending."""
	unit = _unit_for_feedback(doc.doctype)
	if not unit:
		return
	application_id = doc.get("applicant_id") or doc.get("application_id")
	if not application_id:
		return
	try:
		drop_queued_reminders(unit, application_id)
	except Exception:
		# Never block a Submit over this.
		frappe.log_error(title="Feedback reminder queue cleanup", message=frappe.get_traceback())


def drop_queued_reminders(unit, application_id):
	schedules = frappe.get_all(
		unit.doctype,
		filters={"application_id": application_id, "interview_date": [">=", add_days(getdate(), -(STOP_AFTER.days + 1))]},
		fields=unit.fields,
	)
	dropped = 0
	for s in schedules:
		queued = frappe.get_all(
			"Email Queue",
			filters={"reference_doctype": unit.doctype, "reference_name": s.name, "status": "Not Sent"},
			fields=["name", "communication"],
		)
		if not queued:
			continue
		pending = {e.strip().lower() for e in unit.pending(s, frappe.get_doc(unit.doctype, s.name))}
		for q in queued:
			if PANEL_SUBJECT not in (frappe.db.get_value("Email Queue", q.name, "message") or ""):
				continue
			recipients = frappe.get_all("Email Queue Recipient", filters={"parent": q.name}, pluck="recipient")
			if not recipients or any((r or "").strip().lower() in pending for r in recipients):
				continue
			frappe.delete_doc("Email Queue", q.name, ignore_permissions=True, delete_permanently=True)
			# It was never sent, so it should not show in the Activity either.
			if q.communication and frappe.db.exists("Communication", q.communication):
				frappe.delete_doc("Communication", q.communication, ignore_permissions=True, delete_permanently=True)
			dropped += 1
	return dropped
