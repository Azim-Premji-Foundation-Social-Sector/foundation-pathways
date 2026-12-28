# Copyright (c) 2026, Azim Premji Foundation and contributors
# For license information, please see license.txt

import frappe
from frappe import _
from frappe.model.document import Document
from frappe.utils import escape_html, formatdate
from frappe.utils.file_manager import save_file
from frappe.utils.pdf import get_pdf

from ms_calendar.api import enablers_panel
from ms_calendar.api.ms_enablers import (
	ERF,
	ROUND_PDF_FIELD,
	ROUND_UPLOAD_FIELD,
	SCHEDULE_DOCTYPE,
	form_link,
	notify_recruiters,
	round_name,
)


class EnablersFeedbackForm(Document):
	# Live has this DocType as custom (editable on the site), and a custom
	# DocType never loads this class. The document logic is therefore in the
	# module functions below, run from hooks.py doc_events.
	pass


def validate(doc, method=None):
	if doc.interview_schedule:
		check_schedule(doc)
	elif frappe.session.user == "Guest":
		frappe.throw(
			_("Please open the feedback form from the link in your interview invite."), frappe.PermissionError
		)
	# One email (Individual) or the whole panel's (Consolidated): each on
	# the panel for a Guest, and nobody submits twice for this interview.
	enablers_panel.validate_feedback_emails(doc, "interviewer_email", "interview")


def check_schedule(doc):
	schedule = frappe.get_doc(SCHEDULE_DOCTYPE, doc.interview_schedule)
	if schedule.application_id != doc.application_id:
		frappe.throw(_("This feedback link does not match the applicant."))
	doc.interview_round = schedule.interview_round
	doc.interview_date = doc.interview_date or schedule.interview_date


def after_insert(doc, method=None):
	if doc.interview_schedule:
		frappe.db.set_value(SCHEDULE_DOCTYPE, doc.interview_schedule, "status", "Completed")
		# Round PDF + "feedback submitted" email to the panel, in the background.
		enablers_panel.enqueue_feedback_submitted(doc)
	else:
		frappe.enqueue(
			build_round_feedback_pdf,
			queue="short",
			enqueue_after_commit=True,
			application_id=doc.application_id,
			interview_round=doc.interview_round,
		)
	notify_recruiters(
		doc.application_id,
		_("Feedback submitted – {0} – {1}").format(doc.applicant_name, round_name(doc.interview_round)),
		_("<p>{0} submitted {1} feedback for {2} ({3}, {4}): <b>{5}</b>.</p><p><a href=\"{6}\">Open the feedback</a></p>").format(
			escape_html(doc.interviewer_name), round_name(doc.interview_round), doc.applicant_name, doc.application_id,
			doc.role or "", doc.recommendation, form_link(doc.doctype, doc.name),
		),
		doc.doctype,
		doc.name,
	)


def feedback_html(application_id, interview_round):
	names = frappe.get_all(
		"Enablers Feedback Form",
		filters={"application_id": application_id, "interview_round": interview_round},
		pluck="name",
		order_by="creation asc",
	)
	if not names:
		return ""
	applicant, role = frappe.db.get_value(ERF, application_id, ["full_name", "role"])
	parts = [
		f"<h2 style='font-family:sans-serif'>{escape_html(applicant or '')} ({application_id}) — "
		f"{escape_html(role or '')} — {round_name(interview_round)} feedback</h2>"
	]
	for name in names:
		fb = frappe.get_doc("Enablers Feedback Form", name)
		parts.append(
			f"<h3 style='font-family:sans-serif;margin-top:24px'>{escape_html(fb.interviewer_name)} "
			f"&lt;{escape_html(fb.interviewer_email)}&gt; — {formatdate(fb.interview_date) if fb.interview_date else ''}</h3>"
			f"<p style='font-family:sans-serif;font-size:12px'><b>Recommendation:</b> {escape_html(fb.recommendation)}</p>"
			f"<p style='font-family:sans-serif;font-size:12px;white-space:pre-wrap'>{escape_html(fb.feedback)}</p>"
		)
	return "".join(parts)


def build_round_feedback_pdf(application_id, interview_round):
	"""(Re)build one round's feedback PDF on the applicant — attached to the
	next rounds' invites."""
	fieldname = ROUND_PDF_FIELD.get(interview_round)
	html = feedback_html(application_id, interview_round)
	if not (fieldname and html):
		return None
	# "Feedback One/Two/Three PDF" (first tab): filled with the built PDF
	# unless someone uploaded their own file there.
	upload_field = ROUND_UPLOAD_FIELD.get(interview_round)
	has_upload_field = upload_field and frappe.get_meta(ERF).has_field(upload_field)
	old_built, old_upload = frappe.db.get_value(
		ERF, application_id, [fieldname, upload_field if has_upload_field else fieldname]
	)
	for old in frappe.get_all(
		"File",
		filters={"attached_to_doctype": ERF, "attached_to_name": application_id, "attached_to_field": fieldname},
		pluck="name",
	):
		frappe.delete_doc("File", old, ignore_permissions=True)
	file_doc = save_file(
		f"{application_id}_{interview_round.replace(' ', '_')}_Feedback.pdf",
		get_pdf(html),
		ERF,
		application_id,
		df=fieldname,
		is_private=1,
	)
	values = {fieldname: file_doc.file_url}
	if has_upload_field and (not old_upload or old_upload == old_built):
		values[upload_field] = file_doc.file_url
	frappe.db.set_value(ERF, application_id, values, update_modified=False)
	return file_doc.file_url
